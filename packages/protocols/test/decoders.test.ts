import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  chefIqDecoder,
  combustionDecoder,
  decodeChefIqBattery,
  decodeChefIqTemperatures,
  decodeCombustionBytes,
  decodeDeviceFrame,
  decodeFrame,
  decodeGoveeH5191Bytes,
  decodeMeaterBattery,
  decodeThermoProTp938Frame,
  deviceSlotKey,
  expandDeviceSlots,
  GOVEE_H5191_SERVICE_UUID,
  goveeH5055Decoder,
  goveeH5191Decoder,
  hexToBytes,
  inkbirdIbbqDecoder,
  MEATER_BATTERY_CHAR_UUID,
  MEATER_GEN2_SERVICE_UUID,
  MEATER_SERVICE_UUID,
  MEATER_TEMP_CHAR_UUID,
  meaterDecoder,
  packCombustionTemperatures,
  THERMOPRO_TP938_NOTIFY_CHAR_UUID,
  THERMOPRO_TP938_SERVICE_UUID,
  thermoProTp938Decoder,
} from '../src/index.js';

function u16leHex(val: number): string {
  const lo = val & 0xff;
  const hi = (val >> 8) & 0xff;
  return lo.toString(16).padStart(2, '0') + hi.toString(16).padStart(2, '0');
}

function i16leHex(val: number): string {
  return u16leHex(val < 0 ? (0x10000 + val) & 0xffff : val & 0xffff);
}

describe('Chef iQ CQ60 decoder', () => {
  it('decodes real CQ60 broadcast matching Braai-AI exact slots', () => {
    const payload = '0150ed00e200e200e300e400e400ed003916';
    const temps = decodeChefIqTemperatures(payload);
    expect(temps).toEqual({
      tipF: 72.7,
      ring1F: 72.9,
      ring2F: 73.0,
      ambientF: 74.7,
    });

    const reading = chefIqDecoder.decode({
      protocol: 'chefiq',
      address: 'f2:fd:dd:b5:a1:b1',
      transport: 'ble_mfg',
      companyId: '05cd',
      rawHex: payload,
      statusHex: '0350f2fdddb5a1b1520100',
    });

    expect(reading).not.toBeNull();
    expect(reading?.address).toBe('F2:FD:DD:B5:A1:B1');
    expect(reading?.batteryPct).toBe(0x52);
    expect(reading?.sensors.map((s) => [s.role, s.tempF])).toEqual([
      ['tip', 72.7],
      ['ring1', 72.9],
      ['ring2', 73.0],
      ['ambient', 74.7],
    ]);
  });

  it('skips unmeasured slots (>= 0x7FF0) and decodes status record 0x03', () => {
    const payload =
      '0150' +
      u16leHex(1200) +
      u16leHex(0x7fff) +
      u16leHex(650) +
      u16leHex(0x7ff0) +
      u16leHex(0x7fff) +
      u16leHex(0x7fff) +
      u16leHex(1200) +
      '0000';

    const reading = chefIqDecoder.decode({
      address: 'AA:BB:CC:DD:EE:01',
      transport: 'ble_mfg',
      companyId: '05cd',
      rawHex: payload,
    });
    expect(reading?.sensors.map((s) => [s.role, s.tempF])).toEqual([
      ['tip', 149.0],
      ['ambient', 248.0],
    ]);

    expect(decodeChefIqBattery('0350f2fdddb5a1b1640100')).toBe(100);
    expect(decodeChefIqBattery('0350f2fdddb5a1b1ff0100')).toBeNull();
  });
});

