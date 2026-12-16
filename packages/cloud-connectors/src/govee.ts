/**
 * Official Govee Developer API v1 (Router API) connector.
 *
 * Docs: https://developer.govee.com/reference/get-you-devices
 * - Devices: GET  https://openapi.api.govee.com/router/api/v1/user/devices
 * - State:   POST https://openapi.api.govee.com/router/api/v1/device/state
 * - Auth:    `Govee-API-Key: <apiKey>` header (issued from Govee Home app)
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
  type CloudSensorRole,
  type FetchLike,
  type NormalizedCloudDevice,
  type NormalizedCloudSensor,
} from "./types.js";

export const GOVEE_API_BASE = "https://openapi.api.govee.com/router/api/v1";
const MAX_DEVICES_PER_SYNC = 20;

const KNOWN_BBQ_THERMOMETER_SKUS = new Set([
  "H5055",
  "H5198",
  "H5199",
  "H5191",
  "H5192",
]);

export interface GoveeApiKeyInput {
  apiKey: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface GoveeValidationResult {
  valid: true;
  totalDevices: number;
  temperatureDevices: number;
}

export interface GoveeFetchReadingsInput {
  apiKey: string;
  fetchImpl?: FetchLike;
  now?: Date;
  timeoutMs?: number;
  requestIdFactory?: () => string;
}

interface GoveeCapabilityMeta {
  type?: string;
  instance?: string;
  parameters?: {
    unit?: string;
    fields?: Array<{ fieldName?: string; unit?: string }>;
  };
}

interface GoveeDeviceMeta {
  sku?: string;
  device?: string;
  deviceName?: string;
  type?: string;
  capabilities?: GoveeCapabilityMeta[];
}

interface GoveeStateCapability {
  type?: string;
  instance?: string;
  state?: {
    value?: unknown;
  };
}

interface GoveeEnvelope<T> {
  code?: number;
  message?: string;
  data?: T;
  payload?: T;
}

function classifyGoveeFailure(status: number, code: number | undefined, retryAfterHeader: string | null, context: string): never {
  const effective = status === 200 && typeof code === "number" ? code : status;
  if (effective === 401 || effective === 403) {
    throw new CloudAuthError("govee", `Govee API key was rejected (${context}).`, { status: effective });
  }
  if (effective === 429) {
    throw new CloudRateLimitError("govee", "Govee Developer API rate limit reached. Try again shortly.", {
      status: 429,
      retryAfterSeconds: parseRetryAfterSeconds(retryAfterHeader),
    });
  }
  throw new CloudUpstreamError("govee", `Govee API returned ${effective} during ${context}.`, { status: effective });
}

function isTemperatureCapability(cap: GoveeCapabilityMeta | GoveeStateCapability): boolean {
  const instance = (cap.instance ?? "").toLowerCase();
  const type = (cap.type ?? "").toLowerCase();
  if (instance === "sensortemperature") return true;
  if (/^probe[_-]?\d+(?:temp(?:erature)?)?$/.test(instance)) return true;
  if (/^sensorprobe\d*temp/.test(instance)) return true;
  if (type.includes("property") && instance.includes("temperature")) return true;
  return false;
}

function isTemperatureDevice(device: GoveeDeviceMeta): boolean {
  const sku = (device.sku ?? "").trim().toUpperCase();
  const type = (device.type ?? "").toLowerCase();
  if (KNOWN_BBQ_THERMOMETER_SKUS.has(sku)) return true;
  if (type.includes("thermometer") || type.includes("hygrometer")) return true;
  if (Array.isArray(device.capabilities) && device.capabilities.some(isTemperatureCapability)) {
    return true;
  }
  return false;
}

function isCelsiusUnit(unit: unknown): boolean {
  if (typeof unit !== "string") return false;
  const lower = unit.toLowerCase();
  return lower.includes("celsius") || lower === "c" || lower === "°c";
}

function convertGoveeTemp(value: number, celsius: boolean): { tempC: number; tempF: number } | null {
  if (celsius) {
    if (!isPlausibleCelsius(value)) return null;
    return { tempC: roundTemp(value), tempF: celsiusToFahrenheit(value) };
  }
  if (!isPlausibleFahrenheit(value)) return null;
  return { tempF: roundTemp(value), tempC: fahrenheitToCelsius(value) };
}

function roleForGoveeInstance(instance: string): { role: CloudSensorRole; label: string; channel?: number } {
  const probeMatch = instance.match(/probe[_-]?([1-6])/i);
  if (probeMatch && probeMatch[1]) {
    const channel = Number.parseInt(probeMatch[1], 10);
    return {
      role: `probe${channel}` as CloudSensorRole,
      label: `Probe ${channel}`,
      channel,
    };
  }
  if (/ambient|pit|grill/i.test(instance)) {
    return { role: "ambient", label: "Ambient" };
  }
  return { role: "sensor", label: "Temperature" };
}

function extractSensorsFromCapability(
  cap: GoveeStateCapability,
  metaUnit: string | undefined,
): NormalizedCloudSensor[] {
  const instance = cap.instance ?? "sensorTemperature";
  const rawValue = cap.state?.value;
  if (rawValue === null || rawValue === undefined || rawValue === "") return [];

  // Single numeric reading (Govee Router API v1 default unit for sensorTemperature is Fahrenheit unless metadata says Celsius).
  if (typeof rawValue === "number") {
    const converted = convertGoveeTemp(rawValue, isCelsiusUnit(metaUnit));
    if (!converted) return [];
    const { role, label, channel } = roleForGoveeInstance(instance);
    return [{ role, label, ...converted, ...(channel !== undefined ? { channel } : {}) }];
  }

  // Object reading: e.g. { value: 165.2, unit: "unit.temperature.fahrenheit" } or { temperature: 74.0, unit: "celsius" }
  if (typeof rawValue === "object" && !Array.isArray(rawValue)) {
    const record = rawValue as Record<string, unknown>;
    const num = typeof record.value === "number"
      ? record.value
      : typeof record.temperature === "number"
        ? record.temperature
        : typeof record.currentTemperature === "number"
          ? record.currentTemperature
          : null;
    if (num !== null) {
      const unit = typeof record.unit === "string" ? record.unit : metaUnit;
      const converted = convertGoveeTemp(num, isCelsiusUnit(unit));
      if (!converted) return [];
      const { role, label, channel } = roleForGoveeInstance(instance);
      return [{ role, label, ...converted, ...(channel !== undefined ? { channel } : {}) }];
    }
  }

  // Array of probe readings (some multi-probe meat thermometer payloads)
  if (Array.isArray(rawValue)) {
    const sensors: NormalizedCloudSensor[] = [];
    rawValue.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object") return;
      const item = entry as Record<string, unknown>;
      const num = typeof item.temperature === "number"
        ? item.temperature
        : typeof item.temp === "number"
          ? item.temp
          : typeof item.value === "number"
            ? item.value
            : null;
      if (num === null) return;
      const unit = typeof item.unit === "string" ? item.unit : metaUnit;
      const converted = convertGoveeTemp(num, isCelsiusUnit(unit));
      if (!converted) return;
      const channel = typeof item.channel === "number" && Number.isInteger(item.channel) ? item.channel : idx + 1;
      const role: CloudSensorRole = channel >= 1 && channel <= 6 ? (`probe${channel}` as CloudSensorRole) : "sensor";
      const label = typeof item.name === "string" && item.name.trim() ? item.name.trim() : `Probe ${channel}`;
      sensors.push({ role, label, ...converted, channel });
    });
    return sensors;
  }

  return [];
}

async function listGoveeDevices(
  apiKey: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<GoveeDeviceMeta[]> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `${GOVEE_API_BASE}/user/devices`,
      {
        method: "GET",
        headers: {
          "Govee-API-Key": apiKey,
          Accept: "application/json",
        },
      },
      timeoutMs,
    );
  } catch (cause) {
    throw new CloudUpstreamError("govee", "Could not reach Govee devices endpoint.", { cause });
  }

  if (!response.ok) {
    classifyGoveeFailure(response.status, undefined, response.headers.get("retry-after"), "device list");
  }

  let body: GoveeEnvelope<unknown>;
  try {
    body = (await response.json()) as GoveeEnvelope<unknown>;
  } catch (cause) {
    throw new CloudUpstreamError("govee", "Govee device list returned invalid JSON.", { cause });
  }

  if (typeof body?.code === "number" && body.code !== 200) {
    classifyGoveeFailure(response.status, body.code, response.headers.get("retry-after"), "device list");
  }

  if (!Array.isArray(body?.data)) {
    throw new CloudUpstreamError("govee", "Govee device list had an unexpected format.");
  }

  return body.data as GoveeDeviceMeta[];
}

/**
 * Validate a user-supplied Govee Developer API key against GET /user/devices.
 */
