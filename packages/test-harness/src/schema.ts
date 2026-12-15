import type { DeviceKind, RawFrame, SensorRole } from '@open-bbq/protocols';

export const FIXTURE_SCHEMA_VERSION = '1.0' as const;

export type ProtocolClass = 'A' | 'B' | 'C';
export type FixtureProvenance = 'hardware-captured' | 'reference-spec' | 'synthetic';
export type VerificationStatus = 'captured' | 'ci-verified' | 'hardware-verified';

export type BenchStage =
  | 'baseline'
  | 'ice-bath'
  | 'kettle-ramp'
  | 'gradient'
  | 'oven'
  | 'unlit-grill-rf'
  | 'sentinel';

export interface BundleMetadata {
  schemaVersion: typeof FIXTURE_SCHEMA_VERSION;
  brand: string;
  model: string;
  protocol?: string;
  kind: DeviceKind;
  protocolClass: ProtocolClass;
  sensorCount: number;
  singleSlotGatt: boolean;
  provenance: FixtureProvenance;
  verificationStatus: VerificationStatus;
  fccId?: string;
  hwRev?: string;
  fwRev?: string;
  capturedAt?: string;
  notes?: string;
}

export interface GattCharacteristicSpec {
  uuid: string;
  properties: string[];
  description?: string;
  sampleValueHex?: string;
}

export interface GattServiceSpec {
  uuid: string;
  description?: string;
  characteristics: GattCharacteristicSpec[];
}

export interface GattTreeDocument {
  schemaVersion: typeof FIXTURE_SCHEMA_VERSION;
  services: GattServiceSpec[];
}

export interface SampleExpected {
  /** Expected sensor temperatures (in °F by default, or °C when `unit === 'C'`). */
  sensors?: Partial<Record<SensorRole, number>>;
  unit?: 'F' | 'C';
  batteryPct?: number | null;
  docked?: boolean;
  /** Sensor roles that MUST be omitted/treated as unmeasured on this frame. */
  unmeasuredRoles?: SensorRole[];
}

export interface CaptureSample {
  timestamp: string;
  stage: BenchStage;
  description?: string;
  frame: RawFrame;
  expected: SampleExpected;
}

export interface GoldenBundle {
  slug: string;
  dirPath: string;
  metadata: BundleMetadata;
  gattTree: GattTreeDocument | null;
  samples: CaptureSample[];
  notesMarkdown: string;
  rawFiles: Record<string, string>;
}

const VALID_STAGES = new Set<string>([
  'baseline',
  'ice-bath',
  'kettle-ramp',
  'gradient',
  'oven',
  'unlit-grill-rf',
  'sentinel',
]);

const VALID_TRANSPORTS = new Set<string>([
  'ble_mfg',
  'ble_service_data',
  'gatt_notify',
  'gatt_read',
  'normalized',
]);

export function validateMetadata(data: unknown): string[] {
  const errors: string[] = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return ['metadata.json must be a JSON object'];
  }
  const m = data as Record<string, unknown>;
  if (m.schemaVersion !== FIXTURE_SCHEMA_VERSION) {
    errors.push(`metadata.schemaVersion must be "${FIXTURE_SCHEMA_VERSION}"`);
  }
  if (typeof m.brand !== 'string' || m.brand.trim().length === 0) {
    errors.push('metadata.brand must be a non-empty string');
  }
  if (typeof m.model !== 'string' || m.model.trim().length === 0) {
    errors.push('metadata.model must be a non-empty string');
  }
  if (m.kind !== 'probe' && m.kind !== 'gauge' && m.kind !== 'controller') {
    errors.push('metadata.kind must be "probe", "gauge", or "controller"');
  }
  if (m.protocolClass !== 'A' && m.protocolClass !== 'B' && m.protocolClass !== 'C') {
    errors.push('metadata.protocolClass must be "A", "B", or "C"');
  }
  if (typeof m.sensorCount !== 'number' || !Number.isInteger(m.sensorCount) || m.sensorCount < 1) {
    errors.push('metadata.sensorCount must be a positive integer');
  }
  if (typeof m.singleSlotGatt !== 'boolean') {
    errors.push('metadata.singleSlotGatt must be a boolean');
  }
  if (
    m.provenance !== 'hardware-captured' &&
    m.provenance !== 'reference-spec' &&
    m.provenance !== 'synthetic'
  ) {
    errors.push('metadata.provenance must be "hardware-captured", "reference-spec", or "synthetic"');
  }
  if (
    m.verificationStatus !== 'captured' &&
    m.verificationStatus !== 'ci-verified' &&
    m.verificationStatus !== 'hardware-verified'
  ) {
    errors.push(
      'metadata.verificationStatus must be "captured", "ci-verified", or "hardware-verified"',
    );
  }
  if (m.verificationStatus === 'hardware-verified' && m.provenance !== 'hardware-captured') {
    errors.push(
      'metadata.verificationStatus cannot be "hardware-verified" unless provenance is "hardware-captured"',
    );
  }
  return errors;
}

export function validateGattTree(data: unknown): string[] {
  const errors: string[] = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return ['gatt-tree.json must be a JSON object'];
  }
  const g = data as Record<string, unknown>;
  if (g.schemaVersion !== FIXTURE_SCHEMA_VERSION) {
    errors.push(`gatt-tree.schemaVersion must be "${FIXTURE_SCHEMA_VERSION}"`);
  }
  if (!Array.isArray(g.services)) {
    errors.push('gatt-tree.services must be an array');
    return errors;
  }
  for (let i = 0; i < g.services.length; i++) {
    const svc = g.services[i] as Record<string, unknown>;
    if (!svc || typeof svc.uuid !== 'string' || !Array.isArray(svc.characteristics)) {
      errors.push(`gatt-tree.services[${i}] must have string uuid and characteristics array`);
    }
  }
  return errors;
}

export function validateSample(data: unknown, lineIndex: number): string[] {
  const prefix = `samples.jsonl:${lineIndex + 1}`;
  const errors: string[] = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return [`${prefix} must be a JSON object`];
  }
  const s = data as Record<string, unknown>;
  if (typeof s.timestamp !== 'string' || Number.isNaN(Date.parse(s.timestamp))) {
    errors.push(`${prefix} timestamp must be a valid ISO-8601 string`);
  }
  if (typeof s.stage !== 'string' || !VALID_STAGES.has(s.stage)) {
    errors.push(`${prefix} stage "${String(s.stage)}" is not a valid bench stage`);
  }
  if (!s.frame || typeof s.frame !== 'object' || Array.isArray(s.frame)) {
    errors.push(`${prefix} frame must be an object`);
  } else {
    const f = s.frame as Record<string, unknown>;
    if (typeof f.address !== 'string' || f.address.trim().length === 0) {
      errors.push(`${prefix} frame.address must be a non-empty string`);
    }
    if (typeof f.transport !== 'string' || !VALID_TRANSPORTS.has(f.transport)) {
      errors.push(`${prefix} frame.transport is invalid`);
    }
    if (!f.rawHex && !f.normalized) {
      errors.push(`${prefix} frame must include rawHex or normalized`);
    }
  }
  if (!s.expected || typeof s.expected !== 'object' || Array.isArray(s.expected)) {
    errors.push(`${prefix} expected must be an object`);
  }
  return errors;
}
