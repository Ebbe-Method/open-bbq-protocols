/**
 * Public Cloud REST API connector registry, dispatch helpers, cooldown budgeting,
 * `@open-bbq/protocols` interop, and cook-log mapper.
 *
 * Covers only official, documented public REST APIs:
 *   1. FireBoard Cloud REST API v1
 *   2. MEATER Public Cloud REST API v1
 *   3. Govee Official Developer API v1
 */

import { computeNextPollCooldownSeconds, createCountedFetch } from "./cooldown.js";
import { exchangeFireBoardCredentials, fetchFireBoardReadings } from "./fireboard.js";
import { fetchGoveeReadings, validateGoveeApiKey } from "./govee.js";
import { exchangeMeaterCredentials, fetchMeaterCloudReadings } from "./meater-cloud.js";
import {
  CLOUD_PROVIDERS,
  isCloudProvider,
  PROVIDER_MIN_POLL_SECONDS,
  type CloudProvider,
  type FetchLike,
  type NormalizedCloudDevice,
} from "./types.js";

export * from "./types.js";
export * from "./crypto.js";
export * from "./cooldown.js";
export * from "./fireboard.js";
export * from "./meater-cloud.js";
export * from "./govee.js";
export * from "./interop.js";

export interface CloudProviderMetadata {
  provider: CloudProvider;
  name: string;
  authMode: "credentials_exchange" | "api_key";
  minPollSeconds: number;
  devicesSummary: string;
  docsUrl: string;
}

export const CLOUD_PROVIDER_REGISTRY: Record<CloudProvider, CloudProviderMetadata> = {
  fireboard: {
    provider: "fireboard",
    name: "FireBoard",
    authMode: "credentials_exchange",
    minPollSeconds: PROVIDER_MIN_POLL_SECONDS.fireboard,
    devicesSummary: "FireBoard 2, Drive, Pro, Spark, and Pulse",
    docsUrl: "https://docs.fireboard.io/app/api.html",
  },
  meater_cloud: {
    provider: "meater_cloud",
    name: "MEATER Cloud",
    authMode: "credentials_exchange",
    minPollSeconds: PROVIDER_MIN_POLL_SECONDS.meater_cloud,
    devicesSummary: "MEATER Block, Pro XL, and MEATER Cloud app",
    docsUrl: "https://github.com/apption-labs/meater-cloud-public-rest-api",
  },
  govee: {
    provider: "govee",
    name: "Govee",
    authMode: "api_key",
    minPollSeconds: PROVIDER_MIN_POLL_SECONDS.govee,
    devicesSummary: "Govee Wi-Fi BBQ thermometers and temperature sensors",
    docsUrl: "https://developer.govee.com/reference/get-you-devices",
  },
};

export function getProviderMinPollSeconds(provider: CloudProvider): number {
  return CLOUD_PROVIDER_REGISTRY[provider].minPollSeconds;
}

export interface FetchProviderReadingsInput {
  provider: CloudProvider;
  token: string;
  userAgent?: string;
  fetchImpl?: FetchLike;
  now?: Date;
  timeoutMs?: number;
}

export interface FetchProviderReadingsResult {
  devices: NormalizedCloudDevice[];
  upstreamCalls: number;
  recommendedCooldownSeconds: number;
}

export async function fetchProviderReadings(
  input: FetchProviderReadingsInput,
): Promise<NormalizedCloudDevice[]> {
  switch (input.provider) {
    case "fireboard":
      return await fetchFireBoardReadings({
        token: input.token,
        userAgent: input.userAgent,
        fetchImpl: input.fetchImpl,
        now: input.now,
        timeoutMs: input.timeoutMs,
      });
    case "meater_cloud":
      return await fetchMeaterCloudReadings({
        token: input.token,
        fetchImpl: input.fetchImpl,
        now: input.now,
        timeoutMs: input.timeoutMs,
      });
    case "govee":
      return await fetchGoveeReadings({
        apiKey: input.token,
        fetchImpl: input.fetchImpl,
        now: input.now,
        timeoutMs: input.timeoutMs,
      });
  }
}

/**
 * Fetch readings for any supported provider while counting upstream HTTP calls and
 * returning the recommended next poll cooldown (request-count budgeted for FireBoard).
 */
export async function fetchProviderReadingsWithBudget(
  input: FetchProviderReadingsInput,
): Promise<FetchProviderReadingsResult> {
  const counted = createCountedFetch(input.fetchImpl ?? fetch);
  const devices = await fetchProviderReadings({
    ...input,
    fetchImpl: counted.fetchImpl,
  });
  const upstreamCalls = counted.getCallCount();
  return {
    devices,
    upstreamCalls,
    recommendedCooldownSeconds: computeNextPollCooldownSeconds(input.provider, upstreamCalls),
  };
}

export type CookLogSlotKind = "pit" | "meat" | "ambient";

export interface CookTemperatureLogCandidate {
  sensorKey: string;
  slotKind: CookLogSlotKind;
  location: string;
  temperatureF: number;
  probe: string;
  accountId?: string;
}

export interface AccountDeviceGroup {
  accountId: string;
  provider: CloudProvider;
  devices: NormalizedCloudDevice[];
}

export interface CookLogBuildOptions {
  filterAccountIds?: ReadonlySet<string>;
  now?: Date;
  /** Maximum age of device.observedAt eligible for cook logging (default: 5 minutes). */
  maxObservationAgeMs?: number;
}

export const DEFAULT_COOK_LOG_MAX_AGE_MS = 5 * 60 * 1000;

