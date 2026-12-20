/**
 * Core runtime-agnostic types for @open-bbq/protocols.
 * Zero Node-only imports: runs in Deno Edge Functions, Node, and browsers.
 */

export type SensorRole =
  | 'tip'
  | 'internal'
  | 'ring1'
  | 'ring2'
  | 'ring3'
  | 'ring4'
  | 'surface'
  | 'ambient'
  | 'grill'
  | 'probe1'
  | 'probe2'
  | 'probe3'
  | 'probe4'
  | 'probe5'
  | 'probe6';

export const VALID_SENSOR_ROLES: ReadonlySet<SensorRole> = new Set<SensorRole>([
  'tip',
  'internal',
  'ring1',
  'ring2',
  'ring3',
  'ring4',
  'surface',
  'ambient',
  'grill',
  'probe1',
  'probe2',
  'probe3',
  'probe4',
  'probe5',
  'probe6',
]);

export type DeviceKind = 'probe' | 'gauge' | 'controller';

export type TransportKind =
  | 'ble_mfg'
  | 'ble_service_data'
  | 'ble_adv'
  | 'gatt_notify'
  | 'gatt_read'
  | 'normalized';

export interface DecodedSensor {
  role: SensorRole;
  tempC: number;
  tempF: number;
}

/**
 * Reserved v2 safety guardrails for bidirectional smart grill controllers
 * (e.g. pellet grills, kamado fan controllers). v1 devices are strictly read-only.
 */
export interface CommandSafetyGuardrail {
  /** Absolute maximum target temperature in Celsius permitted for this command. */
  maxTargetC?: number;
  /** Absolute minimum target temperature in Celsius permitted for this command. */
  minTargetC?: number;
  /** Whether a physical/local confirmation on the grill or box is required. */
  requiresLocalConfirm?: boolean;
  /** Alias for physical confirmation requirement. */
  requiresPhysicalConfirmation?: boolean;
  /** Minimum setpoint in Fahrenheit permitted for this command. */
  minSetpointF?: number;
  /** Maximum setpoint in Fahrenheit permitted for this command. */
  maxSetpointF?: number;
  /** Cooldown interval in seconds between consecutive write invocations. */
  cooldownSeconds?: number;
  /** Whether an active cook session must be present before accepting commands. */
  requiresActiveSession?: boolean;
  /** Minimum interval in seconds between consecutive write invocations. */
  rateLimitSeconds?: number;
}

export interface CommandParameterSpec {
  type: 'number' | 'boolean' | 'string';
  min?: number;
  max?: number;
  unit?: string;
  enum?: readonly string[];
  required?: boolean;
}

/**
 * Reserved v2 declarative command specification for smart grill controllers.
 */
export interface CommandSpec {
  name: string;
  description: string;
  parameters?: Record<string, CommandParameterSpec>;
  paramsSchema?: Record<string, CommandParameterSpec>;
  safety: CommandSafetyGuardrail;
}

export interface DeviceCapabilities {
  writable?: boolean;
  commands?: string[];
  commandSpecs?: CommandSpec[];
}

export interface NormalizedSensorInput {
  slot: SensorRole;
  tempC?: number;
  tempF?: number;
}

export interface NormalizedDevicePayload {
  kind?: DeviceKind;
  brand?: string;
  sensors: NormalizedSensorInput[];
  batteryPct?: number;
  docked?: boolean;
  model?: string;
}

export interface RawFrame {
  /** Explicit protocol hint (e.g. 'chefiq', 'meater', 'meater2', 'thermopro_tp938', 'govee_h5055', 'govee_h5191', 'inkbird_ibbq', 'combustion'). */
  protocol?: string;
  /** Device Bluetooth MAC address or anonymized ID (e.g. AA:BB:CC:DD:EE:FF). */
  address: string;
  /** BLE transport mechanism that produced this frame. */
  transport?: TransportKind;
  /** 16-bit Bluetooth SIG Company Identifier as lowercase 4-char hex (e.g. '05cd', '09c7'). */
  companyId?: string;
  /** GATT Service UUID (normalized lowercase). */
  serviceUuid?: string;
  /** GATT Characteristic UUID or source identifier (normalized lowercase). */
  sourceId?: string;
  /** Advertised BLE local name (e.g. 'TP938', 'MEATER', 'iBBQ', 'Govee_H5055'). */
  localName?: string;
  /** Raw payload bytes as lowercase/uppercase hex string. */
  rawHex?: string;
  /** Optional companion status record hex (e.g. Chef iQ record 0x03 or MEATER battery char). */
  statusHex?: string;
  /** Optional pre-parsed battery percentage (0-100). */
  battery?: number | null;
  /** Firmware revision string read from DIS (0x2A26) if available. */
  firmwareRev?: string;
  /** Optional model name hint read from DIS (0x2A24) or advertisement. */
  model?: string;
  /** Received signal strength in dBm. */
  rssi?: number;
  /** Optional pre-normalized payload for devices decoded on-device or via gateway. */
  normalized?: NormalizedDevicePayload;
}

export interface DecodedDeviceReading {
  protocol: string;
  brand: string;
  model?: string;
  kind: DeviceKind;
  address: string;
  sensors: DecodedSensor[];
  batteryPct?: number;
  docked?: boolean;
  capabilities?: DeviceCapabilities;
  warnings?: string[];
}

export interface ProtocolDecoder {
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly brand: string;
  readonly models: readonly string[];
  readonly companyIds?: readonly string[];
  readonly serviceUuids?: readonly string[];
  readonly localNamePrefixes?: readonly string[];
  readonly namePrefixes?: readonly string[];
  matches(frame: RawFrame): boolean;
  decode(frame: RawFrame): DecodedDeviceReading | null;
}

/**
 * Additive v2 wire contract posted by the ESP32 Grill Box (`firmware/grill-box`)
 * to `grill-box-ingest`. Backward-compatible with v1 `{ name?, gauge?, chefiq? }`.
 */
export interface GrillBoxIngestV2Device {
  protocol: string;
  address: string;
  transport: TransportKind;
  companyId?: string;
  serviceUuid?: string;
  sourceId?: string;
  localName?: string;
  rawHex?: string;
  statusHex?: string;
  battery?: number;
  firmwareRev?: string;
  model?: string;
  rssi?: number;
  normalized?: NormalizedDevicePayload;
}

export interface GrillBoxIngestV2Payload {
  schemaVersion?: 2;
  name?: string;
  firmwareVersion?: string;
  chipFamily?: 'ESP32' | 'ESP32-S3' | 'ESP32-C3' | string;
  /** Legacy v1 TempGauge field (still accepted). */
  gauge?: { temperatureF: number; battery?: number | null } | null;
  /** Legacy v1 Chef iQ array (still accepted). */
  chefiq?: Array<{
    address: string;
    payload: string;
    battery?: number | null;
    status?: string | null;
  }>;
  /** Additive v2 multi-brand device list. */
  devices?: GrillBoxIngestV2Device[];
}
