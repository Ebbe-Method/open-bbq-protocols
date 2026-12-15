/**
 * Official FireBoard Cloud REST API v1 connector.
 *
 * Docs: https://docs.fireboard.io/app/api.html
 * - Auth exchange: POST https://fireboard.io/api/rest-auth/login/
 * - Devices:       GET  https://fireboard.io/api/v1/devices.json
 * - Live temps:    GET  https://fireboard.io/api/v1/devices/{UUID}/temps.json
 * - Required header: custom User-Agent (e.g. open-bbq-cloud-connectors/1.0 or MyApp/1.0)
 * - Rate limit: 200 calls/hr & 17 calls / 5 min per IP (enforced via request-count cooldown budgeting)
 * - Freshness: /temps.json returns live readings (<60s old)
 */

import {
  celsiusToFahrenheit,
  clampBatteryPct,
  CloudAuthError,
  CloudRateLimitError,
  CloudUpstreamError,
  DEFAULT_HTTP_TIMEOUT_MS,
  fahrenheitToCelsius,
  fetchWithTimeout,
  isPlausibleCelsius,
  isPlausibleFahrenheit,
  parseRetryAfterSeconds,
  roundTemp,
  type CloudAuthResult,
  type CloudSensorRole,
  type FetchLike,
  type NormalizedCloudDevice,
  type NormalizedCloudSensor,
} from "./types.js";

export const FIREBOARD_API_ROOT = "https://fireboard.io/api";
export const FIREBOARD_USER_AGENT = "open-bbq-cloud-connectors/1.0";
export const FIREBOARD_DEFAULT_MAX_AGE_MS = 60_000;
const MAX_DEVICES_PER_SYNC = 20;

