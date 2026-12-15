import type {
  DeviceKind,
  NormalizedDevicePayload,
  NormalizedSensorInput,
  RawFrame,
  SensorRole,
  TransportKind,
} from '@open-bbq/protocols';

export const USB_CAPTURE_PREFIX = 'BBQ_CAPTURE_V1 ';

export interface SerialCaptureEvent {
  timestamp: string;
  frame: RawFrame;
}

const VALID_TRANSPORTS = new Set<string>([
  'ble_mfg',
  'ble_service_data',
  'gatt_notify',
  'gatt_read',
  'normalized',
]);

const VALID_KINDS = new Set<string>(['probe', 'gauge', 'controller']);

function parseNormalizedObject(raw: unknown): NormalizedDevicePayload | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.sensors) || obj.sensors.length === 0) return undefined;

  const sensors: NormalizedSensorInput[] = [];
  for (const item of obj.sensors) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const s = item as Record<string, unknown>;
    if (typeof s.slot !== 'string' || s.slot.trim().length === 0) return undefined;
    const hasC = typeof s.tempC === 'number' && Number.isFinite(s.tempC);
    const hasF = typeof s.tempF === 'number' && Number.isFinite(s.tempF);
    if (!hasC && !hasF) return undefined;
    sensors.push({
      slot: s.slot as SensorRole,
      ...(hasC ? { tempC: s.tempC as number } : {}),
      ...(hasF ? { tempF: s.tempF as number } : {}),
    });
  }

  const kind: DeviceKind =
    typeof obj.kind === 'string' && VALID_KINDS.has(obj.kind) ? (obj.kind as DeviceKind) : 'probe';

  const normalized: NormalizedDevicePayload = { kind, sensors };
  if (typeof obj.batteryPct === 'number' && Number.isFinite(obj.batteryPct)) {
    normalized.batteryPct = obj.batteryPct;
  }
  if (typeof obj.docked === 'boolean') normalized.docked = obj.docked;
  if (typeof obj.model === 'string' && obj.model.trim().length > 0) {
    normalized.model = obj.model.trim();
  }
  return normalized;
}

/**
 * Parse a single line emitted by the ESP32 Grill Box in USB Capture Mode.
 * Format:
 *   BBQ_CAPTURE_V1 {"ts":"2026-12-14T10:00:00Z","protocol":"meater","address":"AA:BB:...","transport":"gatt_notify","sourceId":"7edda774-...","rawHex":"...","rssi":-62}
 * Also tolerates ESPHome log prefixes before `BBQ_CAPTURE_V1 ` and preserves valid `normalized` payloads.
 */
export function parseUsbCaptureLine(line: string, fallbackIso?: string): SerialCaptureEvent | null {
  const idx = line.indexOf(USB_CAPTURE_PREFIX);
  if (idx < 0) return null;

  const jsonPart = line.slice(idx + USB_CAPTURE_PREFIX.length).trim();
  if (!jsonPart.startsWith('{')) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonPart) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (typeof parsed.address !== 'string' || parsed.address.trim().length === 0) return null;
  if (typeof parsed.transport !== 'string' || !VALID_TRANSPORTS.has(parsed.transport)) return null;

  const normalized = parseNormalizedObject(parsed.normalized);
  if (typeof parsed.rawHex !== 'string' && !normalized) return null;

  const timestamp =
    typeof parsed.ts === 'string' && !Number.isNaN(Date.parse(parsed.ts))
      ? parsed.ts
      : (fallbackIso ?? new Date().toISOString());

  const frame: RawFrame = {
    address: parsed.address.trim().toUpperCase(),
    transport: parsed.transport as TransportKind,
  };

  if (typeof parsed.protocol === 'string') frame.protocol = parsed.protocol;
  if (typeof parsed.companyId === 'string') frame.companyId = parsed.companyId;
  if (typeof parsed.serviceUuid === 'string') frame.serviceUuid = parsed.serviceUuid;
  if (typeof parsed.sourceId === 'string') frame.sourceId = parsed.sourceId;
  if (typeof parsed.localName === 'string') frame.localName = parsed.localName;
  if (typeof parsed.rawHex === 'string') frame.rawHex = parsed.rawHex;
  if (typeof parsed.statusHex === 'string') frame.statusHex = parsed.statusHex;
  if (typeof parsed.battery === 'number') frame.battery = parsed.battery;
  if (typeof parsed.firmwareRev === 'string') frame.firmwareRev = parsed.firmwareRev;
  if (typeof parsed.model === 'string') frame.model = parsed.model;
  if (typeof parsed.rssi === 'number') frame.rssi = parsed.rssi;
  if (normalized) frame.normalized = normalized;

  return { timestamp, frame };
}

export function parseUsbCaptureStream(logText: string, fallbackIso?: string): SerialCaptureEvent[] {
  const events: SerialCaptureEvent[] = [];
  for (const line of logText.split(/\r?\n/)) {
    const parsed = parseUsbCaptureLine(line, fallbackIso);
    if (parsed) events.push(parsed);
  }
  return events;
}
