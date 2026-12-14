import { describe, expect, it } from 'vitest';
import {
  createDeclarativeDecoder,
  ProtocolRegistry,
  validateDeclarativeSpec,
  type DeclarativeDeviceSpec,
} from '../src/index.js';

const sampleSpec: DeclarativeDeviceSpec = {
  schemaVersion: '1.0',
  id: 'acme_probe_x1',
  brand: 'Acme BBQ',
  model: 'Probe X1',
  kind: 'probe',
  match: {
    companyId: 'abcd',
    minLength: 8,
    byteMatches: [{ offset: 0, value: 0x42 }],
  },
  sensors: [
    {
      role: 'tip',
      format: 'int16le',
      offset: 2,
      scale: 0.1,
      invalidValues: [-1, 0x7fff],
      validFlag: { offset: 1, mask: 0x01 },
    },
    {
      role: 'ambient',
      format: 'int16le',
      offset: 4,
      scale: 0.1,
      invalidAboveOrEqual: 0x7ff0,
      validFlag: { offset: 1, mask: 0x02 },
    },
  ],
  battery: {
    offset: 6,
    maxValue: 100,
  },
  docked: {
    offset: 7,
    mask: 0x01,
    equals: 0x01,
  },
};

describe('declarative passive decoder engine', () => {
  it('validates spec and decodes sensors, battery, and docked state', () => {
    expect(validateDeclarativeSpec(sampleSpec)).toBe(true);
    expect(validateDeclarativeSpec({ schemaVersion: '2.0' })).toBe(false);

    const decoder = createDeclarativeDecoder(sampleSpec);
    const registry = new ProtocolRegistry([decoder]);

    // header=0x42, flags=0x03 (both valid), tip=65.0°C (650=0x028a), ambient=120.5°C (1205=0x04b5), batt=88(0x58), docked=0
    const reading = registry.decode({
      address: '11:22:33:44:55:66',
      transport: 'ble_mfg',
      companyId: 'abcd',
      rawHex: '42038a02b5045800',
    });

    expect(reading).toEqual({
      protocol: 'acme_probe_x1',
      brand: 'Acme BBQ',
      model: 'Probe X1',
      kind: 'probe',
      address: '11:22:33:44:55:66',
      sensors: [
        { role: 'tip', tempC: 65, tempF: 149 },
        { role: 'ambient', tempC: 120.5, tempF: 248.9 },
      ],
      batteryPct: 88,
      docked: false,
    });
  });

  it('respects validFlag and sentinel exclusions', () => {
    const decoder = createDeclarativeDecoder(sampleSpec);
    // flags=0x01 (only tip active), ambient sentinel 0x7fff, docked=1
    const reading = decoder.decode({
      address: '11:22:33:44:55:66',
      transport: 'ble_mfg',
      companyId: 'abcd',
      rawHex: '42018a02ff7f6401',
    });

    expect(reading?.sensors).toEqual([{ role: 'tip', tempC: 65, tempF: 149 }]);
    expect(reading?.docked).toBe(true);
    expect(reading?.batteryPct).toBe(100);
  });
});
