/**
 * Official MEATER Public Cloud REST API v1 connector.
 *
 * Docs: https://github.com/apption-labs/meater-cloud-public-rest-api
 * - Auth exchange: POST https://public-api.cloud.meater.com/v1/login
 * - Active probes: GET  https://public-api.cloud.meater.com/v1/devices
 * - Temperatures from API are in Celsius (normalized to both tempC and tempF).
 * - Rate limit: recommended 2 req/60s (max 60/60s) -> enforced via >=30s cooldown.
 * - Covers MEATER Block, MEATER Pro XL, and MEATER Cloud app users.
 */

import {
  celsiusToFahrenheit,
  CloudAuthError,
  CloudRateLimitError,
  CloudUpstreamError,
  DEFAULT_HTTP_TIMEOUT_MS,
  fetchWithTimeout,
  isPlausibleCelsius,
  parseRetryAfterSeconds,
  roundTemp,
  type CloudAuthResult,
  type FetchLike,
  type NormalizedCloudCookMeta,
  type NormalizedCloudDevice,
  type NormalizedCloudSensor,
} from "./types.js";

export const MEATER_CLOUD_API_BASE = "https://public-api.cloud.meater.com/v1";
const MAX_DEVICES_PER_SYNC = 20;

export interface MeaterCredentialsInput {
  email: string;
  password: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface MeaterAuthResult extends CloudAuthResult {
  externalUserId?: string;
}

export interface MeaterFetchReadingsInput {
  token: string;
  fetchImpl?: FetchLike;
  now?: Date;
  timeoutMs?: number;
}

interface MeaterCookPayload {
  id?: string;
  name?: string;
  state?: string;
  temperature?: {
    target?: number | null;
    peak?: number | null;
  };
  time?: {
    elapsed?: number | null;
    remaining?: number | null;
  };
}

interface MeaterDevicePayload {
  id?: string;
  temperature?: {
    internal?: number | null;
    ambient?: number | null;
  };
  cook?: MeaterCookPayload | null;
  updated_at?: number | string | null;
}

function classifyMeaterStatus(status: number, retryAfterHeader: string | null, context: string): never {
  if (status === 401 || status === 403) {
    throw new CloudAuthError("meater_cloud", `MEATER Cloud session expired or unauthorized (${context}).`, { status });
  }
  if (status === 429) {
    throw new CloudRateLimitError("meater_cloud", "MEATER Cloud rate limit reached. Try again in a minute.", {
      status,
      retryAfterSeconds: parseRetryAfterSeconds(retryAfterHeader),
    });
  }
  throw new CloudUpstreamError("meater_cloud", `MEATER Cloud returned HTTP ${status} during ${context}.`, { status });
}

function parseObservedAt(raw: number | string | null | undefined, fallback: Date): string {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    // MEATER Public API returns Unix epoch seconds (e.g. 1734200000).
    const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return fallback.toISOString();
}

function normalizeMeaterCook(cook: MeaterCookPayload | null | undefined): NormalizedCloudCookMeta | undefined {
  if (!cook || typeof cook !== "object") return undefined;
  const meta: NormalizedCloudCookMeta = {};
  if (typeof cook.id === "string" && cook.id.trim()) meta.id = cook.id.trim();
  if (typeof cook.name === "string" && cook.name.trim()) meta.name = cook.name.trim();
  if (typeof cook.state === "string" && cook.state.trim()) meta.state = cook.state.trim();
  if (isPlausibleCelsius(cook.temperature?.target)) {
    meta.targetTempC = roundTemp(cook.temperature!.target!);
    meta.targetTempF = celsiusToFahrenheit(cook.temperature!.target!);
  }
  if (isPlausibleCelsius(cook.temperature?.peak)) {
    meta.peakTempC = roundTemp(cook.temperature!.peak!);
    meta.peakTempF = celsiusToFahrenheit(cook.temperature!.peak!);
  }
  if (typeof cook.time?.elapsed === "number" && Number.isFinite(cook.time.elapsed) && cook.time.elapsed >= 0) {
    meta.elapsedSeconds = Math.round(cook.time.elapsed);
  }
  if (typeof cook.time?.remaining === "number" && Number.isFinite(cook.time.remaining)) {
    meta.remainingSeconds = Math.round(cook.time.remaining);
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

/**
 * Exchange MEATER Cloud email & password once for a Bearer JWT.
 * Callers must immediately discard the raw password and encrypt the JWT server-side.
 */
export async function exchangeMeaterCredentials(
  input: MeaterCredentialsInput,
): Promise<MeaterAuthResult> {
  const email = input.email.trim();
  const password = input.password;
  if (!email || !password) {
    throw new CloudAuthError("meater_cloud", "MEATER Cloud email and password are required.", { status: 400 });
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `${MEATER_CLOUD_API_BASE}/login`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ email, password }),
      },
      input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
    );
  } catch (cause) {
    throw new CloudUpstreamError("meater_cloud", "Could not reach MEATER Cloud login service.", { cause });
  }

  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new CloudAuthError("meater_cloud", "Invalid MEATER Cloud email or password.", { status: response.status });
  }
  if (!response.ok) {
    classifyMeaterStatus(response.status, response.headers.get("retry-after"), "login");
  }

  let body: { data?: { token?: unknown; userId?: unknown }; token?: unknown; userId?: unknown } | null;
  try {
    body = (await response.json()) as {
      data?: { token?: unknown; userId?: unknown };
      token?: unknown;
      userId?: unknown;
    };
  } catch (cause) {
    throw new CloudUpstreamError("meater_cloud", "MEATER Cloud login returned invalid JSON.", { cause });
  }

  const payload = body?.data && typeof body.data === "object" ? body.data : body;
  const token = typeof payload?.token === "string" ? payload.token.trim() : "";
  const userId = typeof payload?.userId === "string" && payload.userId.trim() ? payload.userId.trim() : undefined;

  if (!token) {
    throw new CloudUpstreamError("meater_cloud", "MEATER Cloud login did not return an access token.");
  }

  return {
    token,
    externalUserId: userId,
    externalAccountId: userId,
    displayLabel: email,
  };
}

