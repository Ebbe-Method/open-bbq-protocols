import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
  normalizeUuid,
  readUInt16LE,
} from '../bytes.js';
import type {
  DecodedDeviceReading,
  DecodedSensor,
  ProtocolDecoder,
  RawFrame,
  SensorRole,
} from '../types.js';

export const MEATER_SERVICE_UUID = 'a75cc7fc-c956-488f-ac2a-2dbc08b63a04';
export const MEATER_TEMP_CHAR_UUID = '7edda774-045e-4bbf-909b-45d1991a2876';
export const MEATER_BATTERY_CHAR_UUID = '2adb4877-68d8-4884-bd3c-d83853bf27b8';

const MEATER_GEN2_ROLES: readonly SensorRole[] = [
  'tip',
  'ring1',
  'ring2',
  'ring3',
  'ring4',
  'ambient',
];

const MEATER_GEN2_PROVISIONAL_WARNING =
  'MEATER Gen 2 / Pro 6-sensor decoding is provisional and pending hardware Golden Capture Bundle verification.';

/**
 * Decode MEATER battery characteristic (2adb4877-68d8-4884-bd3c-d83853bf27b8).
 * Gen 1 reports a little-endian uint16 in 10% increments (0..10 -> 0..100%).
 * Direct percentage values (11..100) are also accepted for newer firmware revisions.
 */
export function decodeMeaterBattery(hex: string): number | null {
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length === 0) return null;
  const raw = bytes.length >= 2 ? readUInt16LE(bytes, 0) : bytes[0]!;
  if (raw <= 10) return raw * 10;
  if (raw <= 100) return raw;
  return null;
}

/**
 * Determine whether a MEATER frame belongs to Gen 2 / Pro (6 sensors) vs Gen 1 (2 sensors).
 * Auto-detects primarily by payload length (>= 12 bytes for 6 x uint16 sensors)
 * and falls back to explicit protocol/model/firmware metadata hints.
 */
export function isMeaterGen2(frame: RawFrame, byteLength: number): boolean {
  if (byteLength >= 12) return true;
  const proto = frame.protocol?.toLowerCase();
  if (proto === 'meater2' || proto === 'meater_pro' || proto === 'meater-2-plus') return true;
  if (frame.model && /meater\s*(2|pro)/i.test(frame.model)) return true;
  if (frame.firmwareRev && /^v?[23]\./i.test(frame.firmwareRev.trim())) return true;
  return false;
}

/**
 * Gen 1 MEATER / MEATER+ 1/16°C temperature decoding with ambient compensation:
 *   tipC     = (tipRaw + 8) / 16
 *   ambientC = (tipRaw + max(0, ((ra - min(48, oa)) * 16 * 589) / 1487) + 8) / 16
 */
function decodeGen1Sensors(bytes: Uint8Array): DecodedSensor[] {
  if (bytes.length < 6) return [];
  const tipRaw = readUInt16LE(bytes, 0);
  const ra = readUInt16LE(bytes, 2);
  const oa = readUInt16LE(bytes, 4);

  const sensors: DecodedSensor[] = [];
  if (tipRaw !== 0x0000 && tipRaw !== 0xffff) {
    const tipC = (tipRaw + 8) / 16;
    if (tipC >= -40 && tipC <= 350) {
      sensors.push(makeSensorFromC('tip', tipC));
    }

    if (ra !== 0xffff && oa !== 0xffff) {
      const minVal = Math.min(48, oa);
      const ambientDelta = Math.max(0, ((ra - minVal) * 16 * 589) / 1487);
      const ambientC = (tipRaw + ambientDelta + 8) / 16;
      if (ambientC >= -40 && ambientC <= 600) {
        sensors.push(makeSensorFromC('ambient', ambientC));
      }
    }
  }
  return sensors;
}

/**
 * Gen 2 MEATER 2 Plus / MEATER Pro 6-sensor decoding (5 internal + 1 ambient).
 * Provisional 1/16°C little-endian 6 x uint16 layout pending real-hardware capture.
 */
function decodeGen2Sensors(bytes: Uint8Array): DecodedSensor[] {
  if (bytes.length < 12) return [];
  const sensors: DecodedSensor[] = [];
  for (let i = 0; i < MEATER_GEN2_ROLES.length; i++) {
    const raw = readUInt16LE(bytes, i * 2);
    if (raw === 0x0000 || raw === 0xffff) continue;
    const tempC = (raw + 8) / 16;
    const maxC = i === MEATER_GEN2_ROLES.length - 1 ? 600 : 150;
    if (tempC < -40 || tempC > maxC) continue;
    sensors.push(makeSensorFromC(MEATER_GEN2_ROLES[i]!, tempC));
  }
  return sensors;
}

export const meaterDecoder: ProtocolDecoder = {
  id: 'meater',
  aliases: ['meater2', 'meater_plus', 'meater_pro', 'meater-2-plus'],
  brand: 'MEATER',
  models: ['MEATER', 'MEATER+', 'MEATER 2 Plus', 'MEATER Pro'],
  serviceUuids: [MEATER_SERVICE_UUID],
  localNamePrefixes: ['MEATER'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (
      proto === 'meater' ||
      proto === 'meater2' ||
      proto === 'meater_plus' ||
      proto === 'meater_pro'
    ) {
      return true;
    }
    const svc = normalizeUuid(frame.serviceUuid);
    if (svc === MEATER_SERVICE_UUID) return true;
    const src = normalizeUuid(frame.sourceId);
    if (src === MEATER_TEMP_CHAR_UUID || src === MEATER_BATTERY_CHAR_UUID) return true;
    const name = frame.localName?.toUpperCase();
    if (name && name.startsWith('MEATER')) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    const explicitBattery = clampBattery(frame.battery);
    const statusBattery = frame.statusHex ? decodeMeaterBattery(frame.statusHex) : null;
    const src = normalizeUuid(frame.sourceId);

    if (!frame.rawHex) return null;
    const bytes = hexToBytes(frame.rawHex);
    if (!bytes) return null;

    // Battery-only characteristic frame
    if (src === MEATER_BATTERY_CHAR_UUID) {
      const batteryPct = explicitBattery ?? decodeMeaterBattery(frame.rawHex) ?? undefined;
      if (batteryPct === undefined) return null;
      const gen2 = isMeaterGen2(frame, 0);
      return {
        protocol: gen2 ? 'meater2' : 'meater',
        brand: 'MEATER',
        model: frame.model ?? (gen2 ? 'MEATER 2 Plus' : 'MEATER+'),
        kind: 'probe',
        address: frame.address.toUpperCase(),
        sensors: [],
        batteryPct,
      };
    }

    const gen2 = isMeaterGen2(frame, bytes.length);
    const sensors = gen2 ? decodeGen2Sensors(bytes) : decodeGen1Sensors(bytes);
    const batteryPct = explicitBattery ?? (statusBattery !== null ? statusBattery : undefined);

    if (sensors.length === 0 && batteryPct === undefined) return null;

    const reading: DecodedDeviceReading = {
      protocol: gen2 ? 'meater2' : 'meater',
      brand: 'MEATER',
      model: frame.model ?? (gen2 ? 'MEATER 2 Plus' : 'MEATER+'),
      kind: 'probe',
      address: frame.address.toUpperCase(),
      sensors,
    };
    if (batteryPct !== undefined) reading.batteryPct = batteryPct;
    if (gen2) {
      reading.warnings = [MEATER_GEN2_PROVISIONAL_WARNING];
    }
    return reading;
  },
};
