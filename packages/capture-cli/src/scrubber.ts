import { createHash } from 'node:crypto';
import {
  createSyncScrubber,
  DEFAULT_SCRUB_SALT,
  type ScrubberOptions,
} from '@open-bbq/protocols';
import type { BundleMetadata, CaptureSample, GattTreeDocument } from '@open-bbq/test-harness';

export type ScrubOptions = ScrubberOptions;

const nodeSha256 = (input: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(input, 'utf8').digest());

const sharedScrubber = createSyncScrubber(nodeSha256);

/**
 * Deterministically hash a hardware Bluetooth MAC address into a locally-administered
 * unicast MAC (`(b0 | 0x02) & 0xfe`) so multi-frame correlation is preserved while
 * the real hardware MAC is never published.
 */
export function hashMacAddress(mac: string, salt = DEFAULT_SCRUB_SALT): string {
  return sharedScrubber.hashMacAddress(mac, salt);
}

/**
 * Deterministically anonymize a device serial number into a short pseudonymous token (`anon-<12 hex>`).
 */
export function hashSerial(serial: string, salt = DEFAULT_SCRUB_SALT): string {
  return sharedScrubber.hashSerial(serial, salt);
}

/**
 * Deterministically anonymize a Combustion Inc. 0x09C7 4-byte binary serial.
 */
export function scrubCombustionSerial(hex: string, salt = DEFAULT_SCRUB_SALT): string {
  return sharedScrubber.scrubCombustionSerial(hex, salt);
}

/**
 * Scrub MAC addresses, emails, IPv4 addresses, Bearer tokens, and Wi-Fi/API secrets from arbitrary text.
 */
export function scrubText(text: string, options: ScrubOptions = {}): string {
  return sharedScrubber.scrubText(text, options);
}

/**
 * Scrub a single CaptureSample (address, embedded MAC bytes, Combustion serial, description, localName).
 */
export function scrubSample(sample: CaptureSample, options: ScrubOptions = {}): CaptureSample {
  return sharedScrubber.scrubSample(sample, options);
}

/**
 * Scrub free-text fields in BundleMetadata (specifically `metadata.notes`).
 */
export function scrubMetadata(
  metadata: BundleMetadata,
  options: ScrubOptions = {},
): BundleMetadata {
  return sharedScrubber.scrubMetadata(metadata, options);
}

/**
 * Scrub PII from GATT tree descriptions and anonymize DIS Serial Number (0x2A25) sample values.
 */
export function scrubGattTree(
  gattTree: GattTreeDocument,
  options: ScrubOptions = {},
): GattTreeDocument {
  return sharedScrubber.scrubGattTree(gattTree, options);
}