const VALID_LOG_LOCATIONS = /^(pit|meat|ambient|meat_[1-7]|ambient_[1-7])$/;
const FOOD_PROBE_ROLES = new Set([
  "tip",
  "internal",
  "probe1",
  "probe2",
  "probe3",
  "probe4",
  "probe5",
  "probe6",
]);

function classifySensorSlotKind(
  device: NormalizedCloudDevice,
  sensorRole: string,
): CookLogSlotKind | null {
  if (sensorRole === "grill") return "pit";
  if (sensorRole === "ambient") return "ambient";
  // Exclude generic environmental thermometers (kind: "sensor" or role: "sensor"/"surface")
  // from automatic meat-probe cook logging so room/box air temps never skew pull progress.
  if (device.kind === "sensor") return null;
  if (FOOD_PROBE_ROLES.has(sensorRole)) return "meat";
  return null;
}

function isFreshForCookLog(observedAt: string, nowMs: number, maxAgeMs: number): boolean {
  const observedMs = Date.parse(observedAt);
  if (Number.isNaN(observedMs)) return false;
  return nowMs - observedMs <= maxAgeMs;
}

/**
 * Build cook-log candidates across connected cloud accounts:
 * - Excludes offline devices, stale observations (>5 min old by default), and generic
 *   environmental sensors (`kind === "sensor"` / `role === "sensor"`).
 * - Emits a stable `sensorKey` and `slotKind` (`pit` | `meat` | `ambient`) so callers
 *   can persist each probe's location assignment across a cook even if other probes
 *   disconnect.
 */
export function buildCookLogReadingsAcrossAccounts(
  groups: AccountDeviceGroup[],
  options: CookLogBuildOptions = {},
): CookTemperatureLogCandidate[] {
  const {
    filterAccountIds,
    now,
    maxObservationAgeMs = DEFAULT_COOK_LOG_MAX_AGE_MS,
  } = options;
  const nowMs = now ? now.getTime() : null;

  const sortedGroups = [...groups].sort(
    (a, b) => a.provider.localeCompare(b.provider) || a.accountId.localeCompare(b.accountId),
  );

  const candidates: CookTemperatureLogCandidate[] = [];
  const usedLocations = new Set<string>();
  let meatSlot = 0;
  let ambientSlot = 0;

  const claimLocation = (kind: CookLogSlotKind): string | null => {
    if (kind === "pit") {
      if (!usedLocations.has("pit")) {
        usedLocations.add("pit");
        return "pit";
      }
      return claimLocation("ambient");
    }
    if (kind === "meat") {
      while (meatSlot <= 7) {
        const loc = meatSlot === 0 ? "meat" : `meat_${meatSlot}`;
        meatSlot += 1;
        if (!usedLocations.has(loc)) {
          usedLocations.add(loc);
          return loc;
        }
      }
      return null;
    }
    while (ambientSlot <= 7) {
      const loc = ambientSlot === 0 ? "ambient" : `ambient_${ambientSlot}`;
      ambientSlot += 1;
      if (!usedLocations.has(loc)) {
        usedLocations.add(loc);
        return loc;
      }
    }
    return null;
  };

  for (const group of sortedGroups) {
    const sortedDevices = [...group.devices].sort((a, b) =>
      a.externalDeviceId.localeCompare(b.externalDeviceId),
    );
    for (const device of sortedDevices) {
      if (!device.online || !Array.isArray(device.sensors)) continue;
      if (nowMs !== null && !isFreshForCookLog(device.observedAt, nowMs, maxObservationAgeMs)) {
        continue;
      }
      for (const sensor of device.sensors) {
        if (typeof sensor.tempF !== "number" || !Number.isFinite(sensor.tempF)) continue;
        if (sensor.tempF < -50 || sensor.tempF > 600) continue;

        const slotKind = classifySensorSlotKind(device, sensor.role);
        if (!slotKind) continue;

        const location = claimLocation(slotKind);
        if (!location || !VALID_LOG_LOCATIONS.test(location)) continue;

        const sensorKey = `${group.provider}:${group.accountId}:${device.externalDeviceId}:${sensor.role}:${sensor.channel ?? 0}`
          .slice(0, 200);

        if (!filterAccountIds || filterAccountIds.has(group.accountId)) {
          candidates.push({
            sensorKey,
            slotKind,
            location,
            temperatureF: sensor.tempF,
            probe: `${device.name}: ${sensor.label}`.slice(0, 100),
            accountId: group.accountId,
          });
          if (candidates.length >= 16) return candidates;
        }
      }
    }
  }

  return candidates;
}

/**
 * Convert normalized cloud devices into safe Fahrenheit readings matching the
 * `pit` / `meat` / `meat_1..7` / `ambient` / `ambient_1..7` cook-log location allow-list.
 */
export function buildCookLogReadingsFromCloudDevices(
  devices: NormalizedCloudDevice[],
  options: { now?: Date; maxObservationAgeMs?: number } = {},
): Array<{ location: string; temperatureF: number; probe: string }> {
  const provider = devices[0]?.provider ?? "fireboard";
  return buildCookLogReadingsAcrossAccounts(
    [{ accountId: "single", provider, devices }],
    options,
  ).map(({ location, temperatureF, probe }) => ({ location, temperatureF, probe }));
}

export {
  CLOUD_PROVIDERS,
  isCloudProvider,
  exchangeFireBoardCredentials,
  exchangeMeaterCredentials,
  validateGoveeApiKey,
};
