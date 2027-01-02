import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderSupportedDevicesJson, renderSupportedDevicesMarkdown } from '../src/index.js';

const fixtures = resolve(import.meta.dirname, '../../../fixtures');

describe('supported devices as data', () => {
  const { devices } = JSON.parse(renderSupportedDevicesJson(fixtures)) as {
    devices: Array<{ brand: string; model: string; status: string; fixture: string }>;
  };

  it('lists the same devices, in the same order and with the same status, as the Markdown table', () => {
    const table = renderSupportedDevicesMarkdown(fixtures)
      .split('\n')
      .filter((line) => line.includes('](fixtures/') && line.startsWith('| '))
      .map((line) => line.split(' | '));
    expect(devices.length).toBeGreaterThan(0);
    expect(table.map((cells) => [cells[0]!.replace('| ', ''), cells[1], cells[8]!.replaceAll('**', '')])).toEqual(
      devices.map((device) => [device.brand, device.model, device.status]),
    );
  });
});
