import {
  clampBattery,
  extractBitsLE,
  fToC,
  hexToBytes,
  makeSensorFromC,
  makeSensorFromF,
  normalizeCompanyId,
  normalizeUuid,
  readInt16BE,
  readInt16LE,
  readUInt16BE,
  readUInt16LE,
} from '../bytes.js';
import type { DecodedDeviceReading, DecodedSensor, ProtocolDecoder, RawFrame } from '../types.js';
import {
  validateDeclarativeSpec,
  type DeclarativeDeviceSpec,
  type DeclarativeSensorRule,
} from './schema.js';

function readRawField(bytes: Uint8Array, rule: DeclarativeSensorRule): number | null {
  switch (rule.format) {
    case 'uint8':
      if (rule.offset + 1 > bytes.length) return null;
      return bytes[rule.offset]!;
    case 'uint16le':
      if (rule.offset + 2 > bytes.length) return null;
      return readUInt16LE(bytes, rule.offset);
    case 'int16le':
      if (rule.offset + 2 > bytes.length) return null;
      return readInt16LE(bytes, rule.offset);
    case 'uint16be':
      if (rule.offset + 2 > bytes.length) return null;
      return readUInt16BE(bytes, rule.offset);
    case 'int16be':
      if (rule.offset + 2 > bytes.length) return null;
      return readInt16BE(bytes, rule.offset);
    case 'bits13le': {
      const startBit = rule.offset * 8 + (rule.bitOffset ?? 0);
      if (Math.ceil((startBit + 13) / 8) > bytes.length) return null;
      return extractBitsLE(bytes, startBit, 13);
    }
    default:
      return null;
  }
}

export function createDeclarativeDecoder(spec: DeclarativeDeviceSpec): ProtocolDecoder {
  if (!validateDeclarativeSpec(spec)) {
    throw new Error('Invalid declarative protocol specification');
  }

  const targetCompanyId = normalizeCompanyId(spec.match.companyId);
  const targetServiceUuid = normalizeUuid(spec.match.serviceUuid);
  const targetNamePrefix = spec.match.localNamePrefix?.toLowerCase();

  function matchesPayload(bytes: Uint8Array): boolean {
    if (spec.match.minLength !== undefined && bytes.length < spec.match.minLength) return false;
    if (spec.match.maxLength !== undefined && bytes.length > spec.match.maxLength) return false;
    if (spec.match.byteMatches) {
      for (const bm of spec.match.byteMatches) {
        if (bm.offset < 0 || bm.offset >= bytes.length) return false;
        const mask = bm.mask ?? 0xff;
        if ((bytes[bm.offset]! & mask) !== (bm.value & mask)) return false;
      }
    }
    return true;
  }

  return {
    id: spec.id,
    brand: spec.brand,
    models: [spec.model],
    companyIds: targetCompanyId ? [targetCompanyId] : undefined,
    serviceUuids: targetServiceUuid ? [targetServiceUuid] : undefined,
    localNamePrefixes: spec.match.localNamePrefix ? [spec.match.localNamePrefix] : undefined,

    matches(frame: RawFrame): boolean {
      if (frame.protocol && frame.protocol.toLowerCase() === spec.id.toLowerCase()) {
        return true;
      }
      if (targetCompanyId && normalizeCompanyId(frame.companyId) !== targetCompanyId) {
        return false;
      }
      if (targetServiceUuid && normalizeUuid(frame.serviceUuid) !== targetServiceUuid) {
        return false;
      }
      if (targetNamePrefix) {
        const name = frame.localName?.toLowerCase();
        if (!name || !name.startsWith(targetNamePrefix)) return false;
      }
      if (!targetCompanyId && !targetServiceUuid && !targetNamePrefix) {
        return false;
      }
      if (!frame.rawHex) return false;
      const bytes = hexToBytes(frame.rawHex);
      if (!bytes) return false;
      return matchesPayload(bytes);
    },

    decode(frame: RawFrame): DecodedDeviceReading | null {
      if (!frame.rawHex) return null;
      const bytes = hexToBytes(frame.rawHex);
      if (!bytes || !matchesPayload(bytes)) return null;

      const sensors: DecodedSensor[] = [];
      for (const rule of spec.sensors) {
        if (rule.validFlag) {
          if (rule.validFlag.offset >= bytes.length) continue;
          const masked = bytes[rule.validFlag.offset]! & rule.validFlag.mask;
          if (rule.validFlag.equals !== undefined) {
            if (masked !== rule.validFlag.equals) continue;
          } else if (masked === 0) {
            continue;
          }
        }

        const raw = readRawField(bytes, rule);
        if (raw === null) continue;
        if (rule.invalidValues && rule.invalidValues.includes(raw)) continue;
        if (rule.invalidAboveOrEqual !== undefined && raw >= rule.invalidAboveOrEqual) continue;

        const scaled = raw * rule.scale + (rule.tempOffset ?? 0);
        const unit = rule.unit ?? 'C';
        const tempC = unit === 'F' ? fToC(scaled) : scaled;
        const minC = rule.minC ?? -45;
        const maxC = rule.maxC ?? 550;
        if (tempC < minC || tempC > maxC) continue;

        sensors.push(
          unit === 'F' ? makeSensorFromF(rule.role, scaled) : makeSensorFromC(rule.role, scaled),
        );
      }

      let batteryPct = clampBattery(frame.battery);
      if (batteryPct === undefined && spec.battery && spec.battery.offset < bytes.length) {
        const rawBatt = bytes[spec.battery.offset]! & (spec.battery.mask ?? 0xff);
        const maxVal = spec.battery.maxValue ?? 100;
        if (rawBatt <= maxVal) {
          batteryPct = clampBattery(rawBatt * (spec.battery.scale ?? 1));
        }
      }

      let docked: boolean | undefined;
      if (spec.docked && spec.docked.offset < bytes.length) {
        docked = (bytes[spec.docked.offset]! & spec.docked.mask) === spec.docked.equals;
      }

      if (sensors.length === 0 && batteryPct === undefined && docked === undefined) {
        return null;
      }

      const reading: DecodedDeviceReading = {
        protocol: spec.id,
        brand: spec.brand,
        model: frame.model ?? spec.model,
        kind: spec.kind,
        address: frame.address.toUpperCase(),
        sensors,
      };
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      if (docked !== undefined) reading.docked = docked;
      return reading;
    },
  };
}
