import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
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
export const GOVEE_H5055_COMPANY_IDS = ['0301', 'ec88'] as const;

interface ProbePairSpec {
  first: { role: SensorRole; mask: number };
  second: { role: SensorRole; mask: number };
}

/**
 * Probe group mapping matching govee-ble H5055 `SIX_PROBES_MAPPING`:
 * `sensor_ids & 0xC0` selects which pair of the 6 probe jacks is carried in this frame,
 * and the low 6 bits indicate which probes are plugged in.
 */
const SIX_PROBES_MAPPING: Record<number, ProbePairSpec> = {
  0x00: {
    first: { role: 'probe1', mask: 0x01 },
    second: { role: 'probe2', mask: 0x02 },
  },
  0x40: {
    first: { role: 'probe3', mask: 0x04 },
    second: { role: 'probe4', mask: 0x08 },
  },
  0x80: {
    first: { role: 'probe5', mask: 0x10 },
    second: { role: 'probe6', mask: 0x20 },
  },
};

function isUnpluggedGoveeTemp(raw: number): boolean {
  return raw === -1 || raw === 0x7fff || raw === -32768 || raw < -40 || raw > 350;
}

/**
 * Decode Govee H5055 passive BLE manufacturer payload (18-byte payload after company ID,
 * or 20-byte payload including the 2-byte 0x0301 / 0xEC88 prefix):
 * - byte 2: battery percent (lower 7 bits, 0..100)
 * - byte 3: sensor_ids (bits 7..6 = probe pair group, bits 5..0 = active probe bitmask)
 * - bytes 5..17: packed `<hhhchhh`:
 *     - offset 5 (int16 LE): first probe temp in °C (low alarm @7, high alarm @9, ctrl @11)
 *     - offset 12 (int16 LE): second probe temp in °C (low alarm @14, high alarm @16)
 */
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
    if (cid === '0301') return true;
    const name = frame.localName?.toUpperCase();
    if (name && (name.startsWith('GOVEE_H5055') || name.startsWith('GVH5055'))) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    if (!frame.rawHex) return null;
    const rawBytes = hexToBytes(frame.rawHex);
    if (!rawBytes || rawBytes.length < 18) return null;

    // Strip optional leading 2-byte company/header prefix if caller sent 20 bytes
    let data = rawBytes;
    if (
      rawBytes.length >= 20 &&
      ((rawBytes[0] === 0x03 && rawBytes[1] === 0x01) ||
        (rawBytes[0] === 0x01 && rawBytes[1] === 0x03) ||
        (rawBytes[0] === 0x88 && rawBytes[1] === 0xec))
    ) {
      data = rawBytes.subarray(2);
    }
    if (data.length < 18) return null;

    const rawBattery = data[2]! & 0x7f;
    const batteryPct = clampBattery(frame.battery) ?? (rawBattery <= 100 ? rawBattery : undefined);
    const sensorIds = data[3]!;
    const group = SIX_PROBES_MAPPING[sensorIds & 0xc0];
    if (!group) return null;

    const sensors: DecodedSensor[] = [];

    if ((sensorIds & group.first.mask) !== 0) {
      const temp1 = readInt16LE(data, 5);
      if (!isUnpluggedGoveeTemp(temp1)) {
        sensors.push(makeSensorFromC(group.first.role, temp1));
      }
    }

    if ((sensorIds & group.second.mask) !== 0) {
      const temp2 = readInt16LE(data, 12);
      if (!isUnpluggedGoveeTemp(temp2)) {
        sensors.push(makeSensorFromC(group.second.role, temp2));
      }
    }

    if (sensors.length === 0 && batteryPct === undefined) return null;

    const reading: DecodedDeviceReading = {
      protocol: 'govee_h5055',
      brand: 'Govee',
      model: frame.model ?? 'H5055',
      kind: 'probe',
      address: frame.address.toUpperCase(),
      sensors,
    };
    if (batteryPct !== undefined) reading.batteryPct = batteryPct;
    return reading;
  },
};
