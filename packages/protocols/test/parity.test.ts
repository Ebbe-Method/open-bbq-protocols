import { describe, expect, it } from 'vitest';
import {
  brandLabelForProtocol,
  chefiqDecoder,
  COMBUSTION_COMPANY_ID,
  combustionDecoder,
  decodeChefIqBatteryHex,
  decodeChefIqRecord01,
  decodeChefIqSlotTemperatures,
  decodeCombustionBytes,
  decodeDeviceFrame,
  decodeGoveeH5055Bytes,
  decodeInkbirdIbbqBytes,
  decodeMeaterBatteryHex,
  decodeMeaterGen1,
  decodeMeaterGen2,
  decodeNormalizedSensors,
  decodeThermoProTp938Frame,
  findDecoder,
  goveeH5055Decoder,
  INKBIRD_IBBQ_SERVICE_UUID,
  inkbirdIbbqDecoder,
  isAmbientLikeRole,
  isValidTempF,
  MAX_AMBIENT_TEMP_F,
  MAX_INTERNAL_TEMP_F,
  MEATER_BATTERY_CHAR_UUID,
  MEATER_GEN2_SERVICE_UUID,
  MEATER_SERVICE_UUID,
  MEATER_TEMP_CHAR_UUID,
  meaterDecoder,
  MIN_TEMP_F,
  PROTOCOL_BRAND_LABELS,
  PROTOCOL_DECODERS,
  THERMOPRO_TP938_NOTIFY_UUID,
  THERMOPRO_TP938_SERVICE_UUID,
  thermoproTp938Decoder,
  VALID_SENSOR_ROLES,
  type ChefIqSlotTemperatures,
  type CommandSpec,
  type DecodedDeviceReading,
  type DecodedSensor,
  type DeviceKind,
  type NormalizedDevicePayload,
  type NormalizedSensorInput,
  type RawFrame,
  type SensorRole,
  type TransportKind,
} from '../src/index.js';

