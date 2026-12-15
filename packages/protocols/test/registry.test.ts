import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRegistry, resolveDecoder } from '../src/index.js';

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('ProtocolRegistry auto-dispatch & runtime-agnostic guarantee', () => {
  it('auto-dispatches by companyId, serviceUuid, localName, and explicit protocol', () => {
    expect(
      resolveDecoder({
        address: 'AA:BB:CC:DD:EE:01',
        transport: 'ble_mfg',
        companyId: '05CD',
      })?.id,
    ).toBe('chefiq');

    expect(
      resolveDecoder({
        address: 'AA:BB:CC:DD:EE:02',
        transport: 'gatt_notify',
        serviceUuid: 'A75CC7FC-C956-488F-AC2A-2DBC08B63A04',
      })?.id,
    ).toBe('meater');

    expect(
      resolveDecoder({
        address: 'AA:BB:CC:DD:EE:03',
        transport: 'gatt_notify',
        localName: 'TP938-1234',
      })?.id,
    ).toBe('thermopro_tp938');

    expect(
      resolveDecoder({
        address: 'AA:BB:CC:DD:EE:04',
        transport: 'ble_mfg',
        companyId: '09c7',
      })?.id,
    ).toBe('combustion');

    expect(
      resolveDecoder({
        address: 'AA:BB:CC:DD:EE:05',
        transport: 'ble_mfg',
        localName: 'Govee_H5055_ABCD',
      })?.id,
    ).toBe('govee_h5055');

    expect(
      resolveDecoder({
        address: 'AA:BB:CC:DD:EE:06',
        transport: 'gatt_notify',
        localName: 'iBBQ',
      })?.id,
    ).toBe('inkbird_ibbq');

    expect(defaultRegistry.list().length).toBe(6);
  });

  it('contains zero Node-only API imports inside packages/protocols/src', () => {
    const srcDir = join(process.cwd(), 'packages/protocols/src');
    const files = collectTsFiles(srcDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `${file} must not import node:*`).not.toMatch(/from\s+['"]node:/);
      expect(content, `${file} must not use Buffer`).not.toMatch(/\bBuffer\b/);
      expect(content, `${file} must not use process.env`).not.toMatch(/\bprocess\./);
    }
  });
});
