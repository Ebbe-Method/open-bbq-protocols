import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  chefIqDecoder,
  combustionDecoder,
  decodeChefIqBattery,
  decodeChefIqTemperatures,
  decodeFrame,
  decodeMeaterBattery,
  decodeThermoProTp938Frame,
  goveeH5055Decoder,
  inkbirdIbbqDecoder,
  meaterDecoder,
  MEATER_BATTERY_CHAR_UUID,
  MEATER_SERVICE_UUID,
  MEATER_TEMP_CHAR_UUID,
  packCombustionTemperatures,
  thermoProTp938Decoder,
  THERMOPRO_TP938_NOTIFY_CHAR_UUID,
  THERMOPRO_TP938_SERVICE_UUID,
} from '../src/index.js';

function u16leHex(val: number): string {
  const lo = val & 0xff;
  const hi = (val >> 8) & 0xff;
  return lo.toString(16).padStart(2, '0') + hi.toString(16).padStart(2, '0');
}

function i16leHex(val: number): string {
  return u16leHex(val < 0 ? val + 0x10000 : val);
}

describe('Chef iQ CQ60 decoder', () => {
  it('decodes real CQ60 broadcast matching Braai-AI exact slots', () => {
    // Captured live from CQ60 probe F2:FD:DD:B5:A1:B1
    const payload = '0150ed00e200e200e300e400e400ed003916';
    const temps = decodeChefIqTemperatures(payload);
    expect(temps).toEqual({
      tipF: 72.7, // 0x00e2 = 226 -> 22.6°C -> 72.68°F -> 72.7°F
      ring1F: 72.9, // 0x00e3 = 227 -> 22.7°C -> 72.86°F -> 72.9°F
      ring2F: 73.0, // 0x00e4 = 228 -> 22.8°C -> 73.04°F -> 73.0°F
      ambientF: 74.7, // 0x00ed = 237 -> 23.7°C -> 74.66°F -> 74.7°F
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
    expect(reading?.batteryPct).toBe(0x52); // 82%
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
      u16leHex(1200) + // slot 0 mirror
      u16leHex(0x7fff) + // slot 1
      u16leHex(650) + // slot 2 tip = 65.0°C = 149.0°F
      u16leHex(0x7ff0) + // slot 3 ring1 unmeasured
      u16leHex(0x7fff) + // slot 4 ring2 unmeasured
      u16leHex(0x7fff) + // slot 5
      u16leHex(1200) + // slot 6 ambient = 120.0°C = 248.0°F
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

    const statusOnly = chefIqDecoder.decode({
      address: 'AA:BB:CC:DD:EE:01',
      transport: 'ble_mfg',
      companyId: '05cd',
      rawHex: '0350f2fdddb5a1b15a0100',
    });
    expect(statusOnly?.batteryPct).toBe(90);
    expect(statusOnly?.sensors).toEqual([]);
  });
});

describe('MEATER Gen 1 & Gen 2 auto-detect decoder', () => {
  it('decodes MEATER Gen 1 1/16°C tip, ambient compensation, and battery', () => {
    // tipRaw = 960 -> (960 + 8)/16 = 60.5°C (140.9°F)
    // ra = 200, oa = 48 -> delta = ((200 - 48) * 16 * 589) / 1487 = 963.30...
    // ambientC = (960 + 963.30 + 8) / 16 = 120.71°C (249.3°F)
    const rawHex = u16leHex(960) + u16leHex(200) + u16leHex(48) + u16leHex(0);
    const reading = meaterDecoder.decode({
      address: 'AA:BB:CC:DD:EE:10',
      transport: 'gatt_notify',
      serviceUuid: MEATER_SERVICE_UUID,
      sourceId: MEATER_TEMP_CHAR_UUID,
      rawHex,
      statusHex: '0900', // 90%
    });

    expect(reading?.protocol).toBe('meater');
    expect(reading?.batteryPct).toBe(90);
    expect(reading?.sensors).toHaveLength(2);
    expect(reading?.sensors[0]).toEqual({ role: 'tip', tempC: 60.5, tempF: 140.9 });
    expect(reading?.sensors[1]?.role).toBe('ambient');
    expect(reading?.sensors[1]?.tempC).toBeCloseTo(120.71, 1);
    expect(reading?.sensors[1]?.tempF).toBeCloseTo(249.3, 0);
  });

  it('auto-detects MEATER Gen 2 / Pro 6-sensor payload and marks provisional status', () => {
    // 6 sensors in 1/16°C: tip 55°C (872), ring1 58°C (920), ring2 62°C (984),
    // ring3 68°C (1080), ring4 75°C (1192), ambient 135°C (2152)
    const rawHex =
      u16leHex(872) +
      u16leHex(920) +
      u16leHex(984) +
      u16leHex(1080) +
      u16leHex(1192) +
      u16leHex(2152);

    const reading = meaterDecoder.decode({
      address: 'AA:BB:CC:DD:EE:20',
      transport: 'gatt_notify',
      serviceUuid: MEATER_SERVICE_UUID,
      sourceId: MEATER_TEMP_CHAR_UUID,
      rawHex,
      battery: 85,
    });

    expect(reading?.protocol).toBe('meater2');
    expect(reading?.model).toBe('MEATER 2 Plus');
    expect(reading?.sensors).toHaveLength(6);
    expect(reading?.sensors.map((s) => s.role)).toEqual([
      'tip',
      'ring1',
      'ring2',
      'ring3',
      'ring4',
      'ambient',
    ]);
    expect(reading?.sensors[0]?.tempC).toBe(55);
    expect(reading?.sensors[5]?.tempC).toBe(135);
    expect(reading?.warnings?.[0]).toMatch(/provisional/i);
  });

  it('decodes MEATER battery characteristic 2adb4877', () => {
    expect(decodeMeaterBattery('0a00')).toBe(100);
    expect(decodeMeaterBattery('0700')).toBe(70);
    expect(decodeMeaterBattery('5500')).toBe(85);
    expect(decodeMeaterBattery('ffff')).toBeNull();

    const battOnly = meaterDecoder.decode({
      address: 'AA:BB:CC:DD:EE:10',
      transport: 'gatt_read',
      serviceUuid: MEATER_SERVICE_UUID,
      sourceId: MEATER_BATTERY_CHAR_UUID,
      rawHex: '0800',
    });
    expect(battOnly?.batteryPct).toBe(80);
  });
});

describe('ThermoPro TP938 / TP920W decoder', () => {
  it('decodes raw 0x30 BCD tenths-C frame with checksum validation', () => {
    // 121.4°C = BCD 1,2,1,4 -> 0x12, 0x14; battery = 84 (0x54)
    const body = [0x30, 0x05, 0x54, 0x00, 0x00, 0x12, 0x14];
    const sum = body.reduce((acc, b) => (acc + b) & 0xff, 0);
    const bytes = new Uint8Array([...body, sum]);
    const hex = bytesToHex(bytes);

    expect(decodeThermoProTp938Frame(bytes)).toEqual({ tempC: 121.4, batteryPct: 84 });

    const reading = thermoProTp938Decoder.decode({
      address: 'AA:BB:CC:DD:EE:30',
      transport: 'gatt_notify',
      serviceUuid: THERMOPRO_TP938_SERVICE_UUID,
      sourceId: THERMOPRO_TP938_NOTIFY_CHAR_UUID,
      rawHex: hex,
    });

    expect(reading?.kind).toBe('gauge');
    expect(reading?.batteryPct).toBe(84);
    expect(reading?.sensors).toEqual([{ role: 'grill', tempC: 121.4, tempF: 250.5 }]);

    // Bad checksum must return null
    const bad = new Uint8Array([...body, (sum + 1) & 0xff]);
    expect(decodeThermoProTp938Frame(bad)).toBeNull();
  });

  it('supports normalized passthrough frames', () => {
    const reading = decodeFrame({
      protocol: 'thermopro_tp938',
      address: '33:44:55:66:77:88',
      transport: 'normalized',
      battery: 85,
      normalized: {
        kind: 'gauge',
        sensors: [{ slot: 'grill', tempC: 121.4 }],
      },
    });
    expect(reading?.sensors).toEqual([{ role: 'grill', tempC: 121.4, tempF: 250.5 }]);
    expect(reading?.batteryPct).toBe(85);
  });
});

describe('Govee H5055 passive multi-probe decoder', () => {
  it('decodes multiplexed probe pairs and skips unplugged channels', () => {
    // 18-byte payload: [0x00, 0x00, batt=92, sensor_ids=0x00|0x03 (probe1+2 active), 0x00,
    // temp1=68°C, low1=0, high1=0, ctrl=0, temp2=125°C, low2=0, high2=0]
    const payload =
      '0000' +
      (92).toString(16).padStart(2, '0') +
      '03' +
      '00' +
      i16leHex(68) +
      i16leHex(0) +
      i16leHex(0) +
      '00' +
      i16leHex(125) +
      i16leHex(0) +
      i16leHex(0);

    const reading = goveeH5055Decoder.decode({
      address: 'AA:BB:CC:DD:EE:40',
      transport: 'ble_mfg',
      companyId: '0301',
      rawHex: payload,
    });

    expect(reading?.batteryPct).toBe(92);
    expect(reading?.sensors).toEqual([
      { role: 'probe1', tempC: 68, tempF: 154.4 },
      { role: 'probe2', tempC: 125, tempF: 257 },
    ]);

    // Group 0x40 (probes 3 & 4) with only probe 3 plugged in
    const payloadGroup2 =
      '0301' + // optional 2-byte prefix
      '0000' +
      (80).toString(16).padStart(2, '0') +
      '44' + // 0x40 | 0x04
      '00' +
      i16leHex(95) +
      i16leHex(0) +
      i16leHex(0) +
      '00' +
      i16leHex(-1) +
      i16leHex(0) +
      i16leHex(0);

    const reading2 = goveeH5055Decoder.decode({
      address: 'AA:BB:CC:DD:EE:40',
      transport: 'ble_mfg',
      companyId: '0301',
      rawHex: payloadGroup2,
    });
    expect(reading2?.sensors).toEqual([{ role: 'probe3', tempC: 95, tempF: 203 }]);
  });
});

describe('Inkbird iBBQ (IBT-2X/4XS/6XS) decoder', () => {
  it('decodes 0xFFF4 notify frames and filters 0xFFF6 unplugged sentinels', () => {
    // 4 probes: probe1=22.5°C (225), probe2=unplugged (0xFFF6 = -10), probe3=93.2°C (932), probe4=unplugged
    const rawHex = i16leHex(225) + 'f6ff' + i16leHex(932) + 'f6ff';
    const reading = inkbirdIbbqDecoder.decode({
      address: 'AA:BB:CC:DD:EE:50',
      transport: 'gatt_notify',
      sourceId: 'fff4',
      rawHex,
      battery: 78,
    });

    expect(reading?.model).toBe('IBT-4XS');
    expect(reading?.batteryPct).toBe(78);
    expect(reading?.sensors).toEqual([
      { role: 'probe1', tempC: 22.5, tempF: 72.5 },
      { role: 'probe3', tempC: 93.2, tempF: 199.8 },
    ]);
  });

  it('decodes passive BLE manufacturer advertisements', () => {
    const macHex = 'aabbccddee51';
    const rawHex = macHex + i16leHex(600) + i16leHex(1155) + 'f6ff' + 'ffff';
    const reading = inkbirdIbbqDecoder.decode({
      address: 'AA:BB:CC:DD:EE:51',
      transport: 'ble_mfg',
      localName: 'iBBQ',
      rawHex,
    });
    expect(reading?.sensors).toEqual([
      { role: 'probe1', tempC: 60, tempF: 140 },
      { role: 'probe2', tempC: 115.5, tempF: 239.9 },
    ]);
  });
});

describe('Combustion Inc. 0x09C7 packed 13-bit 8-sensor decoder', () => {
  it('unpacks all 8 13-bit sensors and detects low battery flag', () => {
    const tempsC = [54.0, 56.5, 60.0, 65.5, 72.0, 81.0, 95.5, 145.0];
    const packed = packCombustionTemperatures(tempsC);
    const frameBytes = new Uint8Array(20);
    frameBytes[0] = 0x01; // Predictive Probe
    frameBytes[1] = 0x78;
    frameBytes[2] = 0x56;
    frameBytes[3] = 0x34;
    frameBytes[4] = 0x12; // serial
    frameBytes.set(packed, 5);
    frameBytes[18] = 0x00; // normal mode
    frameBytes[19] = 0x01; // low battery bit set

    const reading = combustionDecoder.decode({
      address: 'AA:BB:CC:DD:EE:60',
      transport: 'ble_mfg',
      companyId: '09c7',
      rawHex: bytesToHex(frameBytes),
    });

    expect(reading?.brand).toBe('Combustion Inc.');
    expect(reading?.sensors).toHaveLength(8);
    expect(reading?.sensors.map((s) => s.tempC)).toEqual(tempsC);
    expect(reading?.sensors[0]?.role).toBe('tip');
    expect(reading?.sensors[7]?.role).toBe('ambient');
    expect(reading?.batteryPct).toBe(10);
    expect(reading?.warnings).toContain('Probe reported low battery flag');
  });

  it('ignores unmeasured 0x0000 13-bit slots', () => {
    const packed = packCombustionTemperatures([21.5, null, null, null, null, null, null, 22.0]);
    const frameBytes = new Uint8Array(20);
    frameBytes[0] = 0x01;
    frameBytes.set(packed, 5);
    frameBytes[19] = 0x00;

    const reading = combustionDecoder.decode({
      address: 'AA:BB:CC:DD:EE:61',
      transport: 'ble_mfg',
      companyId: '09c7',
      rawHex: bytesToHex(frameBytes),
    });
    expect(reading?.sensors.map((s) => [s.role, s.tempC])).toEqual([
      ['tip', 21.5],
      ['ambient', 22],
    ]);
    expect(reading?.batteryPct).toBe(100);
  });
});
