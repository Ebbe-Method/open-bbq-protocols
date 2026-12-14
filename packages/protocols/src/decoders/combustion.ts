import {
  clampBattery,
  extractBitsLE,
  hexToBytes,
  makeSensorFromC,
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
 * from the tip to the ceramic handle/ambient end.
 */
export const COMBUSTION_SENSOR_ROLES: readonly SensorRole[] = [
  'tip', // T1
  'internal', // T2
  'ring1', // T3
  'ring2', // T4
  'ring3', // T5
  'ring4', // T6
  'surface', // T7
  'ambient', // T8
];

/**
 * Official Combustion Inc. Probe BLE Specification (`probe_ble_specification.rst`)
 * encodes the 8 packed 13-bit probe temperatures (104 bits / 13 bytes) at 0.05°C/LSB
 * with a -20°C offset (`tempC = raw * 0.05 - 20`, valid raw 1..8191 => -19.95°C..+389.55°C;
 * raw 0 = invalid/unmeasured).
 * Note: 0.1°C/LSB is used only for Combustion Engine/prediction setpoint fields, not T1..T8.
 */
export const COMBUSTION_PROBE_SCALE_C = 0.05;
export const COMBUSTION_PROBE_OFFSET_C = -20.0;

/**
 * Helper to pack 8 temperatures in °C into Combustion's 13-byte (104-bit) LSB-first block.
 * Useful for unit testing and synthetic Golden Capture Bundle generation.
 */
export function packCombustionTemperatures(tempsC: readonly (number | null)[]): Uint8Array {
  const out = new Uint8Array(13);
  for (let i = 0; i < 8; i++) {
    const temp = tempsC[i];
    const raw =
      temp === null || temp === undefined
        ? 0
        : Math.max(1, Math.min(0x1fff, Math.round((temp - COMBUSTION_PROBE_OFFSET_C) / COMBUSTION_PROBE_SCALE_C)));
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
 * Combustion Inc. passive BLE Manufacturer Data (Company ID 0x09C7) decoder:
 * Layout (after 2-byte Company ID 0x09C7 is stripped by BLE stack; also accepts leading `c709`):
 * - byte 0: productType (0x01 = Predictive Probe, 0x02 = MeatNet Repeater Node)
 * - bytes 1..4: serialNumber (uint32 LE)
 * - bytes 5..17: 13 bytes (104 bits) = 8 x 13-bit unsigned LSB-first temperatures T1..T8
 * - byte 18 (optional): mode/color/ID (bits 1..0 = mode; 0 = normal, 1 = instant read, 3 = error)
 * - byte 19 (optional): battery & virtual sensors (bit 0 = lowBattery flag)
 */
export const combustionDecoder: ProtocolDecoder = {
  id: 'combustion',
  aliases: ['combustion_inc', 'cpt'],
  brand: 'Combustion Inc.',
  models: ['Predictive Thermometer', 'Predictive Thermometer Gen 2'],
  companyIds: [COMBUSTION_COMPANY_ID],
  localNamePrefixes: ['Combustion'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (proto === 'combustion' || proto === 'combustion_inc' || proto === 'cpt') return true;
    if (normalizeCompanyId(frame.companyId) === COMBUSTION_COMPANY_ID) return true;
    const name = frame.localName?.toLowerCase();
    if (name && name.startsWith('combustion')) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    if (!frame.rawHex) return null;
    let bytes = hexToBytes(frame.rawHex);
    if (!bytes) return null;

    // Accept either raw payload starting at productType OR full mfg block prefixed with C7 09
    if (bytes.length >= 20 && bytes[0] === 0xc7 && bytes[1] === 0x09) {
      bytes = bytes.subarray(2);
    }

    // Need at least 1 (productType) + 4 (serial) + 13 (packed temps) = 18 bytes
    if (bytes.length < 18) return null;
    const productType = bytes[0]!;
    if (productType !== 0x01 && productType !== 0x02) return null;

    // Validate serial is readable (bytes 1..4)
    void readUInt32LE(bytes, 1);

    const tempBlock = bytes.subarray(5, 18);
    const sensors: DecodedSensor[] = [];

    for (let i = 0; i < COMBUSTION_SENSOR_ROLES.length; i++) {
      const raw = extractBitsLE(tempBlock, i * 13, 13);
      if (raw === 0 || raw === 0x1fff) continue;
      const tempC = raw * COMBUSTION_PROBE_SCALE_C + COMBUSTION_PROBE_OFFSET_C;
      if (tempC < -20 || tempC > 390) continue;
      sensors.push(makeSensorFromC(COMBUSTION_SENSOR_ROLES[i]!, tempC));
    }

    const warnings: string[] = [];
    let batteryPct = clampBattery(frame.battery);

    if (bytes.length >= 20) {
      const lowBattery = (bytes[19]! & 0x01) !== 0;
      if (lowBattery) {
        warnings.push('Probe reported low battery flag');
        if (batteryPct === undefined) batteryPct = 10;
      } else if (batteryPct === undefined) {
        // Combustion broadcasts only a low-battery bit (no granular percentage)
        batteryPct = 100;
      }
    }

    if (sensors.length === 0 && batteryPct === undefined) return null;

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
  },
};