describe('MEATER Gen 1 & Gen 2 auto-detect decoder', () => {
  it('decodes MEATER Gen 1 1/16°C tip, ambient compensation, and battery', () => {
    const rawHex = 'c802040130000000';
    const reading = decodeDeviceFrame({
      protocol: 'meater',
      address: 'AA:BB:CC:DD:EE:10',
      transport: 'gatt_notify',
      serviceUuid: MEATER_SERVICE_UUID,
      sourceId: MEATER_TEMP_CHAR_UUID,
      rawHex,
      statusHex: '0900',
    });

    expect(reading?.protocol).toBe('meater');
    expect(reading?.batteryPct).toBe(90);
    expect(reading?.sensors).toHaveLength(2);
    expect(reading?.sensors[0]).toEqual({ role: 'tip', tempC: 45, tempF: 113 });
    expect(reading?.sensors[1]?.role).toBe('ambient');
    expect(reading?.sensors[1]?.tempC).toBeCloseTo(129, 0);
    expect(reading?.sensors[1]?.tempF).toBeCloseTo(264.2, 0);
  });

  it('auto-detects MEATER Gen 2 / Pro (service c9e2746c, signed 1/32°C incl. negative & high-heat ambient)', () => {
    const tempsC = [60, 56.5, 58, 59.5, -5, 350];
    const rawHex = tempsC.map((c) => i16leHex(Math.round(c * 32))).join('');

    const reading = decodeDeviceFrame({
      address: 'AA:BB:CC:DD:EE:20',
      transport: 'gatt_notify',
      serviceUuid: MEATER_GEN2_SERVICE_UUID,
      sourceId: MEATER_TEMP_CHAR_UUID,
      rawHex,
      statusHex: '0800',
    });

    expect(reading?.protocol).toBe('meater2');
    expect(reading?.model).toBe('MEATER 2 Plus');
    expect(reading?.batteryPct).toBe(80);
    expect(reading?.sensors.map((s) => s.role)).toEqual([
      'tip',
      'ring1',
      'ring2',
      'ring3',
      'ring4',
      'ambient',
    ]);
    expect(reading?.sensors[0]).toEqual({ role: 'tip', tempC: 60, tempF: 140 });
    expect(reading?.sensors[4]).toEqual({ role: 'ring4', tempC: -5, tempF: 23 });
    expect(reading?.sensors[5]).toEqual({ role: 'ambient', tempC: 350, tempF: 662 });
    expect(reading?.warnings?.[0]).toMatch(/c9e2746c/i);
  });

  it('decodes MEATER battery characteristic 2adb4877', () => {
    expect(decodeMeaterBattery('0a00')).toBe(100);
    expect(decodeMeaterBattery('0700')).toBe(70);
    expect(decodeMeaterBattery('5500')).toBe(85);
    expect(decodeMeaterBattery('ffff')).toBeNull();

    const battOnly = meaterDecoder.decode({
      address: 'AA:BB:CC:DD:EE:10',
      transport: 'gatt_read',
      serviceUuid: MEATER_GEN2_SERVICE_UUID,
      sourceId: MEATER_BATTERY_CHAR_UUID,
      rawHex: '0800',
    });
    expect(battOnly?.protocol).toBe('meater2');
    expect(battOnly?.batteryPct).toBe(80);
  });
});

describe('ThermoPro TP938 / TP920W decoder', () => {
  it('decodes raw 0x30 BCD tenths-C frame with checksum validation and normalized passthrough', () => {
    const body = [0x30, 0x05, 0x54, 0x00, 0x00, 0x12, 0x14];
    const sum = body.reduce((acc, b) => (acc + b) & 0xff, 0);
    const bytes = new Uint8Array([...body, sum]);
    const hex = bytesToHex(bytes);

    expect(decodeThermoProTp938Frame(bytes)).toEqual({ tempC: 121.4, batteryPct: 84 });
    expect(decodeThermoProTp938Frame(new Uint8Array([...body, (sum + 1) & 0xff]))).toBeNull();

    const reading = thermoProTp938Decoder.decode({
      address: 'AA:BB:CC:DD:EE:30',
      transport: 'gatt_notify',
      serviceUuid: THERMOPRO_TP938_SERVICE_UUID,
      sourceId: THERMOPRO_TP938_NOTIFY_CHAR_UUID,
      rawHex: hex,
    });
    expect(reading?.kind).toBe('gauge');
    expect(reading?.sensors).toEqual([{ role: 'grill', tempC: 121.4, tempF: 250.5 }]);

    const norm = decodeFrame({
      protocol: 'thermopro_tp938',
      address: '33:44:55:66:77:88',
      transport: 'normalized',
      battery: 85,
      normalized: { kind: 'gauge', sensors: [{ slot: 'grill', tempC: 121.4 }] },
    });
    expect(norm?.sensors).toEqual([{ role: 'grill', tempC: 121.4, tempF: 250.5 }]);
    expect(norm?.batteryPct).toBe(85);
  });
});

