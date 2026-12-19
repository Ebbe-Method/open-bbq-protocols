import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isScrubbedMac, validateGattTree, validateMetadata } from '@open-bbq/test-harness';
import {
  buildProbeContributePayload,
  DEFAULT_PROBE_CONTRIBUTE_URL,
  hashMacAddress,
  hashSerial,
  parseUsbCaptureLine,
  parseUsbCaptureStream,
  RETURN_SAFE_STAGES,
  scrubSample,
  scrubText,
  submitScrubbedCapture,
  writeScrubbedBundle,
} from '../src/index.js';

describe('@open-bbq/capture-cli scrubber & serial parser', () => {
  it('deterministically hashes hardware MACs into locally-administered MACs', () => {
    const rawMac = '00:1A:2B:3C:4D:5E';
    const hashed1 = hashMacAddress(rawMac, 'test-salt');
    const hashed2 = hashMacAddress(rawMac.toLowerCase(), 'test-salt');
    expect(hashed1).toBe(hashed2);
    expect(hashed1).not.toBe(rawMac);
    expect(isScrubbedMac(hashed1)).toBe(true);
    expect(hashSerial('SN-123456', 'test-salt')).toMatch(/^anon-[0-9a-f]{12}$/);
  });

  it('scrubs emails, IPs, Wi-Fi secrets, Bearer tokens, and embedded MACs', () => {
    const dirty =
      'Captured by alice@example.com on 192.168.1.50 ssid=MyHomeNet wifi_password="secret123" Bearer abcdef1234567890 MAC 00:1A:2B:3C:4D:5E';
    const clean = scrubText(dirty, { salt: 'test-salt' });
    expect(clean).not.toContain('alice@example.com');
    expect(clean).not.toContain('192.168.1.50');
    expect(clean).not.toContain('MyHomeNet');
    expect(clean).not.toContain('secret123');
    expect(clean).not.toContain('abcdef1234567890');
    expect(clean).not.toContain('00:1A:2B:3C:4D:5E');

    const sample = scrubSample(
      {
        timestamp: '2026-12-14T12:00:00Z',
        stage: 'baseline',
        frame: {
          protocol: 'chefiq',
          address: '00:1A:2B:3C:4D:5E',
          transport: 'ble_mfg',
          companyId: '05cd',
          rawHex: '0150ed00e200e200e300e400e400ed003916',
          statusHex: '0350001a2b3c4d5e520100',
        },
        expected: { batteryPct: 82 },
      },
      { salt: 'test-salt' },
    );

    expect(isScrubbedMac(sample.frame.address)).toBe(true);
    expect(sample.frame.statusHex).not.toContain('001a2b3c4d5e');
    expect(sample.frame.statusHex).toContain(sample.frame.address.replace(/:/g, '').toLowerCase());

    // Protocol-aware Combustion serial anonymization preserves temperature bytes 5..17
    const comb = scrubSample(
      {
        timestamp: '2026-12-14T12:00:00Z',
        stage: 'baseline',
        frame: {
          protocol: 'combustion',
          address: '00:1A:2B:3C:4D:5E',
          transport: 'ble_mfg',
          companyId: '09c7',
          rawHex: '01deadbeef480369480da92135b806d7301b0000',
        },
        expected: {},
      },
      { salt: 'test-salt' },
    );
    expect(comb.frame.rawHex).not.toContain('deadbeef');
    expect(comb.frame.rawHex?.startsWith('01')).toBe(true);
    expect(comb.frame.rawHex?.slice(10)).toBe('480369480da92135b806d7301b0000');
  });

  it('parses ESP32 USB Capture Mode serial streams including normalized payloads cleanly', () => {
    const log = [
      '[12:00:01][I][grill_box:042]: Wi-Fi connected',
      '[12:00:02][I][capture:101]: BBQ_CAPTURE_V1 {"ts":"2026-12-14T12:00:02Z","protocol":"meater","address":"00:11:22:33:44:55","transport":"gatt_notify","sourceId":"7edda774-045e-4bbf-909b-45d1991a2876","rawHex":"c003c80030000000","rssi":-64}',
      '[12:00:03][D][ble:019]: noise line ignored',
      'BBQ_CAPTURE_V1 {"protocol":"combustion","address":"00:11:22:33:44:66","transport":"ble_mfg","companyId":"09c7","rawHex":"0100000000000000000000000000000000000000"}',
      'BBQ_CAPTURE_V1 {"protocol":"thermopro_tp938","address":"00:11:22:33:44:77","transport":"normalized","normalized":{"kind":"gauge","sensors":[{"slot":"grill","tempC":121.4}]}}',
    ].join('\n');

    const events = parseUsbCaptureStream(log, '2026-12-14T12:00:03Z');
    expect(events).toHaveLength(3);
    expect(events[0]?.frame.protocol).toBe('meater');
    expect(events[0]?.frame.rssi).toBe(-64);
    expect(events[1]?.frame.companyId).toBe('09c7');
    expect(events[2]?.frame.normalized).toEqual({
      kind: 'gauge',
      sensors: [{ slot: 'grill', tempC: 121.4 }],
    });
    expect(parseUsbCaptureLine('not a capture line')).toBeNull();
  });

  it('writes scrubbed metadata.notes and gatt-tree.json when provided', () => {
    expect(RETURN_SAFE_STAGES).toHaveLength(6);
    const dir = mkdtempSync(join(tmpdir(), 'bbq-cap-'));
    try {
      writeScrubbedBundle({
        outDir: dir,
        metadata: {
          schemaVersion: '1.0',
          brand: 'TestBrand',
          model: 'T1',
          kind: 'probe',
          protocolClass: 'B',
          sensorCount: 2,
          singleSlotGatt: true,
          provenance: 'synthetic',
          verificationStatus: 'captured',
          notes: 'Owner bob@example.com on 192.168.1.9 MAC 00:11:22:33:44:55',
        },
        gattTree: {
          schemaVersion: '1.0',
          services: [
            {
              uuid: '0000180a-0000-1000-8000-00805f9b34fb',
              description: 'Device Information for 00:11:22:33:44:55',
              characteristics: [
                {
                  uuid: '00002a25-0000-1000-8000-00805f9b34fb',
                  properties: ['read'],
                  description: 'Serial Number',
                  sampleValueHex: '534e31323334',
                },
              ],
            },
          ],
        },
        samples: [
          {
            timestamp: '2026-12-14T12:00:00Z',
            stage: 'baseline',
            frame: {
              address: '00:11:22:33:44:55',
              transport: 'gatt_notify',
              rawHex: '01020304',
            },
            expected: {},
          },
        ],
        notesMarkdown: 'Captured by bob@example.com on 00:11:22:33:44:55.',
        salt: 'unit-test',
      });

      const metadataJson = JSON.parse(readFileSync(join(dir, 'metadata.json'), 'utf8'));
      expect(validateMetadata(metadataJson)).toEqual([]);
      expect(metadataJson.notes).not.toContain('bob@example.com');
      expect(metadataJson.notes).not.toContain('192.168.1.9');
      expect(metadataJson.notes).not.toContain('00:11:22:33:44:55');

      const gattTreePath = join(dir, 'gatt-tree.json');
      expect(existsSync(gattTreePath)).toBe(true);
      const gattTreeJson = JSON.parse(readFileSync(gattTreePath, 'utf8'));
      expect(validateGattTree(gattTreeJson)).toEqual([]);
      expect(gattTreeJson.services[0].description).not.toContain('00:11:22:33:44:55');
      expect(gattTreeJson.services[0].characteristics[0].sampleValueHex).not.toBe('534e31323334');

      const notes = readFileSync(join(dir, 'notes.md'), 'utf8');
      expect(notes).not.toContain('bob@example.com');
      expect(notes).not.toContain('00:11:22:33:44:55');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds scrubbed probe-contribute payloads and submits via POST', async () => {
    const payload = buildProbeContributePayload({
      metadata: {
        schemaVersion: '1.0',
        brand: 'MEATER',
        model: 'MEATER+',
        kind: 'probe',
        protocolClass: 'B',
        sensorCount: 2,
        singleSlotGatt: true,
        provenance: 'hardware-captured',
        verificationStatus: 'captured',
        notes: 'Captured by dad@example.com',
      },
      samples: [
        {
          timestamp: '2026-12-19T12:00:00Z',
          stage: 'baseline',
          frame: {
            address: '00:1A:2B:3C:4D:5E',
            transport: 'gatt_notify',
            rawHex: '5801320030000000',
          },
          expected: { sensors: { tip: 71.6, ambient: 73.0 } },
        },
      ],
      notesMarkdown: 'Clean kitchen test by dad@example.com',
      salt: 'unit-test',
    });

    expect(payload.brand).toBe('MEATER');
    expect(payload.captureMethod).toBe('capture-cli');
    expect(payload.honeypot).toBe('');
    expect(payload.metadata.notes).not.toContain('dad@example.com');
    expect(payload.notes).not.toContain('dad@example.com');
    expect(isScrubbedMac(payload.samples[0]!.frame.address)).toBe(true);

    // Rejects insecure remote HTTP
    const insecure = await submitScrubbedCapture('http://example.com/probe-contribute', payload);
    expect(insecure.ok).toBe(false);
    expect(insecure.error).toContain('insecure protocol');

    // Posts to DEFAULT_PROBE_CONTRIBUTE_URL
    let postedUrl = '';
    let postedMethod = '';
    let postedBody = '';
    const result = await submitScrubbedCapture(
      DEFAULT_PROBE_CONTRIBUTE_URL,
      payload,
      async (url, init) => {
        postedUrl = url;
        postedMethod = init?.method ?? '';
        postedBody = init?.body ?? '';
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              receiptCode: 'SCOUT-ABC123',
              githubIssueUrl: 'https://github.com/Ebbe-Method/open-bbq-protocols/issues/99',
            }),
        };
      },
    );

    expect(postedUrl).toBe(DEFAULT_PROBE_CONTRIBUTE_URL);
    expect(postedMethod).toBe('POST');
    expect(JSON.parse(postedBody).brand).toBe('MEATER');
    expect(result).toEqual({
      ok: true,
      status: 200,
      receiptCode: 'SCOUT-ABC123',
      githubIssueUrl: 'https://github.com/Ebbe-Method/open-bbq-protocols/issues/99',
    });
  });
});
