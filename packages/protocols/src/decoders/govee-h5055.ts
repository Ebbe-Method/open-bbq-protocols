import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
  makeSensorFromF,
  normalizeCompanyId,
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

export const GOVEE_H5055_SERVICE_UUID = '00005550-0000-1000-8000-00805f9b34fb';
export const GOVEE_H5055_COMPANY_IDS = ['ec88', '88ec', '0301'] as const;

const PROBE_ROLES: readonly SensorRole[] = [
  'probe1',
  'probe2',
  'probe3',
  'probe4',
  'probe5',
  'probe6',
];

function isUnpluggedGoveeTemp(rawTenthsC: number): boolean {
  return (
    rawTenthsC === 0x7fff ||
    rawTenthsC === -32768 ||
    rawTenthsC === -1 ||
    rawTenthsC < -450 ||
    rawTenthsC > 3150
  );
}

/**
 * Decode Govee H5055 passive BLE multi-probe advertisement payload.
 *
 * Open-source H5055 layout (govee-ble / Theengs Decoder, parity with Braai-AI PR #375):
 * - Optional 2-byte company/header prefix (`03 01`, `01 03`, or `88 ec`) stripped if length >= 20
 * - byte 2: battery percent (lower 7 bits, 0..100)
 * - byte 3: active probe pair bitmask:
 *   - 0x01 / 0x02 => probe1 & probe2
 *   - 0x04 / 0x08 => probe3 & probe4
 *   - 0x10 / 0x20 => probe5 & probe6
 *   (upper group bits 0x40 / 0x80 are tolerated transparently)
 * - bytes 5..17: packed `<hhhchhh` (probe A current/low/high, sep, probe B current/low/high)
 *   as signed int16 LE in tenths of °C (`raw / 10`). Sentinels (`0x7FFF`, `-32768`, `-1`) are unplugged.
 */
export function decodeGoveeH5055Bytes(
  rawBytes: Uint8Array,
): { sensors: DecodedSensor[]; batteryPct?: number } | null {
  if (rawBytes.length < 14) return null;

  let data = rawBytes;
  if (
    rawBytes.length >= 20 &&
    ((rawBytes[0] === 0x03 && rawBytes[1] === 0x01) ||
      (rawBytes[0] === 0x01 && rawBytes[1] === 0x03) ||
      (rawBytes[0] === 0x88 && rawBytes[1] === 0xec))
  ) {
    data = rawBytes.subarray(2);
  }
  if (data.length < 14) return null;

  const rawBattery = data[2]! & 0x7f;
  const batteryPct = rawBattery <= 100 ? rawBattery : undefined;
  const selector = data[3]!;

  let baseIndex: number;
  let hasA: boolean;
  let hasB: boolean;

  if (selector & 0x30) {
    baseIndex = 4;
    hasA = (selector & 0x10) !== 0;
    hasB = (selector & 0x20) !== 0;
  } else if (selector & 0x0c) {
    baseIndex = 2;
    hasA = (selector & 0x04) !== 0;
    hasB = (selector & 0x08) !== 0;
  } else if (selector & 0x03) {
    baseIndex = 0;
    hasA = (selector & 0x01) !== 0;
    hasB = (selector & 0x02) !== 0;
  } else {
    return null;
  }

  const readProbe = (offset: number, role: SensorRole): DecodedSensor | null => {
    if (offset + 2 > data.length) return null;
    const raw = readInt16LE(data, offset);
    if (isUnpluggedGoveeTemp(raw)) return null;
    return makeSensorFromC(role, raw / 10);
  };

  const sensors: DecodedSensor[] = [];
  if (hasA) {
    const a = readProbe(5, PROBE_ROLES[baseIndex]!);
    if (a) sensors.push(a);
  }
  if (hasB && data.length >= 14) {
    const b = readProbe(12, PROBE_ROLES[baseIndex + 1]!);
    if (b) sensors.push(b);
  }

  if (sensors.length === 0 && batteryPct === undefined) return null;
  return batteryPct !== undefined ? { sensors, batteryPct } : { sensors };
}

export const goveeH5055Decoder: ProtocolDecoder = {
  id: 'govee_h5055',
  aliases: ['govee', 'h5055'],
  brand: 'Govee',
  models: ['H5055'],
  companyIds: GOVEE_H5055_COMPANY_IDS,
  serviceUuids: [GOVEE_H5055_SERVICE_UUID],
  localNamePrefixes: ['Govee_H5055', 'GVH5055'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (proto === 'govee_h5055' || proto === 'govee' || proto === 'h5055') return true;
    if (normalizeUuid(frame.serviceUuid) === GOVEE_H5055_SERVICE_UUID) return true;
    const cid = normalizeCompanyId(frame.companyId);
    if (cid === 'ec88' || cid === '88ec' || cid === '0301') return true;
    const name = frame.localName?.toUpperCase();
    if (name && (name.startsWith('GOVEE_H5055') || name.startsWith('GVH5055'))) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    if (frame.rawHex) {
      const rawBytes = hexToBytes(frame.rawHex);
      if (!rawBytes) return null;
      const parsed = decodeGoveeH5055Bytes(rawBytes);
      if (!parsed) return null;
      const batteryPct = clampBattery(frame.battery) ?? parsed.batteryPct;
      if (parsed.sensors.length === 0 && batteryPct === undefined) return null;
      const reading: DecodedDeviceReading = {
        protocol: 'govee_h5055',
        brand: 'Govee',
        model: frame.model ?? 'H5055',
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
      const batteryPct = clampBattery(frame.battery ?? frame.normalized.batteryPct);
      const reading: DecodedDeviceReading = {
        protocol: 'govee_h5055',
        brand: frame.normalized.brand ?? 'Govee',
        model: frame.model ?? frame.normalized.model ?? 'H5055',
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
