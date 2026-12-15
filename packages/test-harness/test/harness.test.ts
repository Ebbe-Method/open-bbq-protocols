import { describe, expect, it } from 'vitest';
import {
  accuracyCheck,
  batterySentinelsCheck,
  coverageCheck,
  gradientCheck,
  isScrubbedMac,
  privacyPiiCheck,
  runChecks,
  validateMetadata,
  type GoldenBundle,
} from '../src/index.js';

function makeSampleBundle(overrides: Partial<GoldenBundle> = {}): GoldenBundle {
  return {
    slug: 'chefiq/cq60',
    dirPath: '/tmp/chefiq/cq60',
    metadata: {
      schemaVersion: '1.0',
      brand: 'Chef iQ',
      model: 'CQ60',
      protocol: 'chefiq',
      kind: 'probe',
      protocolClass: 'A',
      sensorCount: 4,
      singleSlotGatt: false,
      provenance: 'reference-spec',
      verificationStatus: 'ci-verified',
    },
    gattTree: null,
    notesMarkdown: 'Clean bench capture notes with scrubbed MAC 02:11:22:33:44:55.',
    rawFiles: {
      'notes.md': 'Clean bench capture notes with scrubbed MAC 02:11:22:33:44:55.',
    },
    samples: [
      {
        timestamp: '2026-12-14T10:00:00Z',
        stage: 'baseline',
        frame: {
          protocol: 'chefiq',
          address: '02:11:22:33:44:55',
          transport: 'ble_mfg',
          companyId: '05cd',
          rawHex: '0150ed00e200e200e300e400e400ed003916',
          statusHex: '0350021122334455520100',
        },
        expected: {
          sensors: { tip: 72.7, ring1: 72.9, ring2: 73.0, ambient: 74.7 },
          batteryPct: 82,
        },
      },
      {
        timestamp: '2026-12-14T10:05:00Z',
        stage: 'ice-bath',
        frame: {
          protocol: 'chefiq',
          address: '02:11:22:33:44:55',
          transport: 'ble_mfg',
          companyId: '05cd',
          // 0.5°C = 5 = 0x0005 -> 32.9°F; ambient 21.0°C = 210 = 0x00d2 -> 69.8°F
          rawHex: '0150d2000500050008000c001000d2000000',
        },
        expected: {
          sensors: { tip: 32.9, ambient: 69.8 },
        },
      },
      {
        timestamp: '2026-12-14T10:15:00Z',
        stage: 'gradient',
        frame: {
          protocol: 'chefiq',
          address: '02:11:22:33:44:55',
          transport: 'ble_mfg',
          companyId: '05cd',
          // tip 25.0°C (250=0x00fa -> 77°F), ring1 45.0°C (450=0x01c2 -> 113°F), ring2 70.0°C (700=0x02bc -> 158°F), ambient 130.0°C (1300=0x0514 -> 266°F)
          rawHex: '01501405fa00fa00c201bc02bc0214050000',
        },
        expected: {
          sensors: { tip: 77.0, ring1: 113.0, ring2: 158.0, ambient: 266.0 },
        },
      },
      {
        timestamp: '2026-12-14T10:18:00Z',
        stage: 'oven',
        frame: {
          protocol: 'chefiq',
          address: '02:11:22:33:44:55',
          transport: 'ble_mfg',
          companyId: '05cd',
          rawHex: '01507206ff7f3403b6039c04ff7f72060000',
        },
        expected: {
          sensors: { tip: 179.6, ring1: 203.0, ring2: 244.4, ambient: 329.0 },
        },
      },
      {
        timestamp: '2026-12-14T10:20:00Z',
        stage: 'sentinel',
        frame: {
          protocol: 'chefiq',
          address: '02:11:22:33:44:55',
          transport: 'ble_mfg',
          companyId: '05cd',
          rawHex: '01501405fffffa00f07fffff000014050000',
        },
        expected: {
          sensors: { tip: 77.0, ambient: 266.0 },
          unmeasuredRoles: ['ring1', 'ring2'],
        },
      },
    ],
    ...overrides,
  };
}

describe('@open-bbq/test-harness checks', () => {
  it('passes all 5 default checks on a complete Golden Capture Bundle', () => {
    const bundle = makeSampleBundle();
    const results = runChecks(bundle);
    expect(results).toHaveLength(5);
    for (const r of results) {
      expect(r.status, `${r.checkId}: ${r.errors.join(', ')}`).toBe('pass');
    }
  });

  it('catches unredacted emails, IPs, and non-scrubbed hardware MACs', () => {
    expect(isScrubbedMac('02:11:22:33:44:55')).toBe(true);
    expect(isScrubbedMac('00:11:22:33:44:55')).toBe(false);

    const bundle = makeSampleBundle({
      rawFiles: {
        'notes.md': 'Contact user@example.com, device at 192.168.1.44, MAC 00:1A:2B:3C:4D:5E',
      },
    });
    const res = privacyPiiCheck.run({ bundle, registry: undefined as never });
    expect(res.status).toBe('fail');
    expect(res.errors.length).toBe(3);
  });

  it('fails accuracy check when decoded temperature drifts beyond ±0.5°F', () => {
    const bundle = makeSampleBundle();
    bundle.samples[0]!.expected.sensors!.tip = 75.0; // real is 72.7°F
    const results = runChecks(bundle, { checks: [accuracyCheck] });
    expect(results[0]?.status).toBe('fail');
  });

  it('requires split-sensor gradient for multi-sensor probes', () => {
    const bundle = makeSampleBundle();
    bundle.samples = bundle.samples.filter((s) => s.stage !== 'gradient');
    const res = gradientCheck.run({ bundle, registry: undefined as never });
    expect(res.status).toBe('fail');
  });

  it('rejects hardware-verified claim without hardware-captured provenance', () => {
    const errs = validateMetadata({
      schemaVersion: '1.0',
      brand: 'Test',
      model: 'M1',
      kind: 'probe',
      protocolClass: 'A',
      sensorCount: 2,
      singleSlotGatt: false,
      provenance: 'synthetic',
      verificationStatus: 'hardware-verified',
    });
    expect(errs.some((e) => e.includes('hardware-verified'))).toBe(true);
  });

  it('detects missing battery/sentinel or thermal coverage', () => {
    const bundle = makeSampleBundle();
    bundle.samples = [bundle.samples[0]!];
    expect(batterySentinelsCheck.run({ bundle, registry: undefined as never }).status).toBe('fail');
    expect(coverageCheck.run({ bundle, registry: undefined as never }).status).toBe('fail');
  });
});
