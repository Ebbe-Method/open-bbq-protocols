import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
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
 * - 0xFFFF (-1 signed) / 0x7FFF / -32768: invalid/unpopulated channel
 */
function isInkbirdSentinel(rawSigned: number): boolean {
  return (
    rawSigned === -10 || // 0xFFF6
    rawSigned === -1 || // 0xFFFF
    rawSigned === 0x7fff ||
    rawSigned === -32768 ||
    rawSigned < -300 ||
    rawSigned > 3500
  );
}

function inferModel(probeSlots: number, explicit?: string): string {
  if (explicit) return explicit;
  if (probeSlots <= 2) return 'IBT-2X';
  if (probeSlots <= 4) return 'IBT-4XS';
  return 'IBT-6XS';
}

/**
 * Inkbird iBBQ (IBT-2X / IBT-4XS / IBT-6XS) decoder supporting both:
 * 1. GATT notify payloads on characteristic 0xFFF4 (service 0xFFF0):
 *    2 bytes per probe (LE int16 in tenths of °C). 4, 8, or 12 bytes.
 * 2. Passive BLE manufacturer data broadcasts (e.g. IBT-2X/4XS/6XS):
 *    6-byte device MAC prefix + N x 2-byte LE int16 probe temps in tenths of °C
 *    (10, 14, or 18 bytes after the BLE company ID is stripped).
 */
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
    if (!frame.rawHex) return null;
    const bytes = hexToBytes(frame.rawHex);
    if (!bytes || bytes.length < 4) return null;

    const src = normalizeUuid(frame.sourceId);
    const isNotify =
      frame.transport === 'gatt_notify' ||
      frame.transport === 'gatt_read' ||
      src === INKBIRD_IBBQ_TEMP_CHAR_UUID ||
      src === 'fff4';

    let probeStart = 0;
    let probeCount = 0;

    if (isNotify) {
      if (bytes.length % 2 !== 0) return null;
      probeStart = 0;
      probeCount = Math.min(bytes.length / 2, PROBE_ROLES.length);
    } else {
      // Passive BLE manufacturer data: [6-byte MAC][N x 2-byte LE int16 tenths-°C]
      if (bytes.length < 10 || (bytes.length - 6) % 2 !== 0) return null;
      probeStart = 6;
      probeCount = Math.min((bytes.length - 6) / 2, PROBE_ROLES.length);
    }

    const sensors: DecodedSensor[] = [];
    for (let i = 0; i < probeCount; i++) {
      const raw = readInt16LE(bytes, probeStart + i * 2);
      if (isInkbirdSentinel(raw)) continue;
      sensors.push(makeSensorFromC(PROBE_ROLES[i]!, raw / 10));
    }

    const batteryPct = clampBattery(frame.battery);
    if (sensors.length === 0 && batteryPct === undefined) return null;

    const reading: DecodedDeviceReading = {
      protocol: 'inkbird_ibbq',
      brand: 'Inkbird',
      model: inferModel(probeCount, frame.model),
      kind: 'probe',
      address: frame.address.toUpperCase(),
      sensors,
    };
    if (batteryPct !== undefined) reading.batteryPct = batteryPct;
    return reading;
  },
};
