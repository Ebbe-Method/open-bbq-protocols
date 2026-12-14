import type { DeviceKind, SensorRole } from '../types.js';

export type DeclarativeFieldFormat =
  | 'uint8'
  | 'uint16le'
  | 'int16le'
  | 'uint16be'
  | 'int16be'
  | 'bits13le';

export interface DeclarativeByteMatch {
  offset: number;
  value: number;
  mask?: number;
}

export interface DeclarativeValidFlag {
  offset: number;
  mask: number;
  /** If omitted, requires `(bytes[offset] & mask) !== 0`. */
  equals?: number;
}

export interface DeclarativeSensorRule {
  role: SensorRole;
  format: DeclarativeFieldFormat;
  /** Byte offset for byte-aligned formats, or starting byte for bit-packed formats. */
  offset: number;
  /** Additional bit offset relative to `offset * 8` (used by `bits13le`). */
  bitOffset?: number;
  /** Multiplier applied to raw integer before adding `tempOffset`. E.g. 0.1 for tenths. */
  scale: number;
  /** Offset added after scaling. E.g. -20 for Combustion. */
  tempOffset?: number;
  /** Unit of the raw wire reading. Defaults to `'C'`. */
  unit?: 'C' | 'F';
  /** Raw integer values that represent unplugged/unmeasured sentinels. */
  invalidValues?: number[];
  /** Raw integer threshold at or above which the sensor is treated as unmeasured. */
  invalidAboveOrEqual?: number;
  /** Valid temperature bounds in Celsius (inclusive). Defaults to -45..550°C. */
  minC?: number;
  maxC?: number;
  /** Optional bitflag guard indicating this channel is active. */
  validFlag?: DeclarativeValidFlag;
}

export interface DeclarativeBatteryRule {
  offset: number;
  mask?: number;
  scale?: number;
  maxValue?: number;
}

export interface DeclarativeDockedRule {
  offset: number;
  mask: number;
  equals: number;
}

export interface DeclarativeMatchSpec {
  companyId?: string;
  serviceUuid?: string;
  localNamePrefix?: string;
  minLength?: number;
  maxLength?: number;
  byteMatches?: DeclarativeByteMatch[];
}

export interface DeclarativeDeviceSpec {
  schemaVersion: '1.0';
  id: string;
  brand: string;
  model: string;
  kind: DeviceKind;
  match: DeclarativeMatchSpec;
  sensors: DeclarativeSensorRule[];
  battery?: DeclarativeBatteryRule;
  docked?: DeclarativeDockedRule;
}

export function validateDeclarativeSpec(spec: unknown): spec is DeclarativeDeviceSpec {
  if (!spec || typeof spec !== 'object') return false;
  const s = spec as Record<string, unknown>;
  if (s.schemaVersion !== '1.0') return false;
  if (typeof s.id !== 'string' || s.id.trim().length === 0) return false;
  if (typeof s.brand !== 'string' || s.brand.trim().length === 0) return false;
  if (typeof s.model !== 'string' || s.model.trim().length === 0) return false;
  if (s.kind !== 'probe' && s.kind !== 'gauge' && s.kind !== 'controller') return false;
  if (!s.match || typeof s.match !== 'object') return false;
  if (!Array.isArray(s.sensors) || s.sensors.length === 0) return false;
  for (const sensor of s.sensors) {
    if (!sensor || typeof sensor !== 'object') return false;
    const r = sensor as Record<string, unknown>;
    if (typeof r.role !== 'string' || typeof r.format !== 'string') return false;
    if (typeof r.offset !== 'number' || typeof r.scale !== 'number') return false;
  }
  return true;
}