/**
 * Fetch active probes from MEATER Public Cloud REST API v1.
 * Returns an empty array cleanly when no probes are currently active in MEATER Cloud.
 */
export async function fetchMeaterCloudReadings(
  input: MeaterFetchReadingsInput,
): Promise<NormalizedCloudDevice[]> {
  const token = input.token.trim();
  if (!token) {
    throw new CloudAuthError("meater_cloud", "MEATER Cloud access token is missing.", { status: 401 });
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? new Date();
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `${MEATER_CLOUD_API_BASE}/devices`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      },
      input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
    );
  } catch (cause) {
    throw new CloudUpstreamError("meater_cloud", "Could not reach MEATER Cloud devices endpoint.", { cause });
  }

  if (!response.ok) {
    classifyMeaterStatus(response.status, response.headers.get("retry-after"), "devices");
  }

  let body: { data?: { devices?: unknown }; devices?: unknown } | null;
  try {
    body = (await response.json()) as { data?: { devices?: unknown }; devices?: unknown };
  } catch (cause) {
    throw new CloudUpstreamError("meater_cloud", "MEATER Cloud devices returned invalid JSON.", { cause });
  }

  const rawDevices = Array.isArray(body?.data?.devices)
    ? body.data.devices
    : Array.isArray(body?.devices)
      ? body.devices
      : null;

  if (!rawDevices) {
    throw new CloudUpstreamError("meater_cloud", "MEATER Cloud devices response had an unexpected format.");
  }

  const normalized: NormalizedCloudDevice[] = [];
  for (const device of (rawDevices as MeaterDevicePayload[]).slice(0, MAX_DEVICES_PER_SYNC)) {
    const id = typeof device?.id === "string" ? device.id.trim() : "";
    if (!id) continue;

    const sensors: NormalizedCloudSensor[] = [];
    const internalC = device.temperature?.internal;
    if (isPlausibleCelsius(internalC)) {
      sensors.push({
        role: "internal",
        label: "Internal",
        tempC: roundTemp(internalC),
        tempF: celsiusToFahrenheit(internalC),
      });
    }

    const ambientC = device.temperature?.ambient;
    if (isPlausibleCelsius(ambientC)) {
      sensors.push({
        role: "ambient",
        label: "Ambient",
        tempC: roundTemp(ambientC),
        tempF: celsiusToFahrenheit(ambientC),
      });
    }

    const cook = normalizeMeaterCook(device.cook);
    const shortId = id.length > 6 ? id.slice(-6) : id;

    normalized.push({
      provider: "meater_cloud",
      brand: "MEATER",
      model: "MEATER Cloud",
      externalDeviceId: id,
      name: cook?.name ? `MEATER · ${cook.name}` : `MEATER Probe ${shortId}`,
      kind: "probe",
      sensors,
      online: true,
      observedAt: parseObservedAt(device.updated_at, now),
      ...(cook ? { cook } : {}),
    });
  }

  return normalized;
}
