import {
  clampBattery,
  hexToBytes,
  makeSensorFromC,
  makeSensorFromF,
  normalizeUuid,
} from '../bytes.js';
import type { DecodedDeviceReading, DecodedSensor, ProtocolDecoder, RawFrame } from '../types.js';

export const THERMOPRO_TP938_SERVICE_UUID = '1086fff0-3343-4817-8bb2-b32206336ce8';
export const THERMOPRO_TP938_NOTIFY_CHAR_UUID = '1086fff2-3343-4817-8bb2-b32206336ce8';
export const THERMOPRO_TP938_NOTIFY_UUID = THERMOPRO_TP938_NOTIFY_CHAR_UUID;

/**
 * Decode ThermoPro TP938 / TP920W telemetry frame (command 0x30):
 *   Frame layout: [0x30][len][battery][...][bcd_hi][bcd_lo][checksum]
 *   - end = 2 + bytes[1]; checksum = sum(bytes[0..end-1]) & 0xFF === bytes[end]
 *   - battery = bytes[2] (0..100)
 *   - temperature = 4 BCD nibbles at bytes[5..6] representing tenths of °C
 * Preserves exact wire compatibility with Braai-AI braai-box.yaml.
 */
export function decodeThermoProTp938Frame(
  input: Uint8Array | string,
): { tempC: number; batteryPct?: number } | null {
  const bytes = typeof input === 'string' ? hexToBytes(input) : input;
  if (!bytes || bytes.length < 8 || bytes[0] !== 0x30) return null;
  const end = 2 + bytes[1]!;
  if (bytes.length <= end || end < 7) return null;

  let sum = 0;
  for (let i = 0; i < end; i++) {
    sum = (sum + bytes[i]!) & 0xff;
  }
  if (sum !== bytes[end]) return null;

  const d0 = (bytes[5]! >> 4) & 0x0f;
  const d1 = bytes[5]! & 0x0f;
  const d2 = (bytes[6]! >> 4) & 0x0f;
  const d3 = bytes[6]! & 0x0f;
  if (d0 > 9 || d1 > 9 || d2 > 9 || d3 > 9) return null;

  const tempC = (d0 * 1000 + d1 * 100 + d2 * 10 + d3) / 10;
  if (tempC < -50 || tempC > 450) return null;

  const batteryPct = clampBattery(bytes[2]);
  return batteryPct !== undefined ? { tempC, batteryPct } : { tempC };
}

export const thermoProTp938Decoder: ProtocolDecoder = {
  id: 'thermopro_tp938',
  aliases: ['thermopro', 'tp938', 'tp920w', 'tempgauge'],
  brand: 'ThermoPro',
  models: ['TP938', 'TP920W'],
  serviceUuids: [THERMOPRO_TP938_SERVICE_UUID],
  localNamePrefixes: ['TP938', 'TP920'],

  matches(frame: RawFrame): boolean {
    const proto = frame.protocol?.toLowerCase();
    if (
      proto === 'thermopro_tp938' ||
      proto === 'thermopro' ||
      proto === 'tp938' ||
      proto === 'tp920w' ||
      proto === 'tempgauge'
    ) {
      return true;
    }
    if (normalizeUuid(frame.serviceUuid) === THERMOPRO_TP938_SERVICE_UUID) return true;
    if (normalizeUuid(frame.sourceId) === THERMOPRO_TP938_NOTIFY_CHAR_UUID) return true;
    const name = frame.localName?.toUpperCase();
    if (name && (name.startsWith('TP938') || name.startsWith('TP920'))) return true;
    return false;
  },

  decode(frame: RawFrame): DecodedDeviceReading | null {
    // Support normalized passthrough for pre-decoded gauge frames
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
        protocol: 'thermopro_tp938',
        brand: frame.normalized.brand ?? 'ThermoPro',
        model: frame.model ?? frame.normalized.model ?? 'TP938',
        kind: frame.normalized.kind ?? 'gauge',
        address: frame.address.toUpperCase(),
        sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      return reading;
    }

    if (!frame.rawHex) return null;
    const bytes = hexToBytes(frame.rawHex);
    if (!bytes) return null;

    const decoded = decodeThermoProTp938Frame(bytes);
    if (!decoded) return null;

    const batteryPct = clampBattery(frame.battery) ?? decoded.batteryPct;
    const reading: DecodedDeviceReading = {
      protocol: 'thermopro_tp938',
      brand: 'ThermoPro',
      model: frame.model ?? (frame.localName?.startsWith('TP920') ? 'TP920W' : 'TP938'),
      kind: 'gauge',
      address: frame.address.toUpperCase(),
      sensors: [makeSensorFromC('grill', decoded.tempC)],
    };
    if (batteryPct !== undefined) reading.batteryPct = batteryPct;
    return reading;
  },
};

export const thermoproTp938Decoder = thermoProTp938Decoder;
