import {
  clampBattery,
  decodeNormalizedSensors,
  hexToBytes,
  makeSensorFromC,
  normalizeCompanyId,
  normalizeHex,
  normalizeUuid,
  readUInt16LE,
  round1,
} from '../bytes.js';
import type { DecodedDeviceReading, DecodedSensor, ProtocolDecoder, RawFrame } from '../types.js';

export const CHEFIQ_COMPANY_ID = '05cd';
export const CHEFIQ_SERVICE_UUID = '048a00ff-cd06-4d57-a048-ccd5cb9f8f43';
export const CHEFIQ_NOT_MEASURED = 0x7ff0;

export interface ChefIqTemperatures {
  tipF: number | null;
  ring1F: number | null;
  ring2F: number | null;
  ambientF: number | null;
}

export type ChefIqSlotTemperatures = ChefIqTemperatures;

/**
 * Decode Chef iQ CQ60 record type 0x01 into structured `DecodedSensor[]` readings.
 */
export function decodeChefIqRecord01(payloadHex: string): DecodedSensor[] | null {
  const hex = normalizeHex(payloadHex);
  if (!hex || hex.length < 32 || hex.length > 62 || hex.slice(0, 2) !== '01') {
    return null;
  }
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length < 16) return null;

  const slotEntries: Array<{ index: number; role: 'tip' | 'ring1' | 'ring2' | 'ambient' }> = [
    { index: 2, role: 'tip' },
    { index: 3, role: 'ring1' },
    { index: 4, role: 'ring2' },
    { index: 6, role: 'ambient' },
  ];

  const sensors: DecodedSensor[] = [];
  for (const { index, role } of slotEntries) {
    const raw = readUInt16LE(bytes, 2 + index * 2);
    if (raw >= CHEFIQ_NOT_MEASURED) continue;
    const tempC = raw / 10;
    const tempF = round1(tempC * (9 / 5) + 32);
    if (tempF < -50 || tempF > 600) continue;
    sensors.push(makeSensorFromC(role, tempC));
  }
  return sensors;
}

/**
 * Chef iQ CQ60 manufacturer data (company 0x05CD), record type 0x01:
 * seven little-endian uint16 slots of tenths of a degree Celsius from byte 2.
 * Live captures map those slots to four sensors:
 * - slot 2 (bytes 6..7): tip
 * - slot 3 (bytes 8..9): ring1
 * - slot 4 (bytes 10..11): ring2
 * - slot 6 (bytes 14..15): ambient (slot 0 mirrors ambient)
 * Values >= 0x7FF0 mean the sensor has no measurement.
 * Preserves exact wire compatibility with Braai-AI shared/grill-box.ts.
 */
export function decodeChefIqTemperatures(payloadHex: string): ChefIqTemperatures | null {
  const hex = normalizeHex(payloadHex);
  if (!hex || hex.length < 32 || hex.length > 62 || hex.slice(0, 2) !== '01') {
    return null;
  }
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length < 16) return null;

  const slot = (index: number): number | null => {
    const raw = readUInt16LE(bytes, 2 + index * 2);
    if (raw >= CHEFIQ_NOT_MEASURED) return null;
    const fahrenheit = round1((raw / 10) * (9 / 5) + 32);
    return fahrenheit >= -50 && fahrenheit <= 600 ? fahrenheit : null;
  };

  return {
    tipF: slot(2),
    ring1F: slot(3),
    ring2F: slot(4),
    ambientF: slot(6),
  };
}

export const decodeChefIqSlotTemperatures = decodeChefIqTemperatures;

/**
 * CQ60 status record (type 0x03): bytes 2..7 are the MAC and byte 8 is the
 * battery percentage (0..100). Values > 100 are ignored.
 */
export function decodeChefIqBattery(statusHex: string): number | null {
  const hex = normalizeHex(statusHex);
  if (!hex || hex.length < 18 || hex.length > 62 || hex.slice(0, 2) !== '03') {
    return null;
  }
  const battery = parseInt(hex.slice(16, 18), 16);
  return battery <= 100 ? battery : null;
}

export const decodeChefIqBatteryHex = decodeChefIqBattery;

export const chefIqDecoder: ProtocolDecoder = {
  id: 'chefiq',
  aliases: ['chef_iq', 'cq60', 'chefiq_cq60'],
  brand: 'Chef iQ',
  models: ['CQ60', 'CQ60-4C-HUB'],
  companyIds: [CHEFIQ_COMPANY_ID],
  serviceUuids: [CHEFIQ_SERVICE_UUID],
  localNamePrefixes: ['CQ60', 'CHEF iQ'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (proto === 'chefiq' || proto === 'chef_iq' || proto === 'cq60' || proto === 'chefiq_cq60') {
      return true;
    }
    if (normalizeCompanyId(frame.companyId) === CHEFIQ_COMPANY_ID) return true;
    if (normalizeUuid(frame.serviceUuid) === CHEFIQ_SERVICE_UUID) return true;
    const name = frame.localName?.toUpperCase();
    if (name && (name.startsWith('CQ60') || name.startsWith('CHEF IQ'))) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    const explicitBattery = clampBattery(frame.battery);
    const statusBattery = frame.statusHex ? decodeChefIqBattery(frame.statusHex) : null;

    if (frame.rawHex) {
      const hex = normalizeHex(frame.rawHex);
      if (!hex) return null;

      // Status-only record (type 0x03)
      if (hex.startsWith('03')) {
        const batteryPct = explicitBattery ?? decodeChefIqBattery(hex) ?? undefined;
        if (batteryPct === undefined) return null;
        return {
          protocol: 'chefiq',
          brand: 'Chef iQ',
          model: frame.model ?? 'CQ60',
          kind: 'probe',
          address: frame.address.toUpperCase(),
          sensors: [],
          batteryPct,
        };
      }

      // Temperature record (type 0x01)
      const sensors = decodeChefIqRecord01(hex);
      if (sensors === null) return null;

      const batteryPct = explicitBattery ?? (statusBattery !== null ? statusBattery : undefined);
      if (sensors.length === 0 && batteryPct === undefined) return null;

      const reading: DecodedDeviceReading = {
        protocol: 'chefiq',
        brand: 'Chef iQ',
        model: frame.model ?? 'CQ60',
        kind: 'probe',
        address: frame.address.toUpperCase(),
        sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      return reading;
    }

    if (frame.normalized) {
      const sensors = decodeNormalizedSensors(frame.normalized);
      if (sensors.length === 0) return null;
      const batteryPct =
        explicitBattery ??
        (statusBattery !== null ? statusBattery : clampBattery(frame.normalized.batteryPct));
      const reading: DecodedDeviceReading = {
        protocol: 'chefiq',
        brand: frame.normalized.brand ?? 'Chef iQ',
        model: frame.model ?? frame.normalized.model ?? 'CQ60',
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

export const chefiqDecoder = chefIqDecoder;