export interface FireBoardCredentialsInput {
  username: string;
  password: string;
  userAgent?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface FireBoardFetchReadingsInput {
  token: string;
  userAgent?: string;
  fetchImpl?: FetchLike;
  now?: Date;
  maxAgeMs?: number;
  timeoutMs?: number;
}

interface FireBoardChannelMeta {
  channel?: number;
  channel_label?: string | null;
  label?: string | null;
  enabled?: boolean;
}

interface FireBoardDevicePayload {
  uuid?: string;
  title?: string;
  hardware_id?: string;
  model?: string;
  degreetype?: number;
  online?: boolean;
  battery_level?: number;
  drive_enabled?: boolean;
  channels?: FireBoardChannelMeta[];
  latest_temps?: FireBoardTempPayload[];
  device_log?: {
    vBattPer?: number;
    online?: boolean;
  };
}

interface FireBoardTempPayload {
  channel?: number;
  temp?: number | null;
  degreetype?: number;
  created?: string;
}

function classifyFireBoardStatus(status: number, retryAfterHeader: string | null, context: string): never {
  if (status === 401 || status === 403) {
    throw new CloudAuthError("fireboard", `FireBoard authentication failed (${context}).`, { status });
  }
  if (status === 429) {
    throw new CloudRateLimitError("fireboard", "FireBoard API rate limit reached. Try again shortly.", {
      status,
      retryAfterSeconds: parseRetryAfterSeconds(retryAfterHeader),
    });
  }
  throw new CloudUpstreamError("fireboard", `FireBoard API returned HTTP ${status} during ${context}.`, { status });
}

function inferChannelRole(channelNumber: number, label: string): CloudSensorRole {
  const normalized = label.toLowerCase();
  if (/\b(ambient|air)\b/.test(normalized)) return "ambient";
  if (/\b(pit|grill|smoker|chamber|grate|cooker)\b/.test(normalized)) return "grill";
  if (channelNumber >= 1 && channelNumber <= 6) {
    return `probe${channelNumber}` as CloudSensorRole;
  }
  return "sensor";
}

function inferDeviceKind(device: FireBoardDevicePayload): "probe" | "controller" | "sensor" {
  const descriptor = `${device.model ?? ""} ${device.hardware_id ?? ""} ${device.title ?? ""}`.toLowerCase();
  if (device.drive_enabled === true || /\bdrive\b|fbx2d|fbx11d/.test(descriptor)) {
    return "controller";
  }
  return "probe";
}

function convertFireBoardTemp(temp: number, degreeType: number | undefined): { tempC: number; tempF: number } | null {
  // FireBoard API docs (https://docs.fireboard.io/app/app-api/):
  // degreetype 1 = Celsius (°C), degreetype 2 = Fahrenheit (°F).
  if (degreeType === 1) {
    if (!isPlausibleCelsius(temp)) return null;
    return { tempC: roundTemp(temp), tempF: celsiusToFahrenheit(temp) };
  }
  if (!isPlausibleFahrenheit(temp)) return null;
  return { tempF: roundTemp(temp), tempC: fahrenheitToCelsius(temp) };
}

/**
 * Exchange FireBoard username & password once for a FireBoard API token (`Authorization: Token <key>`).
 * Callers must immediately discard the raw password and encrypt the returned token server-side.
 */
export async function exchangeFireBoardCredentials(
  input: FireBoardCredentialsInput,
): Promise<CloudAuthResult> {
  const username = input.username.trim();
  const password = input.password;
  if (!username || !password) {
    throw new CloudAuthError("fireboard", "FireBoard username and password are required.", { status: 400 });
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const userAgent = input.userAgent?.trim() || FIREBOARD_USER_AGENT;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `${FIREBOARD_API_ROOT}/rest-auth/login/`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": userAgent,
        },
        body: JSON.stringify({ username, password }),
      },
      input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
    );
  } catch (cause) {
    throw new CloudUpstreamError("fireboard", "Could not reach FireBoard login service.", { cause });
  }

  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new CloudAuthError("fireboard", "Invalid FireBoard username or password.", { status: response.status });
  }
  if (!response.ok) {
    classifyFireBoardStatus(response.status, response.headers.get("retry-after"), "login");
  }

  let data: { key?: unknown } | null;
  try {
    data = (await response.json()) as { key?: unknown };
  } catch (cause) {
    throw new CloudUpstreamError("fireboard", "FireBoard login returned invalid JSON.", { cause });
  }

  const token = typeof data?.key === "string" ? data.key.trim() : "";
  if (!token) {
    throw new CloudUpstreamError("fireboard", "FireBoard login did not return an API token.");
  }

  return {
    token,
    displayLabel: username,
  };
}

/**
 * Fetch devices and live (<60s) channel temperatures from FireBoard Cloud REST API v1.
 */
