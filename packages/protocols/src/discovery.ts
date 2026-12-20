/**
 * Static BLE discovery profiles for all registered BBQ thermometer brands plus
 * standard Bluetooth SIG Device Information (0x180A) and Battery (0x180F) services.
 *
 * Used by Web Bluetooth UIs, desktop/Python capture tools (`bbq_scout.py`),
 * and ESP32 scanners so discovery metadata stays 100% synced with the decoder registry.
 */

import {
  CHEFIQ_COMPANY_ID,
  CHEFIQ_SERVICE_UUID,
  COMBUSTION_COMPANY_ID,
  GOVEE_H5055_COMPANY_IDS,
  GOVEE_H5055_SERVICE_UUID,
  GOVEE_H5191_SERVICE_UUID,
  INKBIRD_IBBQ_SERVICE_UUID,
  INKBIRD_IBBQ_TEMP_CHAR_UUID,
  MEATER_BATTERY_CHAR_UUID,
  MEATER_GEN2_SERVICE_UUID,
  MEATER_SERVICE_UUID,
  MEATER_TEMP_CHAR_UUID,
  THERMOPRO_TP938_NOTIFY_CHAR_UUID,
  THERMOPRO_TP938_SERVICE_UUID,
} from './decoders/index.js';

export const BLE_DEVICE_INFORMATION_SERVICE_UUID = '0000180a-0000-1000-8000-00805f9b34fb';
export const BLE_BATTERY_SERVICE_UUID = '0000180f-0000-1000-8000-00805f9b34fb';

export const BLE_DIS_MODEL_NUMBER_CHAR_UUID = '00002a24-0000-1000-8000-00805f9b34fb';
export const BLE_DIS_SERIAL_NUMBER_CHAR_UUID = '00002a25-0000-1000-8000-00805f9b34fb';
export const BLE_DIS_FIRMWARE_REV_CHAR_UUID = '00002a26-0000-1000-8000-00805f9b34fb';
export const BLE_DIS_HARDWARE_REV_CHAR_UUID = '00002a27-0000-1000-8000-00805f9b34fb';
export const BLE_DIS_MANUFACTURER_NAME_CHAR_UUID = '00002a29-0000-1000-8000-00805f9b34fb';
export const BLE_BATTERY_LEVEL_CHAR_UUID = '00002a19-0000-1000-8000-00805f9b34fb';

export const CHEFIQ_HUB_NOTIFY_CHAR_UUID = '048af000-cd06-4d57-a048-ccd5cb9f8f43';
export const THERMOPRO_TP938_WRITE_CHAR_UUID = '1086fff1-3343-4817-8bb2-b32206336ce8';
export const INKBIRD_IBBQ_AUTH_CHAR_UUID = '0000fff2-0000-1000-8000-00805f9b34fb';
export const INKBIRD_IBBQ_SETTINGS_CHAR_UUID = '0000fff5-0000-1000-8000-00805f9b34fb';

export type DiscoveryProtocolClass = 'A' | 'B' | 'C' | 'standard';

export interface BleDiscoveryProfile {
  readonly id: string;
  readonly brand: string;
  readonly models: readonly string[];
  readonly protocolClass: DiscoveryProtocolClass;
  readonly companyIds: readonly string[];
  readonly serviceUuids: readonly string[];
  readonly characteristicUuids: readonly string[];
  readonly localNamePrefixes: readonly string[];
}