describe('Govee H5055 passive multi-probe decoder & per-channel stable slots', () => {
  it('decodes tenths-°C multiplexed probe pairs (0xEC88) and assigns stable per-channel slot keys', () => {
    // Pair 1 & 2: battery=92, selector=0x03, probe1=68.0°C (680), probe2=125.0°C (1250)
    const pair12 =
      '0000' +
      (92).toString(16).padStart(2, '0') +
      '0300' +
      i16leHex(680) +
      '0000000000' +
      i16leHex(1250) +
      '00000000';

    const r12 = decodeFrame({
      address: '44:55:66:77:88:99',
      transport: 'ble_mfg',
      companyId: 'ec88',
      rawHex: pair12,
    });

    expect(r12?.batteryPct).toBe(92);
    expect(r12?.sensors).toEqual([
      { role: 'probe1', tempC: 68, tempF: 154.4 },
      { role: 'probe2', tempC: 125, tempF: 257 },
    ]);

    // Pair 3 & 4: selector=0x0C, probe3=65.0°C (650), probe4=0x7FFF unplugged
    const pair34 =
      '0000' +
      (75).toString(16).padStart(2, '0') +
      '0c00' +
      i16leHex(650) +
      '0000000000' +
      'ff7f' +
      '00000000';

    const r34 = goveeH5055Decoder.decode({
      address: '44:55:66:77:88:99',
      transport: 'ble_mfg',
      companyId: 'ec88',
      rawHex: pair34,
    });
    expect(r34?.sensors).toEqual([{ role: 'probe3', tempC: 65, tempF: 149 }]);

    // Per-channel stable slots keep alternating pairs isolated
    const slots12 = expandDeviceSlots(r12!);
    const slots34 = expandDeviceSlots(r34!);
    expect(slots12.map((s) => [s.slotKey, s.channelLabel])).toEqual([
      ['44:55:66:77:88:99#probe1', 'Ch 1'],
      ['44:55:66:77:88:99#probe2', 'Ch 2'],
    ]);
    expect(slots34.map((s) => [s.slotKey, s.channelLabel])).toEqual([
      ['44:55:66:77:88:99#probe3', 'Ch 3'],
    ]);
  });
});

describe('Inkbird iBBQ (IBT-2X/4XS/6XS) decoder & per-channel stable slots', () => {
  it('decodes 0xFFF4 notify & 8-byte-header passive BLE frames with stable per-channel slot keys', () => {
    // 4 probes: probe1=58.0°C, probe2=unplugged (0xFFF6), probe3=93.5°C, probe4=unplugged
    const rawHex = i16leHex(580) + 'f6ff' + i16leHex(935) + 'f6ff';
    const reading = inkbirdIbbqDecoder.decode({
      address: '55:66:77:88:99:AA',
      transport: 'gatt_notify',
      sourceId: 'fff4',
      rawHex,
      battery: 78,
    });

    expect(reading?.model).toBe('IBT-4XS');
    expect(reading?.sensors).toEqual([
      { role: 'probe1', tempC: 58, tempF: 136.4 },
      { role: 'probe3', tempC: 93.5, tempF: 200.3 },
    ]);

    // Unplugging probe1 keeps probe3 on its exact stable slot key (ADDRESS#probe3)
    const afterUnplug = inkbirdIbbqDecoder.decode({
      address: '55:66:77:88:99:AA',
      transport: 'gatt_notify',
      sourceId: 'fff4',
      rawHex: 'f6fff6ff' + i16leHex(940) + 'f6ff',
    });
    expect(expandDeviceSlots(afterUnplug!).map((s) => s.slotKey)).toEqual([
      deviceSlotKey('55:66:77:88:99:AA', 'probe3'),
    ]);

    // Passive ble_mfg with 8-byte header (2-byte preamble + 6-byte MAC)
    const passiveHex = '00005566778899aa' + i16leHex(600) + 'f6ff';
    const passive = inkbirdIbbqDecoder.decode({
      address: '55:66:77:88:99:AA',
      transport: 'ble_mfg',
      localName: 'iBBQ',
      rawHex: passiveHex,
    });
    expect(passive?.sensors).toEqual([{ role: 'probe1', tempC: 60, tempF: 140 }]);
  });
});

describe('Combustion Inc. 0x09C7 packed 13-bit 8-sensor decoder (0.05°C/LSB)', () => {
  it('unpacks all 8 13-bit sensors in Braai-AI PR #375 role order and rejects non-probe packets', () => {
    const tempsC = [60.0, 53.5, 55.0, 57.0, 62.0, 65.0, 88.0, 121.0];
    const packed = packCombustionTemperatures(tempsC);
    const frameBytes = new Uint8Array(20);
    frameBytes[0] = 0x01; // Predictive Probe
    frameBytes[1] = 0x78;
    frameBytes[2] = 0x56;
    frameBytes[3] = 0x34;
    frameBytes[4] = 0x12;
    frameBytes.set(packed, 5);
    frameBytes[18] = 0x00;
    frameBytes[19] = 0x01; // low battery bit

    const reading = combustionDecoder.decode({
      address: 'AA:BB:CC:DD:EE:60',
      transport: 'ble_mfg',
      companyId: '09c7',
      rawHex: bytesToHex(frameBytes),
    });

    expect(reading?.brand).toBe('Combustion Inc.');
    expect(reading?.sensors.map((s) => s.role)).toEqual([
      'tip',
      'ring1',
      'ring2',
      'ring3',
      'ring4',
      'internal',
      'surface',
      'ambient',
    ]);
    expect(reading?.sensors.map((s) => s.tempC)).toEqual(tempsC);
    expect(reading?.batteryPct).toBe(10);
    expect(reading?.warnings).toContain('Probe reported low battery flag');

    // Also accepts raw 13-byte packed temperature block directly
    expect(decodeCombustionBytes(packed)?.map((s) => s.tempC)).toEqual(tempsC);

    // Non-probe product type (0x02) rejected
    const nonProbe = new Uint8Array(18);
    nonProbe[0] = 0x02;
    expect(decodeCombustionBytes(nonProbe)).toBeNull();
  });
});