describe('Braai-AI parity exports & consumer contract', () => {
  it('exports all brand labels, protocol decoders, constants, and sensor role sets', () => {
    expect(PROTOCOL_DECODERS).toHaveLength(7);
    expect(chefiqDecoder.id).toBe('chefiq');
    expect(meaterDecoder.id).toBe('meater');
    expect(thermoproTp938Decoder.id).toBe('thermopro_tp938');
    expect(goveeH5055Decoder.id).toBe('govee_h5055');
    expect(inkbirdIbbqDecoder.id).toBe('inkbird_ibbq');
    expect(combustionDecoder.id).toBe('combustion');

    expect(MEATER_SERVICE_UUID).toBe('a75cc7fc-c956-488f-ac2a-2dbc08b63a04');
    expect(MEATER_GEN2_SERVICE_UUID).toBe('c9e2746c-59f1-4e54-a0dd-e1e54555cf8b');
    expect(MEATER_TEMP_CHAR_UUID).toBe('7edda774-045e-4bbf-909b-45d1991a2876');
    expect(MEATER_BATTERY_CHAR_UUID).toBe('2adb4877-68d8-4884-bd3c-d83853bf27b8');
    expect(THERMOPRO_TP938_SERVICE_UUID).toBe('1086fff0-3343-4817-8bb2-b32206336ce8');
    expect(THERMOPRO_TP938_NOTIFY_UUID).toBe('1086fff2-3343-4817-8bb2-b32206336ce8');
    expect(INKBIRD_IBBQ_SERVICE_UUID).toBe('0000fff0-0000-1000-8000-00805f9b34fb');
    expect(COMBUSTION_COMPANY_ID).toBe('09c7');

    expect(VALID_SENSOR_ROLES.size).toBe(15);
    expect(VALID_SENSOR_ROLES.has('tip')).toBe(true);
    expect(VALID_SENSOR_ROLES.has('grill')).toBe(true);
    expect(VALID_SENSOR_ROLES.has('probe6')).toBe(true);

    expect(PROTOCOL_BRAND_LABELS.chefiq).toBe('Chef iQ');
    expect(brandLabelForProtocol('meater2')).toBe('MEATER');
    expect(brandLabelForProtocol('unknown', 'Custom Brand')).toBe('Custom Brand');
    expect(brandLabelForProtocol(null)).toBeNull();

    expect(MIN_TEMP_F).toBe(-50);
    expect(MAX_INTERNAL_TEMP_F).toBe(600);
    expect(MAX_AMBIENT_TEMP_F).toBe(1050);
    expect(isAmbientLikeRole('ambient')).toBe(true);
    expect(isAmbientLikeRole('tip')).toBe(false);
    expect(isValidTempF(700, false)).toBe(false);
    expect(isValidTempF(700, true)).toBe(true);
  });

  it('matches Braai-AI helper signatures for Chef iQ, ThermoPro, Inkbird, Govee, MEATER, and Combustion', () => {
    const slots: ChefIqSlotTemperatures | null = decodeChefIqSlotTemperatures(
      '0150d500da00db00db00da00d900d5004a68',
    );
    expect(slots?.tipF).toBe(71.4);
    expect(decodeChefIqRecord01('0150d500da00db00db00da00d900d5004a68')?.map((s) => s.role)).toEqual([
      'tip',
      'ring1',
      'ring2',
      'ambient',
    ]);
    expect(decodeChefIqBatteryHex('0350112233445566580100')).toBe(88);

    // ThermoPro accepts hex string as well as Uint8Array
    const payload = [0x30, 0x05, 0x55, 0x00, 0x00, 0x12, 0x14];
    const checksum = payload.reduce((acc, b) => (acc + b) & 0xff, 0);
    const hex = [...payload, checksum].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(decodeThermoProTp938Frame(hex)).toEqual({ tempC: 121.4, batteryPct: 85 });

    // Inkbird returns DecodedSensor[] | null directly
    const passiveBytes = new Uint8Array(12);
    passiveBytes[8] = 0x58;
    passiveBytes[9] = 0x02;
    passiveBytes[10] = 0xf6;
    passiveBytes[11] = 0xff;
    expect(decodeInkbirdIbbqBytes(passiveBytes, 'ble_mfg')).toEqual([
      { role: 'probe1', tempC: 60, tempF: 140 },
    ]);

    // Govee and MEATER helpers
    expect(decodeMeaterBatteryHex('0900')).toBe(90);
    expect(decodeMeaterGen1(new Uint8Array([0xc8, 0x02, 0x04, 0x01, 0x30, 0x00]))).toHaveLength(2);
    expect(decodeMeaterGen2(new Uint8Array(12))).toHaveLength(6);
    expect(decodeGoveeH5055Bytes(new Uint8Array(4))).toBeNull();
    expect(decodeCombustionBytes(new Uint8Array(4))).toBeNull();
  });

  it('supports optional RawFrame.transport, ble_adv transport, generic normalized fallback, and v2 CommandSpec parity', () => {
    const transport: TransportKind = 'ble_adv';
    const kind: DeviceKind = 'controller';
    const role: SensorRole = 'grill';
    const sensorInput: NormalizedSensorInput = { slot: role, tempF: 225 };
    const normalized: NormalizedDevicePayload = {
      brand: 'Future Grill',
      model: 'Pellet Pro',
      kind,
      sensors: [sensorInput],
      docked: false,
    };

    expect(decodeNormalizedSensors(normalized)).toEqual([
      { role: 'grill', tempC: 107.22, tempF: 225 },
    ]);

    // Frame without transport resolves and decodes cleanly
    const found = findDecoder({ address: 'AA:BB:CC:DD:EE:01', localName: 'MEATER 2 Plus' });
    expect(found?.id).toBe('meater');

    // Generic normalized fallback when protocol has no registered decoder
    const frame: RawFrame = {
      protocol: 'future_controller',
      address: 'aa:bb:cc:dd:ee:99',
      transport,
      battery: 95,
      normalized,
    };
    const decoded = decodeDeviceFrame(frame);
    expect(decoded).toEqual({
      protocol: 'future_controller',
      brand: 'Future Grill',
      model: 'Pellet Pro',
      kind: 'controller',
      address: 'AA:BB:CC:DD:EE:99',
      sensors: [{ role: 'grill', tempC: 107.22, tempF: 225 }],
      batteryPct: 95,
      docked: false,
    });

    // Reserved v2 CommandSpec compatibility fields
    const cmd: CommandSpec = {
      name: 'set_pit_target',
      description: 'Set smoker pit temperature target',
      safety: {
        requiresPhysicalConfirmation: true,
        minSetpointF: 150,
        maxSetpointF: 500,
        cooldownSeconds: 30,
      },
    };
    const reading: DecodedDeviceReading = {
      protocol: 'pit_controller_v2',
      brand: 'Future Controller',
      kind: 'controller',
      address: 'AA:BB:CC:DD:EE:99',
      sensors: [{ role: 'grill', tempC: 107.2, tempF: 225 } satisfies DecodedSensor],
      capabilities: { writable: false, commands: ['set_pit_target'], commandSpecs: [cmd] },
    };
    expect(reading.capabilities?.commandSpecs?.[0]?.safety.maxSetpointF).toBe(500);
  });
});
