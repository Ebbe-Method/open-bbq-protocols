import {
  clampBattery,
  extractBitsLE,
  hexToBytes,
  makeSensorFromC,
  makeSensorFromF,
  normalizeCompanyId,
  readUInt32LE,
} from '../bytes.js';
import type {
  DecodedDeviceReading,
  DecodedSensor,
  ProtocolDecoder,
  RawFrame,
  SensorRole,
} from '../types.js';

export const COMBUSTION_COMPANY_ID = '09c7';

/**
 * Combustion Inc. Predictive Thermometer exposes 8 distinct onboard sensors (T1..T8)
 * from the tip to the ceramic handle/ambient end (matches Braai-AI PR #375 role order).
 */
export const COMBUSTION_SENSOR_ROLES: readonly SensorRole[] = [
  'tip', // T1
  'ring1', // T2
  'ring2', // T3
  'ring3', // T4
  'ring4', // T5
  'internal', // T6
  'surface', // T7
  'ambient', // T8
];

/**
 * Official Combustion Inc. Probe BLE Specification (`probe_ble_specification.rst`):
 * 8 packed 13-bit probe temperatures (104 bits / 13 bytes) at 0.05°C/LSB with -20°C offset:
 *   tempC = raw * 0.05 - 20.0 (valid raw 1..8190 => -19.95°C..+389.50°C; 0 and 0x1FFF = unmeasured).
 */
export const COMBUSTION_PROBE_SCALE_C = 0.05;
export const COMBUSTION_PROBE_OFFSET_C = -20.0;

/**
 * Pack 8 temperatures in °C into Combustion's 13-byte (104-bit) LSB-first block.
 */
export function packCombustionTemperatures(tempsC: readonly (number | null)[]): Uint8Array {
  const out = new Uint8Array(13);
  for (let i = 0; i < 8; i++) {
    const temp = tempsC[i];
    const raw =
      temp === null || temp === undefined
        ? 0
        : Math.max(
            1,
            Math.min(
              0x1ffe,
              Math.round((temp - COMBUSTION_PROBE_OFFSET_C) / COMBUSTION_PROBE_SCALE_C),
            ),
          );
    const startBit = i * 13;
    for (let b = 0; b < 13; b++) {
      if ((raw >> b) & 1) {
        const absBit = startBit + b;
        out[absBit >> 3]! |= 1 << (absBit & 7);
      }
    }
  }
  return out;
}

/**
 * Decode Combustion Inc. Predictive Thermometer bytes (supports full 18+ byte probe
 * manufacturer payload starting with productType=0x01, optional leading `c7 09` company ID,
 * or a raw 13-byte packed temperature block directly).
 */
export function decodeCombustionBytes(rawBytes: Uint8Array): DecodedSensor[] | null {
  let bytes = rawBytes;
  if (bytes.length >= 20 && bytes[0] === 0xc7 && bytes[1] === 0x09) {
    bytes = bytes.subarray(2);
  }

  let tempOffset: number;
  if (bytes.length >= 18) {
    if (bytes[0] !== 0x01) return null;
    void readUInt32LE(bytes, 1);
    tempOffset = 5;
  } else if (bytes.length === 13) {
    tempOffset = 0;
  } else {
    return null;
  }

  const tempBlock = bytes.subarray(tempOffset, tempOffset + 13);
  const sensors: DecodedSensor[] = [];
  for (let i = 0; i < COMBUSTION_SENSOR_ROLES.length; i++) {
    const raw = extractBitsLE(tempBlock, i * 13, 13);
    if (raw === 0 || raw === 0x1fff) continue;
    const tempC = raw * COMBUSTION_PROBE_SCALE_C + COMBUSTION_PROBE_OFFSET_C;
    if (tempC < -20 || tempC > 390) continue;
    sensors.push(makeSensorFromC(COMBUSTION_SENSOR_ROLES[i]!, tempC));
  }
  return sensors.length > 0 ? sensors : null;
}

export const combustionDecoder: ProtocolDecoder = {
  id: 'combustion',
  aliases: ['combustion_inc', 'cpt', 'predictive_thermometer'],
  brand: 'Combustion Inc.',
  models: ['Predictive Thermometer', 'Predictive Thermometer Gen 2'],
  companyIds: [COMBUSTION_COMPANY_ID],
  localNamePrefixes: ['Combustion'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (
      proto === 'combustion' ||
      proto === 'combustion_inc' ||
      proto === 'cpt' ||
      proto === 'predictive_thermometer'
    ) {
      return true;
    }
    if (normalizeCompanyId(frame.companyId) === COMBUSTION_COMPANY_ID) return true;
    const name = frame.localName?.toLowerCase();
    if (name && name.startsWith('combustion')) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    if (frame.rawHex) {
      let bytes = hexToBytes(frame.rawHex);
      if (!bytes) return null;
      if (bytes.length >= 20 && bytes[0] === 0xc7 && bytes[1] === 0x09) {
        bytes = bytes.subarray(2);
      }

      const sensors = decodeCombustionBytes(bytes);
      if (!sensors) return null;

      const warnings: string[] = [];
      let batteryPct = clampBattery(frame.battery);

      if (bytes.length >= 20) {
        const lowBattery = (bytes[19]! & 0x01) !== 0;
        if (lowBattery) {
          warnings.push('Probe reported low battery flag');
          if (batteryPct === undefined) batteryPct = 10;
        } else if (batteryPct === undefined) {
          batteryPct = 100;
        }
      }

      const reading: DecodedDeviceReading = {
        protocol: 'combustion',
        brand: 'Combustion Inc.',
        model: frame.model ?? 'Predictive Thermometer',
        kind: 'probe',
        address: frame.address.toUpperCase(),
        sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      if (warnings.length > 0) reading.warnings = warnings;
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
        protocol: 'combustion',
        brand: frame.normalized.brand ?? 'Combustion Inc.',
        model: frame.model ?? frame.normalized.model ?? 'Predictive Thermometer',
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