describe('Govee H5191 (GoveeLife) passive single wireless probe decoder', () => {
  // Frames captured on hardware (2026-12-20) and checked against the vendor app.
  // The first payload byte and the company id are replaced: on a real unit they
  // hold bytes of the Bluetooth address.
  const ROOM = '5541000201c83c040898ffffffff0834ffffffff';
  const ICE_WATER = '5541000201c8390400c8ffffffff07d0ffffffff';
  const NO_READING = '5541000201c86500ffffffffffffffffffffffff';
  const frame = (rawHex: string) => ({
    address: '02:11:22:33:44:55',
    transport: 'ble_mfg' as const,
    protocol: 'govee_h5191',
    companyId: '3344',
    rawHex,
  });

  it('decodes the probe and the second sensor as big-endian hundredths of °C', () => {
    const room = decodeFrame(frame(ROOM));
    expect(room?.protocol).toBe('govee_h5191');
    expect(room?.brand).toBe('Govee');
    expect(room?.model).toBe('H5191');
    expect(room?.sensors).toEqual([
      { role: 'tip', tempC: 22, tempF: 71.6 },
      { role: 'ambient', tempC: 21, tempF: 69.8 },
    ]);

    expect(decodeFrame(frame(ICE_WATER))?.sensors).toEqual([
      { role: 'tip', tempC: 2, tempF: 35.6 },
      { role: 'ambient', tempC: 20, tempF: 68 },
    ]);
  });

  it('returns no reading when each temperature field is 0xFFFF', () => {
    expect(decodeFrame(frame(NO_READING))).toBeNull();
  });

  it('keeps the second sensor when only the probe has no reading', () => {
    const ambientOnly = '5541000201c83c04ffffffffffff0834ffffffff';
    expect(decodeFrame(frame(ambientOnly))?.sensors).toEqual([
      { role: 'ambient', tempC: 21, tempF: 69.8 },
    ]);
  });

  it('accepts a payload that still has the 2-byte company id in front', () => {
    expect(decodeGoveeH5191Bytes(hexToBytes('3344' + ROOM)!)?.sensors).toHaveLength(2);
  });

  it('rejects a payload of the wrong length', () => {
    expect(decodeGoveeH5191Bytes(hexToBytes(ROOM.slice(0, 28))!)).toBeNull();
    expect(decodeGoveeH5191Bytes(hexToBytes(ROOM + '00')!)).toBeNull();
  });

  it('matches on the service UUID when there is no protocol hint, and never on the company id', () => {
    const byUuid = decodeFrame({
      address: '02:11:22:33:44:55',
      transport: 'ble_mfg',
      serviceUuid: GOVEE_H5191_SERVICE_UUID,
      rawHex: ROOM,
    });
    expect(byUuid?.protocol).toBe('govee_h5191');

    const noHint = decodeFrame({
      address: '02:11:22:33:44:55',
      transport: 'ble_mfg',
      companyId: '3344',
      rawHex: ROOM,
    });
    expect(noHint?.protocol).not.toBe('govee_h5191');
  });

  it('does not take a frame that names another protocol', () => {
    expect(goveeH5191Decoder.matches({ ...frame(ROOM), protocol: 'govee_h5055' })).toBe(false);
  });
});

describe('Govee H5191 dispatch when its company id equals another brand id', () => {
  // The company id of an H5191 is bytes of its own address, so any value can occur.
  const ROOM = '5541000201c83c040898ffffffff0834ffffffff';
  const expected = [
    { role: 'tip', tempC: 22, tempF: 71.6 },
    { role: 'ambient', tempC: 21, tempF: 69.8 },
  ];

  for (const companyId of ['ec88', '88ec', '0301', '05cd', '09c7']) {
    it(`resolves to govee_h5191 by service UUID with company id ${companyId} and no protocol hint`, () => {
      const reading = decodeFrame({
        address: '02:11:22:33:44:55',
        transport: 'ble_mfg',
        companyId,
        serviceUuid: GOVEE_H5191_SERVICE_UUID,
        rawHex: ROOM,
      });
      expect(reading?.protocol).toBe('govee_h5191');
      expect(reading?.sensors).toEqual(expected);
    });
  }

  it('leaves the other brands alone when the service UUID is absent', () => {
    const chefIq = decodeFrame({
      address: 'F2:FD:DD:B5:A1:B1',
      transport: 'ble_mfg',
      companyId: '05cd',
      rawHex: '0150ed00e200e200e300e400e400ed003916',
    });
    expect(chefIq?.protocol).toBe('chefiq');
  });
});