export async function fetchFireBoardReadings(
  input: FireBoardFetchReadingsInput,
): Promise<NormalizedCloudDevice[]> {
  const token = input.token.trim();
  if (!token) {
    throw new CloudAuthError("fireboard", "FireBoard API token is missing.", { status: 401 });
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const maxAgeMs = input.maxAgeMs ?? FIREBOARD_DEFAULT_MAX_AGE_MS;
  const timeoutMs = input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const userAgent = input.userAgent?.trim() || FIREBOARD_USER_AGENT;
  const headers = {
    Authorization: `Token ${token}`,
    Accept: "application/json",
    "User-Agent": userAgent,
  };

  let devicesRes: Response;
  try {
    devicesRes = await fetchWithTimeout(fetchImpl, `${FIREBOARD_API_ROOT}/v1/devices.json`, { method: "GET", headers }, timeoutMs);
  } catch (cause) {
    throw new CloudUpstreamError("fireboard", "Could not reach FireBoard devices endpoint.", { cause });
  }

  if (!devicesRes.ok) {
    classifyFireBoardStatus(devicesRes.status, devicesRes.headers.get("retry-after"), "device list");
  }

  let rawDevices: unknown;
  try {
    rawDevices = await devicesRes.json();
  } catch (cause) {
    throw new CloudUpstreamError("fireboard", "FireBoard device list returned invalid JSON.", { cause });
  }

  if (!Array.isArray(rawDevices)) {
    throw new CloudUpstreamError("fireboard", "FireBoard device list had an unexpected format.");
  }

  const devices = (rawDevices as FireBoardDevicePayload[])
    .filter((d) => typeof d?.uuid === "string" && d.uuid.trim().length > 0)
    .slice(0, MAX_DEVICES_PER_SYNC);

  const normalized: NormalizedCloudDevice[] = [];

  for (const device of devices) {
    const uuid = device.uuid!.trim();
    // Reuse documented `latest_temps` embedded in GET /v1/devices.json whenever present
    // so a sync stays within FireBoard's 17 calls / 5 min IP budget (1 call per sync
    // instead of 1 + N). Fall back to /v1/devices/{UUID}/temps.json only when omitted.
    let rawTemps: unknown;
    if (Array.isArray(device.latest_temps)) {
      rawTemps = device.latest_temps;
    } else {
      let tempsRes: Response;
      try {
        tempsRes = await fetchWithTimeout(
          fetchImpl,
          `${FIREBOARD_API_ROOT}/v1/devices/${encodeURIComponent(uuid)}/temps.json`,
          { method: "GET", headers },
          timeoutMs,
        );
      } catch (cause) {
        throw new CloudUpstreamError("fireboard", "Could not reach FireBoard live temperatures endpoint.", { cause });
      }

      if (!tempsRes.ok) {
        classifyFireBoardStatus(tempsRes.status, tempsRes.headers.get("retry-after"), "live temperatures");
      }

      try {
        rawTemps = await tempsRes.json();
      } catch (cause) {
        throw new CloudUpstreamError("fireboard", "FireBoard temperatures returned invalid JSON.", { cause });
      }
    }

    const channelLabels = new Map<number, string>();
    if (Array.isArray(device.channels)) {
      for (const ch of device.channels) {
        if (typeof ch?.channel === "number" && Number.isInteger(ch.channel)) {
          const text = (ch.channel_label ?? ch.label ?? "").trim();
          if (text) channelLabels.set(ch.channel, text);
        }
      }
    }

    const sensors: NormalizedCloudSensor[] = [];
    let latestObservedMs: number | null = null;

    if (Array.isArray(rawTemps)) {
      for (const entry of rawTemps as FireBoardTempPayload[]) {
        if (typeof entry?.channel !== "number" || !Number.isInteger(entry.channel)) continue;
        if (typeof entry.temp !== "number" || !Number.isFinite(entry.temp)) continue;

        if (typeof entry.created === "string" && entry.created.trim()) {
          const createdMs = Date.parse(entry.created);
          if (!Number.isNaN(createdMs)) {
            if (nowMs - createdMs > maxAgeMs) continue;
            if (latestObservedMs === null || createdMs > latestObservedMs) {
              latestObservedMs = createdMs;
            }
          }
        }

        const degreeType = typeof entry.degreetype === "number" ? entry.degreetype : device.degreetype;
        const converted = convertFireBoardTemp(entry.temp, degreeType);
        if (!converted) continue;

        const label = channelLabels.get(entry.channel) ?? `Channel ${entry.channel}`;
        sensors.push({
          role: inferChannelRole(entry.channel, label),
          label,
          tempC: converted.tempC,
          tempF: converted.tempF,
          channel: entry.channel,
        });
      }
    }

    sensors.sort((a, b) => (a.channel ?? 99) - (b.channel ?? 99));

    const batteryPct = clampBatteryPct(device.device_log?.vBattPer ?? device.battery_level);
    const online = sensors.length > 0 || device.online === true || device.device_log?.online === true;

    normalized.push({
      provider: "fireboard",
      brand: "FireBoard",
      model: typeof device.model === "string" && device.model.trim() ? device.model.trim() : undefined,
      externalDeviceId: uuid,
      name: (device.title ?? device.hardware_id ?? `FireBoard ${uuid.slice(0, 6)}`).trim(),
      kind: inferDeviceKind(device),
      sensors,
      ...(batteryPct !== undefined ? { batteryPct } : {}),
      online,
      observedAt: latestObservedMs !== null ? new Date(latestObservedMs).toISOString() : now.toISOString(),
    });
  }

  return normalized;
}
