import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
  makeSensorFromF,
  normalizeUuid,
  readInt16BE,
} from '../bytes.js';
import type {
  DecodedDeviceReading,
  DecodedSensor,
  ProtocolDecoder,
  RawFrame,
} from '../types.js';

export const GOVEE_H5191_SERVICE_UUID = '00009151-0000-1000-8000-00805f9b34fb';

/** Manufacturer data length after the 2-byte company id. */
const PAYLOAD_LENGTH = 20;
const PROBE_OFFSET = 8;
const AMBIENT_OFFSET = 14;

/** A sensor that has no reading sends 0xFFFF. Readings are never negative on the wire. */
function readHundredthsC(data: Uint8Array, offset: number): number | null {
  const raw = readInt16BE(data, offset);
  if (raw < 0 || raw > 31500) return null;
  return raw / 100;
}

/**
 * Decode a GoveeLife H5191 single wireless probe advertisement.
 *
 * The H5191 broadcasts its readings. It needs no connection and no account.
 *
 * Layout of the 20-byte manufacturer data (after the company id), confirmed on
 * hardware against the vendor app at room temperature and in ice water. The
 * layout agrees with the open-source govee-ble project:
 * - bytes 8..9: probe (food) temperature, signed int16 big-endian, hundredths of °C
 * - bytes 10..11: the alarm temperature set in the vendor app (not decoded)
 * - bytes 14..15: second temperature, same encoding, reported as `ambient`
 * - 0xFFFF in a temperature field: no reading (for example, probe in its charger)
 *
 * The company id is not constant. Each unit sends bytes of its own Bluetooth
 * address in that position, so match on the service UUID or the protocol hint.
 * A 22-byte input is accepted and treated as company id + payload.
 */
export function decodeGoveeH5191Bytes(rawBytes: Uint8Array): { sensors: DecodedSensor[] } | null {
  let data = rawBytes;
  if (data.length === PAYLOAD_LENGTH + 2) data = data.subarray(2);
  if (data.length !== PAYLOAD_LENGTH) return null;

  const sensors: DecodedSensor[] = [];
  const probeC = readHundredthsC(data, PROBE_OFFSET);
  if (probeC !== null) sensors.push(makeSensorFromC('tip', probeC));
  const ambientC = readHundredthsC(data, AMBIENT_OFFSET);
  if (ambientC !== null) sensors.push(makeSensorFromC('ambient', ambientC));

  if (sensors.length === 0) return null;
  return { sensors };
}

export const goveeH5191Decoder: ProtocolDecoder = {
  id: 'govee_h5191',
  aliases: ['h5191'],
  brand: 'Govee',
  models: ['H5191'],
  companyIds: [],
  serviceUuids: [GOVEE_H5191_SERVICE_UUID],
  localNamePrefixes: ['GVH5191'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (proto === 'govee_h5191' || proto === 'h5191') return true;
    if (proto) return false;
    if (normalizeUuid(frame.serviceUuid) === GOVEE_H5191_SERVICE_UUID) return true;
    return frame.localName?.toUpperCase().startsWith('GVH5191') ?? false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    const base = {
      protocol: 'govee_h5191',
      kind: 'probe' as const,
      address: frame.address.toUpperCase(),
    };

    if (frame.rawHex) {
      const rawBytes = hexToBytes(frame.rawHex);
      if (!rawBytes) return null;
      const parsed = decodeGoveeH5191Bytes(rawBytes);
      if (!parsed) return null;
      const reading: DecodedDeviceReading = {
        ...base,
        brand: 'Govee',
        model: frame.model ?? 'H5191',
        sensors: parsed.sensors,
      };
      const batteryPct = clampBattery(frame.battery);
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
        ...base,
        brand: frame.normalized.brand ?? 'Govee',
        model: frame.model ?? frame.normalized.model ?? 'H5191',
        sensors,
      };
      const batteryPct = clampBattery(frame.battery ?? frame.normalized.batteryPct);
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      return reading;
    }

    return null;
  },
};