export const KNOWN_BLE_DISCOVERY_PROFILES: readonly BleDiscoveryProfile[] = [
  {
    id: 'chefiq',
    brand: 'Chef iQ',
    models: ['CQ60', 'CQ60-4C-HUB'],
    protocolClass: 'A',
    companyIds: [CHEFIQ_COMPANY_ID],
    serviceUuids: [CHEFIQ_SERVICE_UUID],
    characteristicUuids: [CHEFIQ_HUB_NOTIFY_CHAR_UUID],
    localNamePrefixes: ['CQ60', 'CHEF iQ'],
  },
  {
    id: 'meater',
    brand: 'MEATER',
    models: ['MEATER', 'MEATER+', 'MEATER 2 Plus', 'MEATER Pro'],
    protocolClass: 'B',
    companyIds: [],
    serviceUuids: [MEATER_SERVICE_UUID, MEATER_GEN2_SERVICE_UUID],
    characteristicUuids: [MEATER_TEMP_CHAR_UUID, MEATER_BATTERY_CHAR_UUID],
    localNamePrefixes: ['MEATER'],
  },
  {
    id: 'thermopro_tp938',
    brand: 'ThermoPro',
    models: ['TP938', 'TP920W'],
    protocolClass: 'B',
    companyIds: [],
    serviceUuids: [THERMOPRO_TP938_SERVICE_UUID],
    characteristicUuids: [THERMOPRO_TP938_WRITE_CHAR_UUID, THERMOPRO_TP938_NOTIFY_CHAR_UUID],
    localNamePrefixes: ['TP938', 'TP920'],
  },
  {
    id: 'govee_h5055',
    brand: 'Govee',
    models: ['H5055'],
    protocolClass: 'A',
    companyIds: [...GOVEE_H5055_COMPANY_IDS],
    serviceUuids: [GOVEE_H5055_SERVICE_UUID],
    characteristicUuids: [],
    localNamePrefixes: ['Govee_H5055', 'GVH5055'],
  },
  {
    id: 'govee_h5191',
    brand: 'Govee',
    models: ['H5191'],
    protocolClass: 'A',
    companyIds: [],
    serviceUuids: [GOVEE_H5191_SERVICE_UUID],
    characteristicUuids: [],
    localNamePrefixes: ['GVH5191'],
  },
  {
    id: 'inkbird_ibbq',
    brand: 'Inkbird',
    models: ['IBT-2X', 'IBT-4XS', 'IBT-6XS'],
    protocolClass: 'B',
    companyIds: [],
    serviceUuids: [INKBIRD_IBBQ_SERVICE_UUID],
    characteristicUuids: [
      INKBIRD_IBBQ_AUTH_CHAR_UUID,
      INKBIRD_IBBQ_TEMP_CHAR_UUID,
      INKBIRD_IBBQ_SETTINGS_CHAR_UUID,
    ],
    localNamePrefixes: ['iBBQ', 'xBBQ', 'IBT-'],
  },
  {
    id: 'combustion',
    brand: 'Combustion Inc.',
    models: ['Predictive Thermometer', 'Predictive Thermometer Gen 2'],
    protocolClass: 'A',
    companyIds: [COMBUSTION_COMPANY_ID],
    serviceUuids: [],
    characteristicUuids: [],
    localNamePrefixes: ['Combustion'],
  },
  {
    id: 'standard_ble',
    brand: 'Bluetooth SIG Standard',
    models: ['Device Information (0x180A)', 'Battery Service (0x180F)'],
    protocolClass: 'standard',
    companyIds: [],
    serviceUuids: [BLE_DEVICE_INFORMATION_SERVICE_UUID, BLE_BATTERY_SERVICE_UUID],
    characteristicUuids: [
      BLE_DIS_MODEL_NUMBER_CHAR_UUID,
      BLE_DIS_SERIAL_NUMBER_CHAR_UUID,
      BLE_DIS_FIRMWARE_REV_CHAR_UUID,
      BLE_DIS_HARDWARE_REV_CHAR_UUID,
      BLE_DIS_MANUFACTURER_NAME_CHAR_UUID,
      BLE_BATTERY_LEVEL_CHAR_UUID,
    ],
    localNamePrefixes: [],
  },
];

function uniqueStrings(groups: readonly (readonly string[])[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const group of groups) {
    for (const item of group) {
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }
  return out;
}

/** Deduplicated lowercase 128-bit Service UUIDs across all profiles (including 0x180A & 0x180F). */
export const KNOWN_BLE_SERVICE_UUIDS: readonly string[] = uniqueStrings(
  KNOWN_BLE_DISCOVERY_PROFILES.map((p) => p.serviceUuids),
);

/** Deduplicated lowercase 128-bit Characteristic UUIDs across all profiles (including DIS & Battery). */
export const KNOWN_BLE_CHARACTERISTIC_UUIDS: readonly string[] = uniqueStrings(
  KNOWN_BLE_DISCOVERY_PROFILES.map((p) => p.characteristicUuids),
);

/** Deduplicated 16-bit Bluetooth SIG Company IDs (lowercase 4-char hex). */
export const KNOWN_BLE_COMPANY_IDS: readonly string[] = uniqueStrings(
  KNOWN_BLE_DISCOVERY_PROFILES.map((p) => p.companyIds),
);

/** Deduplicated advertised BLE local name prefixes for all known BBQ thermometer brands. */
export const KNOWN_BLE_LOCAL_NAME_PREFIXES: readonly string[] = uniqueStrings(
  KNOWN_BLE_DISCOVERY_PROFILES.map((p) => p.localNamePrefixes),
);