export async function validateGoveeApiKey(
  input: GoveeApiKeyInput,
): Promise<GoveeValidationResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new CloudAuthError("govee", "Govee Developer API key is required.", { status: 400 });
  }

  const devices = await listGoveeDevices(
    apiKey,
    input.fetchImpl ?? fetch,
    input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
  );
  const temperatureDevices = devices.filter(isTemperatureDevice);

  return {
    valid: true,
    totalDevices: devices.length,
    temperatureDevices: temperatureDevices.length,
  };
}

/**
 * Fetch temperature / BBQ thermometer readings from Govee Official Developer API v1.
 */
export async function fetchGoveeReadings(
  input: GoveeFetchReadingsInput,
): Promise<NormalizedCloudDevice[]> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new CloudAuthError("govee", "Govee Developer API key is missing.", { status: 401 });
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? new Date();
  const timeoutMs = input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const requestIdFactory = input.requestIdFactory ?? (() => crypto.randomUUID());

  const allDevices = await listGoveeDevices(apiKey, fetchImpl, timeoutMs);
  const tempDevices = allDevices
    .filter((d) => typeof d?.sku === "string" && typeof d?.device === "string" && isTemperatureDevice(d))
    .slice(0, MAX_DEVICES_PER_SYNC);

  const normalized: NormalizedCloudDevice[] = [];

  for (const device of tempDevices) {
    const sku = device.sku!.trim();
    const deviceId = device.device!.trim();

    let stateRes: Response;
    try {
      stateRes = await fetchWithTimeout(
        fetchImpl,
        `${GOVEE_API_BASE}/device/state`,
        {
          method: "POST",
          headers: {
            "Govee-API-Key": apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            requestId: requestIdFactory(),
            payload: { sku, device: deviceId },
          }),
        },
        timeoutMs,
      );
    } catch (cause) {
      throw new CloudUpstreamError("govee", "Could not reach Govee device state endpoint.", { cause });
    }

    if (!stateRes.ok) {
      classifyGoveeFailure(stateRes.status, undefined, stateRes.headers.get("retry-after"), "device state");
    }

    let stateBody: GoveeEnvelope<{ capabilities?: GoveeStateCapability[] }>;
    try {
      stateBody = (await stateRes.json()) as GoveeEnvelope<{ capabilities?: GoveeStateCapability[] }>;
    } catch (cause) {
      throw new CloudUpstreamError("govee", "Govee device state returned invalid JSON.", { cause });
    }

    if (typeof stateBody?.code === "number" && stateBody.code !== 200) {
      classifyGoveeFailure(stateRes.status, stateBody.code, stateRes.headers.get("retry-after"), "device state");
    }

    const unitByInstance = new Map<string, string>();
    if (Array.isArray(device.capabilities)) {
      for (const cap of device.capabilities) {
        if (cap?.instance && cap.parameters?.unit) {
          unitByInstance.set(cap.instance.toLowerCase(), cap.parameters.unit);
        }
      }
    }

    const stateCaps = stateBody?.payload?.capabilities ?? stateBody?.data?.capabilities ?? [];
    let online: boolean | null = null;
    let batteryPct: number | undefined;
    const sensors: NormalizedCloudSensor[] = [];

    if (Array.isArray(stateCaps)) {
      for (const cap of stateCaps) {
        const type = (cap.type ?? "").toLowerCase();
        const instance = (cap.instance ?? "").toLowerCase();

        if (type === "devices.capabilities.online" || instance === "online") {
          online = cap.state?.value === true || cap.state?.value === "true";
          continue;
        }
        if (instance.includes("battery")) {
          batteryPct = clampBatteryPct(cap.state?.value);
          continue;
        }
        if (isTemperatureCapability(cap)) {
          const unit = unitByInstance.get(instance);
          sensors.push(...extractSensorsFromCapability(cap, unit));
        }
      }
    }

    const isBbqProbe =
      KNOWN_BBQ_THERMOMETER_SKUS.has(sku.toUpperCase()) ||
      (device.type ?? "").toLowerCase().includes("meat_thermometer") ||
      sensors.some((s) => s.role.startsWith("probe"));

    normalized.push({
      provider: "govee",
      brand: "Govee",
      model: sku,
      externalDeviceId: deviceId,
      name: (device.deviceName ?? `Govee ${sku}`).trim(),
      kind: isBbqProbe ? "probe" : "sensor",
      sensors,
      ...(batteryPct !== undefined ? { batteryPct } : {}),
      online: online ?? sensors.length > 0,
      observedAt: now.toISOString(),
    });
  }

  return normalized;
}
