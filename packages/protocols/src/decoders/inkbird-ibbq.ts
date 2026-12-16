import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
  makeSensorFromF,
  normalizeUuid,
  readInt16LE,
} from '../bytes.js';
import type {
  DecodedDeviceReading,
  DecodedSensor,
  ProtocolDecoder,
  RawFrame,
  SensorRole,
} from '../types.js';

export const INKBIRD_IBBQ_SERVICE_UUID = '0000fff0-0000-1000-8000-00805f9b34fb';
export const INKBIRD_IBBQ_TEMP_CHAR_UUID = '0000fff4-0000-1000-8000-00805f9b34fb';

const PROBE_ROLES: readonly SensorRole[] = [
  'probe1',
  'probe2',
  'probe3',
  'probe4',
  'probe5',
  'probe6',
];

/**
 * Standard iBBQ unplugged probe sentinels:
 * - 0xFFF6 (-10 signed): classic Inkbird/iBBQ open-circuit marker
 * - 0xFFFF (-1 signed) / 0x7FFF / -32768 / >= 30000 / < -300: invalid/unpopulated channel
 */
function isInkbirdSentinel(rawSigned: number): boolean {
  return (
    rawSigned === -10 || // 0xFFF6
    rawSigned === -1 || // 0xFFFF
    rawSigned === 0x7fff ||
    rawSigned === -32768 ||
    rawSigned >= 30000 ||
    rawSigned < -300
  );
}

function inferModel(probeSlots: number, explicit?: string): string {
  if (explicit) return explicit;
  if (probeSlots <= 2) return 'IBT-2X';
  if (probeSlots <= 4) return 'IBT-4XS';
  return 'IBT-6XS';
}

function decodeInkbirdIbbqPayload(
  bytes: Uint8Array,
  transport?: RawFrame['transport'],
): { sensors: DecodedSensor[]; probeSlots: number } | null {
  if (bytes.length < 2) return null;

  const startOffset = transport === 'ble_mfg' && bytes.length >= 12 ? 8 : 0;
  const payloadLen = bytes.length - startOffset;
  if (payloadLen < 2 || payloadLen % 2 !== 0) return null;

  const probeSlots = Math.min(PROBE_ROLES.length, Math.floor(payloadLen / 2));
  const sensors: DecodedSensor[] = [];

  for (let i = 0; i < probeSlots; i++) {
    const raw = readInt16LE(bytes, startOffset + i * 2);
    if (isInkbirdSentinel(raw)) continue;
    sensors.push(makeSensorFromC(PROBE_ROLES[i]!, raw / 10));
  }

  return { sensors, probeSlots };
}

/**
 * Decode Inkbird iBBQ (IBT-2X / IBT-4XS / IBT-6XS) probe temperatures (parity with Braai-AI PR #375):
 * - GATT notify (characteristic 0xFFF4) or compact payload: 2 bytes per probe
 *   (little-endian signed int16 in tenths of °C), up to 6 probes (2..12 bytes).
 * - Passive BLE manufacturer advertisement (`transport === 'ble_mfg'` with >= 12 bytes):
 *   8-byte header (2-byte preamble + 6-byte device MAC) followed by 2 bytes per probe.
 */
export function decodeInkbirdIbbqBytes(
  bytes: Uint8Array,
  transport?: RawFrame['transport'],
): DecodedSensor[] | null {
  const parsed = decodeInkbirdIbbqPayload(bytes, transport);
  if (!parsed || parsed.sensors.length === 0) return null;
  return parsed.sensors;
}

export const inkbirdIbbqDecoder: ProtocolDecoder = {
  id: 'inkbird_ibbq',
  aliases: ['inkbird', 'ibbq', 'ibt-2x', 'ibt-4xs', 'ibt-6xs'],
  brand: 'Inkbird',
  models: ['IBT-2X', 'IBT-4XS', 'IBT-6XS'],
  serviceUuids: [INKBIRD_IBBQ_SERVICE_UUID, 'fff0'],
  localNamePrefixes: ['iBBQ', 'xBBQ', 'IBT-'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (
      proto === 'inkbird_ibbq' ||
      proto === 'inkbird' ||
      proto === 'ibbq' ||
      proto === 'ibt-2x' ||
      proto === 'ibt-4xs' ||
      proto === 'ibt-6xs'
    ) {
      return true;
    }
    const svc = normalizeUuid(frame.serviceUuid);
    if (svc === INKBIRD_IBBQ_SERVICE_UUID || svc === 'fff0') return true;
    const src = normalizeUuid(frame.sourceId);
    if (src === INKBIRD_IBBQ_TEMP_CHAR_UUID || src === 'fff4') return true;
    const name = frame.localName?.toLowerCase();
    if (name && (name.startsWith('ibbq') || name.startsWith('xbbq') || name.startsWith('ibt-'))) {
      return true;
    }
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    const batteryPct = clampBattery(frame.battery);

    if (frame.rawHex) {
      const bytes = hexToBytes(frame.rawHex);
      if (!bytes) return null;
      const src = normalizeUuid(frame.sourceId);
      const effectiveTransport =
        src === INKBIRD_IBBQ_TEMP_CHAR_UUID || src === 'fff4' ? 'gatt_notify' : frame.transport;
      const parsed = decodeInkbirdIbbqPayload(bytes, effectiveTransport);
      if (!parsed) return null;
      if (parsed.sensors.length === 0 && batteryPct === undefined) return null;

      const reading: DecodedDeviceReading = {
        protocol: 'inkbird_ibbq',
        brand: 'Inkbird',
        model: inferModel(parsed.probeSlots, frame.model),
        kind: 'probe',
        address: frame.address.toUpperCase(),
        sensors: parsed.sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      return reading;
    }

    if (frame.normalized && frame.normalized.sensors.length > 0) {
      const sensors: DecodedSensor[] = [];
      for (const s of frame.normalized.sensors) {
        if (typeof s.tempC === 'number' && Number.isFinite(s.tempC)) {
          sensors.push(makeSensorFromC(s.slot, s.tempC));
        } else if (typeof s.tempF === 'number' && Number.isFinite(s.tempF)) {
          sensors.push(makeSensorFromF(s.slot, s.tempF));
        }
      }
      if (sensors.length === 0) return null;
      const reading: DecodedDeviceReading = {
        protocol: 'inkbird_ibbq',
        brand: frame.normalized.brand ?? 'Inkbird',
        model: frame.model ?? frame.normalized.model ?? 'IBT-4XS',
        kind: frame.normalized.kind ?? 'probe',
        address: frame.address.toUpperCase(),
        sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      return reading;
    }

    return null;
  },
};
