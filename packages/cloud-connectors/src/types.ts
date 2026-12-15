/**
 * Shared types, errors, and helpers for official public Cloud REST API connectors.
 *
 * 100% runtime-agnostic (standard Web Fetch & Web Crypto only) so these modules
 * run cleanly in Deno Edge Functions, Node, and browsers.
 */

export const CLOUD_PROVIDERS = ["fireboard", "meater_cloud", "govee"] as const;
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number];

export type CloudConnectorStatus = "connected" | "needs_reauth" | "rate_limited" | "error";

export type CloudSensorRole =
  | "tip"
  | "internal"
  | "ambient"
  | "grill"
  | "surface"
  | "sensor"
  | "probe1"
  | "probe2"
  | "probe3"
  | "probe4"
  | "probe5"
  | "probe6";

export interface NormalizedCloudSensor {
  role: CloudSensorRole;
  label: string;
  tempC: number;
  tempF: number;
  channel?: number;
}

export interface NormalizedCloudCookMeta {
  id?: string;
  name?: string;
  state?: string;
  targetTempC?: number;
  targetTempF?: number;
  peakTempC?: number;
  peakTempF?: number;
  elapsedSeconds?: number;
  remainingSeconds?: number;
}

export interface NormalizedCloudDevice {
  provider: CloudProvider;
  brand: string;
  model?: string;
  externalDeviceId: string;
  name: string;
  kind: "probe" | "controller" | "sensor";
  sensors: NormalizedCloudSensor[];
  batteryPct?: number;
  online: boolean;
  observedAt: string;
  cook?: NormalizedCloudCookMeta;
}

export interface CloudAuthResult {
  token: string;
  externalAccountId?: string;
  displayLabel?: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Minimum server-side poll intervals per provider (seconds).
 * - FireBoard: 200 calls/hr & 17 calls/5min IP cap -> >=30s keeps a single account well below cap.
 * - MEATER Cloud: recommended 2 req/60s -> >=30s matches vendor guidance.
 * - Govee Developer API: >=30s protects per-account daily/minute quotas.
 */
export const PROVIDER_MIN_POLL_SECONDS: Record<CloudProvider, number> = {
  fireboard: 30,
  meater_cloud: 30,
  govee: 30,
};

export const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

export class CloudConnectorError extends Error {
  readonly provider: CloudProvider;
  readonly status?: number;

  constructor(provider: CloudProvider, message: string, options?: { status?: number; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "CloudConnectorError";
    this.provider = provider;
    this.status = options?.status;
  }
}

export class CloudAuthError extends CloudConnectorError {
  constructor(provider: CloudProvider, message: string, options?: { status?: number; cause?: unknown }) {
    super(provider, message, options);
    this.name = "CloudAuthError";
  }
}

export class CloudRateLimitError extends CloudConnectorError {
  readonly retryAfterSeconds?: number;

  constructor(
    provider: CloudProvider,
    message: string,
    options?: { status?: number; retryAfterSeconds?: number; cause?: unknown },
  ) {
    super(provider, message, options);
    this.name = "CloudRateLimitError";
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export class CloudUpstreamError extends CloudConnectorError {
  constructor(provider: CloudProvider, message: string, options?: { status?: number; cause?: unknown }) {
    super(provider, message, options);
    this.name = "CloudUpstreamError";
  }
}

export function isCloudProvider(value: unknown): value is CloudProvider {
  return typeof value === "string" && (CLOUD_PROVIDERS as readonly string[]).includes(value);
}

export function roundTemp(value: number): number {
  return Math.round(value * 10) / 10;
}

export function celsiusToFahrenheit(tempC: number): number {
  return roundTemp((tempC * 9) / 5 + 32);
}

export function fahrenheitToCelsius(tempF: number): number {
  return roundTemp(((tempF - 32) * 5) / 9);
}

export function isPlausibleCelsius(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -50 && value <= 600;
}

export function isPlausibleFahrenheit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -58 && value <= 1112;
}

export function parseRetryAfterSeconds(headerValue: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) return undefined;
  const diff = Math.ceil((parsedDate - nowMs) / 1000);
  return diff > 0 ? diff : undefined;
}

export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function clampBatteryPct(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  // Some APIs (e.g. FireBoard vBattPer) report 0..1 ratios instead of 0..100.
  const scaled = value > 0 && value <= 1 ? value * 100 : value;
  const rounded = Math.round(scaled);
  if (rounded < 0 || rounded > 100) return undefined;
  return rounded;
}
