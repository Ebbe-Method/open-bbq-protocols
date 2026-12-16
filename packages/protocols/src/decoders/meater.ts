import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
  makeSensorFromF,
  normalizeUuid,
  readInt16LE,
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
export const MEATER_GEN2_SERVICE_UUID = 'c9e2746c-59f1-4e54-a0dd-e1e54555cf8b';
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
  'MEATER Gen 2 / Pro 6-sensor decoding (signed 1/32°C on service c9e2746c) is pending hardware Golden Capture Bundle verification.';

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

export const decodeMeaterBatteryHex = decodeMeaterBattery;

/**
 * Determine whether a MEATER frame belongs to Gen 2 / Pro (6 sensors) vs Gen 1 (2 sensors).
 * Auto-detects by payload length (>= 12 bytes), Gen 2 service UUID (`c9e2746c-...`),
 * explicit protocol/model/localName hints, or firmware revision (`v2.x` / `v3.x`).
 */
export function isMeaterGen2(frame: RawFrame, byteLength: number): boolean {
  if (byteLength >= 12) return true;
  const proto = frame.protocol?.toLowerCase();
  if (
    proto === 'meater2' ||
    proto === 'meater_2_plus' ||
    proto === 'meater_pro' ||
    proto === 'meater-2-plus'
  ) {
    return true;
  }
  if (normalizeUuid(frame.serviceUuid) === MEATER_GEN2_SERVICE_UUID) return true;
  if (frame.model && /meater\s*(2|pro)/i.test(frame.model)) return true;
  if (frame.localName && /meater\s*(2|pro)/i.test(frame.localName)) return true;
  if (frame.firmwareRev && /^v?[23]\./i.test(frame.firmwareRev.trim())) return true;
  return false;
}

/**
 * Gen 1 MEATER / MEATER+ 1/16°C temperature decoding with ambient compensation:
 *   tipC       = (tipRaw + 8) / 16
 *   ambientRaw = tipRaw + max(0, round(((ambRaw - min(48, oaRaw)) * 16) * (589 / 1487)))
 *   ambientC   = (ambientRaw + 8) / 16
 */
export function decodeMeaterGen1(bytes: Uint8Array): DecodedSensor[] {
  if (bytes.length < 6) return [];
  const tipRaw = readUInt16LE(bytes, 0);
  const ra = readUInt16LE(bytes, 2);
  const oa = readUInt16LE(bytes, 4);

  if (tipRaw === 0xffff || tipRaw === 0x7fff) return [];

  const sensors: DecodedSensor[] = [];
  const tipC = (tipRaw + 8) / 16;
  if (tipC >= -45 && tipC <= 315) {
    sensors.push(makeSensorFromC('tip', tipC));
  }

  if (ra !== 0xffff && oa !== 0xffff) {
    const minVal = Math.min(48, oa);
    const ambientDelta = Math.max(0, Math.round(((ra - minVal) * 16 * 589) / 1487));
    const ambientC = (tipRaw + ambientDelta + 8) / 16;
    if (ambientC >= -45 && ambientC <= 565) {
      sensors.push(makeSensorFromC('ambient', ambientC));
    }
  }
  return sensors;
}

/**
 * Gen 2 MEATER 2 Plus / MEATER Pro 6-sensor decoding (5 internal + 1 high-heat ambient):
 * 6 consecutive signed int16 LE values scaled by 1/32°C (`raw / 32`).
 * Supports negative temperatures (e.g., frozen meat / ice bath) and high-heat ambient up to ~1050°F (565°C).
 */
export function decodeMeaterGen2(bytes: Uint8Array): DecodedSensor[] {
  if (bytes.length < 12) return [];
  const sensors: DecodedSensor[] = [];
  for (let i = 0; i < MEATER_GEN2_ROLES.length; i++) {
    const raw = readInt16LE(bytes, i * 2);
    if (raw === 0x7fff || raw === -32768) continue;
    const tempC = raw / 32;
    const isAmbient = i === MEATER_GEN2_ROLES.length - 1;
    const maxC = isAmbient ? 565 : 315;
    if (tempC < -45 || tempC > maxC) continue;
    sensors.push(makeSensorFromC(MEATER_GEN2_ROLES[i]!, tempC));
  }
  return sensors;
}

