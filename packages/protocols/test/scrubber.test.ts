import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BLE_BATTERY_SERVICE_UUID,
  BLE_DEVICE_INFORMATION_SERVICE_UUID,
  BLE_DIS_SERIAL_NUMBER_CHAR_UUID,
  createAsyncScrubber,
  createSyncScrubber,
  defaultDecoders,
  DEFAULT_SCRUB_SALT,
  hashMacAddressAsync,
  hashSerialAsync,
  isScrubbedMacAddress,
  KNOWN_BLE_COMPANY_IDS,
  KNOWN_BLE_DISCOVERY_PROFILES,
  KNOWN_BLE_LOCAL_NAME_PREFIXES,
  KNOWN_BLE_SERVICE_UUIDS,
  scrubCombustionSerialAsync,
  scrubGattTreeAsync,
  scrubMetadataAsync,
  scrubSampleAsync,
  scrubTextAsync,
  webCryptoSha256,
} from '../src/index.js';

const nodeSha256 = (input: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(input, 'utf8').digest());

describe('@open-bbq/protocols runtime-agnostic privacy scrubber', () => {
  const syncScrubber = createSyncScrubber(nodeSha256);
  const asyncScrubber = createAsyncScrubber(webCryptoSha256);

  it('produces byte-for-byte identical results between sync node:crypto and async Web Crypto', async () => {
    const rawMac = '00:1A:2B:3C:4D:5E';
    const syncMac = syncScrubber.hashMacAddress(rawMac);
    const asyncMac = await hashMacAddressAsync(rawMac);
    const boundAsyncMac = await asyncScrubber.hashMacAddress(rawMac.toLowerCase());

    expect(syncMac).toBe(asyncMac);
    expect(asyncMac).toBe(boundAsyncMac);
    expect(syncMac).not.toBe(rawMac);
    expect(isScrubbedMacAddress(syncMac)).toBe(true);
    // Bit 0x02 set (locally administered) and bit 0x01 cleared (unicast)
    const firstOctet = parseInt(syncMac.slice(0, 2), 16);
    expect(firstOctet & 0x03).toBe(0x02);

    const syncSerial = syncScrubber.hashSerial('SN-987654321', DEFAULT_SCRUB_SALT);
    const asyncSerial = await hashSerialAsync('SN-987654321');
    expect(syncSerial).toBe(asyncSerial);
    expect(syncSerial).toMatch(/^anon-[0-9a-f]{12}$/);

    // Non-ASCII UTF-8 parity check
    const unicodeSerialSync = syncScrubber.hashSerial('Probe-Ω-42°F', 'salt-ü');
    const unicodeSerialAsync = await hashSerialAsync('Probe-Ω-42°F', { salt: 'salt-ü' });
    expect(unicodeSerialSync).toBe(unicodeSerialAsync);
  });

  it('scrubs Combustion 0x09C7 4-byte binary serial with and without company prefix', async () => {
    const withoutPrefix = '01deadbeef480369480da92135b806d7301b0000';
    const withPrefix = 'c70901deadbeef480369480da92135b806d7301b0000';

    const syncNoPrefix = syncScrubber.scrubCombustionSerial(withoutPrefix, 'test-salt');
    const asyncNoPrefix = await scrubCombustionSerialAsync(withoutPrefix, { salt: 'test-salt' });
    expect(syncNoPrefix).toBe(asyncNoPrefix);
    expect(syncNoPrefix).not.toContain('deadbeef');
    expect(syncNoPrefix.slice(0, 2)).toBe('01');
    expect(syncNoPrefix.slice(10)).toBe('480369480da92135b806d7301b0000');

    const syncWithPrefix = syncScrubber.scrubCombustionSerial(withPrefix, 'test-salt');
    const asyncWithPrefix = await scrubCombustionSerialAsync(withPrefix, { salt: 'test-salt' });
    expect(syncWithPrefix).toBe(asyncWithPrefix);
    expect(syncWithPrefix.slice(0, 6)).toBe('c70901');
    // Same serial produces same anonymized 4-byte hex
    expect(syncWithPrefix.slice(6, 14)).toBe(syncNoPrefix.slice(2, 10));
    expect(syncWithPrefix.slice(14)).toBe('480369480da92135b806d7301b0000');

    // Non-0x01 productType or short payload is returned lowercase untouched
    expect(syncScrubber.scrubCombustionSerial('02DEADBEEF480369480DA92135B806D7301B0000')).toBe(
      '02deadbeef480369480da92135b806d7301b0000',
    );
    expect(syncScrubber.scrubCombustionSerial('01DEADBEEF')).toBe('01deadbeef');
  });

  it('scrubs text, samples, metadata.notes, and GATT trees identically in sync and async modes', async () => {
    const dirty =
      'Dad dad@example.com at 10.0.0.42 ssid=HomeWiFi wifi_password="top secret" api_key=abc123 Bearer tok_999 MAC 00:1A:2B:3C:4D:5E and 00:1A:2B:3C:4D:5E';
    const syncClean = syncScrubber.scrubText(dirty, { salt: 'parity-salt' });
    const asyncClean = await scrubTextAsync(dirty, { salt: 'parity-salt' });

    expect(syncClean).toBe(asyncClean);
    expect(syncClean).not.toContain('dad@example.com');
    expect(syncClean).not.toContain('10.0.0.42');
    expect(syncClean).not.toContain('HomeWiFi');
    expect(syncClean).not.toContain('top secret');
    expect(syncClean).not.toContain('abc123');
    expect(syncClean).not.toContain('tok_999');
    expect(syncClean).not.toContain('00:1A:2B:3C:4D:5E');

    const sample = {
      timestamp: '2026-12-19T12:00:00Z',
      stage: 'baseline',
      description: 'Room temp from dad@example.com on 00:1A:2B:3C:4D:5E',
      frame: {
        protocol: 'chefiq',
        address: '00:1A:2B:3C:4D:5E',
        companyId: '05cd',
        localName: 'CQ60 00:1A:2B:3C:4D:5E',
        rawHex: '0150ed00e200e200e300e400e400ed003916',
        statusHex: '0350001a2b3c4d5e520100',
      },
      expected: { batteryPct: 82 },
    };

    const syncSample = syncScrubber.scrubSample(sample, { salt: 'parity-salt' });
    const asyncSample = await scrubSampleAsync(sample, { salt: 'parity-salt' });
    expect(syncSample).toEqual(asyncSample);
    expect(isScrubbedMacAddress(syncSample.frame.address)).toBe(true);
    expect(syncSample.frame.statusHex).not.toContain('001a2b3c4d5e');
    expect(syncSample.frame.statusHex).toContain(
      syncSample.frame.address.replace(/:/g, '').toLowerCase(),
    );
    expect(syncSample.description).not.toContain('dad@example.com');
    expect(syncSample.frame.localName).not.toContain('00:1A:2B:3C:4D:5E');

    const metadata = {
      brand: 'MEATER',
      model: 'MEATER+',
      notes: 'Captured by dad@example.com at 192.168.1.12 MAC 00:1A:2B:3C:4D:5E',
    };
    const syncMeta = syncScrubber.scrubMetadata(metadata, { salt: 'parity-salt' });
    const asyncMeta = await scrubMetadataAsync(metadata, { salt: 'parity-salt' });
    expect(syncMeta).toEqual(asyncMeta);
    expect(syncMeta.notes).not.toContain('dad@example.com');
    expect(syncMeta.notes).not.toContain('192.168.1.12');
    expect(syncMeta.notes).not.toContain('00:1A:2B:3C:4D:5E');

    const gattTree = {
      schemaVersion: '1.0',
      services: [
        {
          uuid: BLE_DEVICE_INFORMATION_SERVICE_UUID,
          description: 'Device Info for 00:1A:2B:3C:4D:5E',
          characteristics: [
            {
              uuid: BLE_DIS_SERIAL_NUMBER_CHAR_UUID,
              properties: ['read'],
              description: 'Serial Number String (owner@example.com)',
              sampleValueHex: '534e2d313233343536',
            },
            {
              uuid: '00002a26-0000-1000-8000-00805f9b34fb',
              properties: ['read'],
              description: 'Firmware Revision',
              sampleValueHex: '76312e30',
            },
          ],
        },
      ],
    };
    const syncTree = syncScrubber.scrubGattTree(gattTree, { salt: 'parity-salt' });
    const asyncTree = await scrubGattTreeAsync(gattTree, { salt: 'parity-salt' });
    expect(syncTree).toEqual(asyncTree);
    expect(syncTree.services[0]?.description).not.toContain('00:1A:2B:3C:4D:5E');
    expect(syncTree.services[0]?.characteristics[0]?.description).not.toContain('owner@example.com');
    expect(syncTree.services[0]?.characteristics[0]?.sampleValueHex).not.toBe('534e2d313233343536');
    expect(syncTree.services[0]?.characteristics[1]?.sampleValueHex).toBe('76312e30');
  });

  it('scrubs embedded Chef iQ 0x03 and Inkbird ble_mfg MAC bytes even when frame.address is a macOS UUID', async () => {
    const macosUuid = '12345678-1234-1234-1234-1234567890AB';
    const expectedHashedCompact = syncScrubber
      .hashMacAddress('00:1A:2B:3C:4D:5E', 'parity-salt')
      .replace(/:/g, '')
      .toLowerCase();

    const chefiqStandalone = {
      timestamp: '2026-12-19T12:00:00Z',
      stage: 'baseline',
      frame: {
        protocol: 'chefiq',
        address: macosUuid,
        transport: 'ble_mfg',
        companyId: '05cd',
        rawHex: '0350001a2b3c4d5e520100',
      },
      expected: { batteryPct: 82 },
    };
    const syncChefStandalone = syncScrubber.scrubSample(chefiqStandalone, { salt: 'parity-salt' });
    const asyncChefStandalone = await scrubSampleAsync(chefiqStandalone, { salt: 'parity-salt' });
    expect(syncChefStandalone).toEqual(asyncChefStandalone);
    expect(syncChefStandalone.frame.rawHex).toBe(`0350${expectedHashedCompact}520100`);

    const chefiqCompanion = {
      timestamp: '2026-12-19T12:00:00Z',
      stage: 'baseline',
      frame: {
        protocol: 'chefiq',
        address: macosUuid,
        transport: 'ble_mfg',
        companyId: '05cd',
        rawHex: '0150ed00e200e200e300e400e400ed003916',
        statusHex: '0350001a2b3c4d5e520100',
      },
      expected: { batteryPct: 82 },
    };
    const syncChefCompanion = syncScrubber.scrubSample(chefiqCompanion, { salt: 'parity-salt' });
    const asyncChefCompanion = await scrubSampleAsync(chefiqCompanion, { salt: 'parity-salt' });
    expect(syncChefCompanion).toEqual(asyncChefCompanion);
    expect(syncChefCompanion.frame.statusHex).toBe(`0350${expectedHashedCompact}520100`);

    const inkbirdPassive = {
      timestamp: '2026-12-19T12:00:00Z',
      stage: 'baseline',
      frame: {
        protocol: 'inkbird_ibbq',
        address: macosUuid,
        transport: 'ble_mfg',
        localName: 'iBBQ',
        rawHex: '0000001a2b3c4d5e6c02bf04f6fff6ff',
      },
      expected: {},
    };
    const syncInkbird = syncScrubber.scrubSample(inkbirdPassive, { salt: 'parity-salt' });
    const asyncInkbird = await scrubSampleAsync(inkbirdPassive, { salt: 'parity-salt' });
    expect(syncInkbird).toEqual(asyncInkbird);
    expect(syncInkbird.frame.rawHex).toBe(`0000${expectedHashedCompact}6c02bf04f6fff6ff`);
  });
});

describe('@open-bbq/protocols KNOWN_BLE_DISCOVERY_PROFILES', () => {
  it('covers every registered decoder plus standard 0x180A and 0x180F BLE services', () => {
    const profileIds = new Set(KNOWN_BLE_DISCOVERY_PROFILES.map((p) => p.id));
    for (const decoder of defaultDecoders) {
      expect(profileIds.has(decoder.id), `Missing discovery profile for ${decoder.id}`).toBe(true);
    }
    expect(profileIds.has('standard_ble')).toBe(true);
    expect(KNOWN_BLE_SERVICE_UUIDS).toContain(BLE_DEVICE_INFORMATION_SERVICE_UUID);
    expect(KNOWN_BLE_SERVICE_UUIDS).toContain(BLE_BATTERY_SERVICE_UUID);

    for (const uuid of KNOWN_BLE_SERVICE_UUIDS) {
      expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    }
    expect(KNOWN_BLE_COMPANY_IDS).toContain('05cd');
    expect(KNOWN_BLE_COMPANY_IDS).toContain('09c7');
    expect(KNOWN_BLE_LOCAL_NAME_PREFIXES).toContain('MEATER');
    expect(KNOWN_BLE_LOCAL_NAME_PREFIXES).toContain('TP938');
  });
});
