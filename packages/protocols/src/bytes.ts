import {
  VALID_SENSOR_ROLES,
  type DecodedSensor,
  type NormalizedDevicePayload,
  type SensorRole,
} from './types.js';

export const MIN_TEMP_F = -50;
export const MAX_INTERNAL_TEMP_F = 600;
/** High-heat ambient sensors (e.g., MEATER 2 Plus ceramic handle) reach ~1000°F / 550°C. */
export const MAX_AMBIENT_TEMP_F = 1050;

const HEX_RE = /^[0-9a-fA-F]+$/;

export function normalizeHex(hex: string): string | null {
  const cleaned = hex.replace(/[\s:-]/g, '').toLowerCase();
  if (cleaned.length === 0 || cleaned.length % 2 !== 0 || !HEX_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function hexToBytes(hex: string | undefined | null): Uint8Array | null {
  if (typeof hex !== 'string') return null;
  const cleaned = normalizeHex(hex);
  if (!cleaned) return null;
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function normalizeCompanyId(companyId?: string): string | undefined {
  if (!companyId) return undefined;
  const cleaned = companyId.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{1,4}$/.test(cleaned)) return undefined;
  return cleaned.padStart(4, '0');
}

export function normalizeUuid(uuid?: string): string | undefined {
  if (!uuid) return undefined;
  return uuid.trim().toLowerCase().replace(/^0x/, '');
}

export function readUInt16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8)) >>> 0;
}

export function readInt16LE(bytes: Uint8Array, offset: number): number {
  const u = readUInt16LE(bytes, offset);
  return u >= 0x8000 ? u - 0x10000 : u;
}

export function readUInt16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0;
}

export function readInt16BE(bytes: Uint8Array, offset: number): number {
  const u = readUInt16BE(bytes, offset);
  return u >= 0x8000 ? u - 0x10000 : u;
}

export function readUInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

/**
 * Extract `bitLength` unsigned bits starting at `bitOffset` (LSB-first within each byte).
 */
export function extractBitsLE(
  bytes: Uint8Array,
  bitOffset: number,
  bitLength: number,
): number {
  let value = 0;
  for (let i = 0; i < bitLength; i++) {
    const absBit = bitOffset + i;
    const byteIndex = absBit >> 3;
    const bitInByte = absBit & 7;
    if (byteIndex >= bytes.length) return 0;
    const bit = (bytes[byteIndex]! >> bitInByte) & 1;
    value |= bit << i;
  }
  return value >>> 0;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function cToF(tempC: number): number {
  return (tempC * 9) / 5 + 32;
}

export function fToC(tempF: number): number {
  return ((tempF - 32) * 5) / 9;
}

export function makeSensorFromC(role: SensorRole, tempC: number): DecodedSensor {
  return {
    role,
    tempC: round2(tempC),
    tempF: round1(cToF(tempC)),
  };
}

export function makeSensorFromF(role: SensorRole, tempF: number): DecodedSensor {
  return {
    role,
    tempC: round2(fToC(tempF)),
    tempF: round1(tempF),
  };
}

export function isAmbientLikeRole(role: SensorRole): boolean {
  return role === 'ambient' || role === 'grill' || role === 'surface';
}

export function isValidTempF(fahrenheit: number, highHeat = false): boolean {
  if (!Number.isFinite(fahrenheit)) return false;
  const max = highHeat ? MAX_AMBIENT_TEMP_F : MAX_INTERNAL_TEMP_F;
  return fahrenheit >= MIN_TEMP_F && fahrenheit <= max;
}

export function clampBattery(value: number | null | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  return rounded >= 0 && rounded <= 100 ? rounded : undefined;
}

export function decodeNormalizedSensors(
  payload: NormalizedDevicePayload | undefined,
): DecodedSensor[] {
  if (!payload || !Array.isArray(payload.sensors)) return [];
  const sensors: DecodedSensor[] = [];
  for (const entry of payload.sensors) {
    if (!entry || !VALID_SENSOR_ROLES.has(entry.slot)) continue;
    let decoded: DecodedSensor | null = null;
    if (typeof entry.tempC === 'number' && Number.isFinite(entry.tempC)) {
      decoded = makeSensorFromC(entry.slot, entry.tempC);
    } else if (typeof entry.tempF === 'number' && Number.isFinite(entry.tempF)) {
      decoded = makeSensorFromF(entry.slot, entry.tempF);
    }
    if (decoded && isValidTempF(decoded.tempF, isAmbientLikeRole(entry.slot))) {
      sensors.push(decoded);
    }
  }
  return sensors;
}