export const meaterDecoder: ProtocolDecoder = {
  id: 'meater',
  aliases: ['meater1', 'meater2', 'meater_plus', 'meater_2_plus', 'meater_pro', 'meater-2-plus'],
  brand: 'MEATER',
  models: ['MEATER', 'MEATER+', 'MEATER 2 Plus', 'MEATER Pro'],
  serviceUuids: [MEATER_SERVICE_UUID, MEATER_GEN2_SERVICE_UUID],
  localNamePrefixes: ['MEATER'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (
      proto === 'meater' ||
      proto === 'meater1' ||
      proto === 'meater2' ||
      proto === 'meater_plus' ||
      proto === 'meater_2_plus' ||
      proto === 'meater_pro' ||
      proto === 'meater-2-plus'
    ) {
      return true;
    }
    const svc = normalizeUuid(frame.serviceUuid);
    if (svc === MEATER_SERVICE_UUID || svc === MEATER_GEN2_SERVICE_UUID) return true;
    const src = normalizeUuid(frame.sourceId);
    if (src === MEATER_TEMP_CHAR_UUID || src === MEATER_BATTERY_CHAR_UUID) return true;
    const name = frame.localName?.toUpperCase();
    if (name && name.startsWith('MEATER')) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    const explicitBattery = clampBattery(frame.battery);
    const statusBattery = frame.statusHex ? decodeMeaterBattery(frame.statusHex) : null;
    const batteryPct = explicitBattery ?? (statusBattery !== null ? statusBattery : undefined);
    const src = normalizeUuid(frame.sourceId);

    if (frame.rawHex) {
      const bytes = hexToBytes(frame.rawHex);
      if (!bytes) return null;

      // Battery-only characteristic frame
      if (src === MEATER_BATTERY_CHAR_UUID) {
        const batt = explicitBattery ?? decodeMeaterBattery(frame.rawHex) ?? undefined;
        if (batt === undefined) return null;
        const gen2 = isMeaterGen2(frame, 0);
        return {
          protocol: gen2 ? 'meater2' : 'meater',
          brand: 'MEATER',
          model: frame.model ?? frame.localName?.trim() ?? (gen2 ? 'MEATER 2 Plus' : 'MEATER+'),
          kind: 'probe',
          address: frame.address.toUpperCase(),
          sensors: [],
          batteryPct: batt,
        };
      }

      if (bytes.length >= 12) {
        const sensors = decodeMeaterGen2(bytes);
        if (sensors.length === 0 && batteryPct === undefined) return null;
        const reading: DecodedDeviceReading = {
          protocol: 'meater2',
          brand: 'MEATER',
          model: frame.model ?? frame.localName?.trim() ?? 'MEATER 2 Plus',
          kind: 'probe',
          address: frame.address.toUpperCase(),
          sensors,
          warnings: [MEATER_GEN2_PROVISIONAL_WARNING],
        };
        if (batteryPct !== undefined) reading.batteryPct = batteryPct;
        return reading;
      }

      const sensors = decodeMeaterGen1(bytes);
      if (sensors.length === 0 && batteryPct === undefined) return null;
      const gen2Hint = isMeaterGen2(frame, bytes.length);
      const reading: DecodedDeviceReading = {
        protocol: gen2Hint ? 'meater2' : 'meater',
        brand: 'MEATER',
        model: frame.model ?? frame.localName?.trim() ?? (gen2Hint ? 'MEATER 2 Plus' : 'MEATER+'),
        kind: 'probe',
        address: frame.address.toUpperCase(),
        sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      if (gen2Hint) reading.warnings = [MEATER_GEN2_PROVISIONAL_WARNING];
      return reading;
    }

    if (frame.normalized && frame.normalized.sensors.length > 0) {
      const sensors: DecodedSensor[] = [];
      for (const entry of frame.normalized.sensors) {
        if (typeof entry.tempC === 'number' && Number.isFinite(entry.tempC)) {
          sensors.push(makeSensorFromC(entry.slot, entry.tempC));
        } else if (typeof entry.tempF === 'number' && Number.isFinite(entry.tempF)) {
          sensors.push(makeSensorFromF(entry.slot, entry.tempF));
        }
      }
      if (sensors.length === 0) return null;
      const gen2 = isMeaterGen2(frame, 0) || sensors.length > 2;
      const reading: DecodedDeviceReading = {
        protocol: gen2 ? 'meater2' : 'meater',
        brand: frame.normalized.brand ?? 'MEATER',
        model: frame.model ?? frame.normalized.model ?? (gen2 ? 'MEATER 2 Plus' : 'MEATER+'),
        kind: frame.normalized.kind ?? 'probe',
        address: frame.address.toUpperCase(),
        sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      if (frame.normalized.docked !== undefined) reading.docked = frame.normalized.docked;
      return reading;
    }

    return null;
  },
};
