/**
 * Runtime-agnostic privacy scrubber for BBQ probe captures.
 *
 * Zero Node-only imports: runs identically in browsers (Web Crypto),
 * Deno Edge Functions (Web Crypto), and Node (Web Crypto or pluggable `node:crypto`).
 */

import { bytesToHex, normalizeUuid } from './bytes.js';

export const DEFAULT_SCRUB_SALT = 'open-bbq-protocols-v1';

const BLE_DIS_SERIAL_NUMBER_UUID = '00002a25-0000-1000-8000-00805f9b34fb';

const MAC_RE =
  /\b([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2})\b/g;
const EXACT_MAC_RE = /^[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}$/;
const EXACT_ANON_SERIAL_RE = /^anon-[0-9a-f]{12}$/;
const COMPACT_HEX_MAC_RE = /^[0-9a-f]{12}$/;

function isAlreadyAnonSerialHex(hex: string): boolean {
  const lower = hex.trim().toLowerCase();
  if (lower.length !== 34 || !/^[0-9a-f]{34}$/.test(lower)) return false;
  let ascii = '';
  for (let i = 0; i < lower.length; i += 2) {
    ascii += String.fromCharCode(parseInt(lower.slice(i, i + 2), 16));
  }
  return EXACT_ANON_SERIAL_RE.test(ascii);
}
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const WIFI_SECRET_RE =
  /((?:ssid|psk|wifi_password|password|api[_-]?key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi;

/** Synchronous SHA-256 digest function returning 32 raw bytes. */
export type SyncSha256Fn = (input: string) => Uint8Array;

/** Asynchronous SHA-256 digest function returning 32 raw bytes. */
export type AsyncSha256Fn = (input: string) => Promise<Uint8Array>;

export interface ScrubberOptions {
  /** Per-session salt so hashed MACs/serials cannot be reversed across contributors. */
  salt?: string;
}

export interface AsyncScrubberOptions extends ScrubberOptions {
  /** Custom async SHA-256 digest function (defaults to Web Crypto `crypto.subtle.digest`). */
  sha256?: AsyncSha256Fn;
}

export interface ScrubbableFrame {
  protocol?: string;
  address: string;
  transport?: string;
  companyId?: string;
  rawHex?: string;
  statusHex?: string;
  localName?: string;
}

export interface ScrubbableSample<TFrame extends ScrubbableFrame = ScrubbableFrame> {
  description?: string;
  frame: TFrame;
}

export interface ScrubbableMetadata {
  notes?: string;
}

export interface ScrubbableGattCharacteristic {
  uuid: string;
  properties: string[];
  description?: string;
  sampleValueHex?: string;
}

export interface ScrubbableGattService {
  uuid: string;
  description?: string;
  characteristics: ScrubbableGattCharacteristic[];
}

export interface ScrubbableGattTree {
  schemaVersion: string;
  services: ScrubbableGattService[];
}

export interface SyncPrivacyScrubber {
  hashMacAddress(mac: string, salt?: string): string;
  hashSerial(serial: string, salt?: string): string;
  scrubCombustionSerial(hex: string, salt?: string): string;
  scrubText(text: string, options?: ScrubberOptions): string;
  scrubSample<TFrame extends ScrubbableFrame, TSample extends ScrubbableSample<TFrame>>(
    sample: TSample,
    options?: ScrubberOptions,
  ): TSample;
  scrubMetadata<TMetadata extends ScrubbableMetadata>(
    metadata: TMetadata,
    options?: ScrubberOptions,
  ): TMetadata;
  scrubGattTree<TTree extends ScrubbableGattTree>(
    gattTree: TTree,
    options?: ScrubberOptions,
  ): TTree;
}

export interface AsyncPrivacyScrubber {
  hashMacAddress(mac: string, salt?: string): Promise<string>;
  hashSerial(serial: string, salt?: string): Promise<string>;
  scrubCombustionSerial(hex: string, salt?: string): Promise<string>;
  scrubText(text: string, options?: ScrubberOptions): Promise<string>;
  scrubSample<TFrame extends ScrubbableFrame, TSample extends ScrubbableSample<TFrame>>(
    sample: TSample,
    options?: ScrubberOptions,
  ): Promise<TSample>;
  scrubMetadata<TMetadata extends ScrubbableMetadata>(
    metadata: TMetadata,
    options?: ScrubberOptions,
  ): Promise<TMetadata>;
  scrubGattTree<TTree extends ScrubbableGattTree>(
    gattTree: TTree,
    options?: ScrubberOptions,
  ): Promise<TTree>;
}

/**
 * Pure ES2022 UTF-8 string encoder (zero DOM `TextEncoder` or Node-only global dependency).
 */
function encodeUtf8(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let codePoint = input.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < input.length) {
      const low = input.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (codePoint < 0x80) {
      bytes.push(codePoint);
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint < 0x10000) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

interface SubtleCryptoLike {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
}

function getSubtleCrypto(): SubtleCryptoLike {
  const globalCrypto = (
    globalThis as unknown as { crypto?: { subtle?: SubtleCryptoLike } }
  ).crypto;
  if (!globalCrypto?.subtle || typeof globalCrypto.subtle.digest !== 'function') {
    throw new Error(
      'Web Crypto API (crypto.subtle.digest) is unavailable in this runtime; pass a custom sha256 function.',
    );
  }
  return globalCrypto.subtle;
}

/**
 * Runtime-agnostic Web Crypto SHA-256 implementation (works in browsers, Deno, and Node >= 18).
 */
export async function webCryptoSha256(input: string): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const data = encodeUtf8(input);
  const digest = await subtle.digest('SHA-256', data);
  return new Uint8Array(digest);
}

function formatMacFromDigest(digest: Uint8Array): string {
  if (digest.length < 6) {
    throw new Error('SHA-256 digest must contain at least 6 bytes.');
  }
  const b0 = (digest[0]! | 0x02) & 0xfe;
  const bytes = [b0, digest[1]!, digest[2]!, digest[3]!, digest[4]!, digest[5]!];
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

function formatSerialFromDigest(digest: Uint8Array): string {
  return `anon-${bytesToHex(digest).slice(0, 12)}`;
}

function applyNonMacTextRedactions(text: string): string {
  let out = text.replace(EMAIL_RE, '[redacted-email]');
  out = out.replace(IPV4_RE, '[redacted-ip]');
  out = out.replace(BEARER_RE, 'Bearer [redacted-token]');
  out = out.replace(WIFI_SECRET_RE, '$1[redacted]');
  return out;
}

function parseCombustionSerialSlice(
  hex: string,
): { lower: string; serialOffsetChars: number; origSerialHex: string } | null {
  const lower = hex.toLowerCase();
  const hasCompanyPrefix = lower.length >= 40 && lower.startsWith('c709');
  const serialOffsetChars = hasCompanyPrefix ? 6 : 2;
  const minChars = hasCompanyPrefix ? 40 : 36;
  if (lower.length < minChars) return null;
  const productTypeHex = lower.slice(serialOffsetChars - 2, serialOffsetChars);
  if (productTypeHex !== '01') return null;
  return {
    lower,
    serialOffsetChars,
    origSerialHex: lower.slice(serialOffsetChars, serialOffsetChars + 8),
  };
}

function isDisSerialCharacteristic(uuid: string): boolean {
  const normalized = normalizeUuid(uuid);
  return normalized === BLE_DIS_SERIAL_NUMBER_UUID || normalized === '2a25';
}

function isCombustionFrame(frame: ScrubbableFrame): boolean {
  return (
    frame.protocol?.toLowerCase() === 'combustion' ||
    frame.companyId?.toLowerCase() === '09c7'
  );
}

function isChefIqFrame(frame: ScrubbableFrame): boolean {
  const proto = frame.protocol?.toLowerCase();
  return (
    proto === 'chefiq' ||
    proto === 'chef_iq' ||
    proto === 'cq60' ||
    proto === 'chefiq_cq60' ||
    frame.companyId?.toLowerCase() === '05cd'
  );
}

function isInkbirdPassiveMfgFrame(frame: ScrubbableFrame): boolean {
  if (frame.transport !== 'ble_mfg') return false;
  const proto = frame.protocol?.toLowerCase();
  if (
    proto === 'inkbird_ibbq' ||
    proto === 'inkbird' ||
    proto === 'ibbq' ||
    proto === 'ibt-2x' ||
    proto === 'ibt-4xs' ||
    proto === 'ibt-6xs'
  ) {
    return true;
  }
  const name = frame.localName?.toLowerCase();
  return Boolean(
    name && (name.startsWith('ibbq') || name.startsWith('xbbq') || name.startsWith('ibt-')),
  );
}

function formatCompactHexAsMac(compactHex12: string): string {
  const upper = compactHex12.toUpperCase();
  return `${upper.slice(0, 2)}:${upper.slice(2, 4)}:${upper.slice(4, 6)}:${upper.slice(6, 8)}:${upper.slice(8, 10)}:${upper.slice(10, 12)}`;
}

function scrubEmbeddedMacAtOffset(
  hex: string,
  charOffset: number,
  hashMac: (mac: string) => string,
): string {
  const slice = hex.slice(charOffset, charOffset + 12);
  if (!COMPACT_HEX_MAC_RE.test(slice)) return hex;
  const hashedCompact = hashMac(formatCompactHexAsMac(slice)).replace(/:/g, '').toLowerCase();
  return hex.slice(0, charOffset) + hashedCompact + hex.slice(charOffset + 12);
}

async function scrubEmbeddedMacAtOffsetAsync(
  hex: string,
  charOffset: number,
  hashMac: (mac: string) => Promise<string>,
): Promise<string> {
  const slice = hex.slice(charOffset, charOffset + 12);
  if (!COMPACT_HEX_MAC_RE.test(slice)) return hex;
  const hashedCompact = (await hashMac(formatCompactHexAsMac(slice)))
    .replace(/:/g, '')
    .toLowerCase();
  return hex.slice(0, charOffset) + hashedCompact + hex.slice(charOffset + 12);
}

/**
 * Checks whether a MAC address is locally administered (bit 0x02 of first octet set).
 */
export function isScrubbedMacAddress(mac: string): boolean {
  const trimmed = mac.trim();
  if (!EXACT_MAC_RE.test(trimmed)) return false;
  const firstOctet = parseInt(trimmed.slice(0, 2), 16);
  return (firstOctet & 0x02) !== 0;
}

/**
 * Deterministically hash a hardware Bluetooth MAC address into a locally-administered
 * unicast MAC (`(b0 | 0x02) & 0xfe`) using a synchronous SHA-256 function.
 */
export function hashMacAddressWith(
  mac: string,
  sha256: SyncSha256Fn,
  salt = DEFAULT_SCRUB_SALT,
): string {
  const normalized = mac.trim().toUpperCase();
  return formatMacFromDigest(sha256(`${salt}:mac:${normalized}`));
}

/**
 * Deterministically anonymize a device serial number into `anon-<12 hex>` using a synchronous SHA-256 function.
 */
export function hashSerialWith(
  serial: string,
  sha256: SyncSha256Fn,
  salt = DEFAULT_SCRUB_SALT,
): string {
  return formatSerialFromDigest(sha256(`${salt}:serial:${serial.trim()}`));
}

/**
 * Deterministically anonymize a Combustion Inc. 0x09C7 4-byte binary serial
 * while preserving temperature bytes and cross-frame correlation.
 */
export function scrubCombustionSerialWith(
  hex: string,
  sha256: SyncSha256Fn,
  salt = DEFAULT_SCRUB_SALT,
): string {
  const parsed = parseCombustionSerialSlice(hex);
  if (!parsed) return hex.toLowerCase();
  const hashedSerialHex = bytesToHex(
    sha256(`${salt}:combustion-serial:${parsed.origSerialHex}`),
  ).slice(0, 8);
  return (
    parsed.lower.slice(0, parsed.serialOffsetChars) +
    hashedSerialHex +
    parsed.lower.slice(parsed.serialOffsetChars + 8)
  );
}

/**
 * Scrub MAC addresses, emails, IPv4 addresses, Bearer tokens, and Wi-Fi/API secrets synchronously.
 */
export function scrubTextWith(
  text: string,
  sha256: SyncSha256Fn,
  options: ScrubberOptions = {},
): string {
  const salt = options.salt ?? DEFAULT_SCRUB_SALT;
  const macScrubbed = text.replace(MAC_RE, (full) => hashMacAddressWith(full, sha256, salt));
  return applyNonMacTextRedactions(macScrubbed);
}

/**
 * Scrub a single capture sample synchronously.
 */
export function scrubSampleWith<
  TFrame extends ScrubbableFrame,
  TSample extends ScrubbableSample<TFrame>,
>(sample: TSample, sha256: SyncSha256Fn, options: ScrubberOptions = {}): TSample {
  const salt = options.salt ?? DEFAULT_SCRUB_SALT;
  const origMac = sample.frame.address.trim().toUpperCase();
  const origCompact = origMac.replace(/:/g, '').toLowerCase();
  const scrubbedMac = hashMacAddressWith(origMac, sha256, salt);
  const scrubbedCompact = scrubbedMac.replace(/:/g, '').toLowerCase();
  const combustion = isCombustionFrame(sample.frame);
  const chefiq = isChefIqFrame(sample.frame);
  const inkbirdPassive = isInkbirdPassiveMfgFrame(sample.frame);

  const replaceEmbeddedIdentifiers = (
    hex: string | undefined,
    isPrimaryRaw: boolean,
  ): string | undefined => {
    if (!hex) return undefined;
    let out = hex.toLowerCase();
    // Protocol-aware MAC anonymization (works even when frame.address is a macOS CoreBluetooth UUID)
    if (chefiq && out.length >= 16 && out.startsWith('03')) {
      out = scrubEmbeddedMacAtOffset(out, 4, (m) => hashMacAddressWith(m, sha256, salt));
    } else if (isPrimaryRaw && inkbirdPassive && out.length >= 24) {
      out = scrubEmbeddedMacAtOffset(out, 4, (m) => hashMacAddressWith(m, sha256, salt));
    }
    if (COMPACT_HEX_MAC_RE.test(origCompact) && out.includes(origCompact)) {
      out = out.split(origCompact).join(scrubbedCompact);
    }
    if (isPrimaryRaw && combustion) {
      out = scrubCombustionSerialWith(out, sha256, salt);
    }
    return out;
  };

  const nextFrame: TFrame = {
    ...sample.frame,
    address: scrubbedMac,
  };
  if (sample.frame.rawHex !== undefined) {
    nextFrame.rawHex = replaceEmbeddedIdentifiers(sample.frame.rawHex, true);
  }
  if (sample.frame.statusHex !== undefined) {
    nextFrame.statusHex = replaceEmbeddedIdentifiers(sample.frame.statusHex, false);
  }
  if (sample.frame.localName !== undefined) {
    nextFrame.localName = scrubTextWith(sample.frame.localName, sha256, options);
  }

  const nextSample: TSample = {
    ...sample,
    frame: nextFrame,
  };
  if (sample.description !== undefined) {
    nextSample.description = scrubTextWith(sample.description, sha256, options);
  }
  return nextSample;
}

/**
 * Scrub free-text fields in bundle metadata (specifically `metadata.notes`) synchronously.
 */
export function scrubMetadataWith<TMetadata extends ScrubbableMetadata>(
  metadata: TMetadata,
  sha256: SyncSha256Fn,
  options: ScrubberOptions = {},
): TMetadata {
  if (metadata.notes === undefined) {
    return { ...metadata };
  }
  return {
    ...metadata,
    notes: scrubTextWith(metadata.notes, sha256, options),
  };
}

/**
 * Scrub PII from GATT tree descriptions and anonymize DIS Serial Number (0x2A25) sample values.
 */
export function scrubGattTreeWith<TTree extends ScrubbableGattTree>(
  gattTree: TTree,
  sha256: SyncSha256Fn,
  options: ScrubberOptions = {},
): TTree {
  const salt = options.salt ?? DEFAULT_SCRUB_SALT;
  return {
    ...gattTree,
    services: gattTree.services.map((svc) => ({
      ...svc,
      ...(svc.description !== undefined
        ? { description: scrubTextWith(svc.description, sha256, options) }
        : {}),
      characteristics: svc.characteristics.map((ch) => {
        const nextChar: ScrubbableGattCharacteristic = {
          ...ch,
          properties: [...ch.properties],
        };
        if (ch.description !== undefined) {
          nextChar.description = scrubTextWith(ch.description, sha256, options);
        }
        if (
          ch.sampleValueHex !== undefined &&
          isDisSerialCharacteristic(ch.uuid) &&
          !isAlreadyAnonSerialHex(ch.sampleValueHex)
        ) {
          nextChar.sampleValueHex = bytesToHex(
            encodeUtf8(hashSerialWith(ch.sampleValueHex, sha256, salt)),
          );
        }
        return nextChar;
      }),
    })),
  };
}

/**
 * Create a bound synchronous privacy scrubber backed by a caller-supplied SHA-256 function
 * (e.g. `node:crypto` in Node CLI tools).
 */
export function createSyncScrubber(sha256: SyncSha256Fn): SyncPrivacyScrubber {
  return {
    hashMacAddress: (mac, salt = DEFAULT_SCRUB_SALT) => hashMacAddressWith(mac, sha256, salt),
    hashSerial: (serial, salt = DEFAULT_SCRUB_SALT) => hashSerialWith(serial, sha256, salt),
    scrubCombustionSerial: (hex, salt = DEFAULT_SCRUB_SALT) =>
      scrubCombustionSerialWith(hex, sha256, salt),
    scrubText: (text, options) => scrubTextWith(text, sha256, options),
    scrubSample: (sample, options) => scrubSampleWith(sample, sha256, options),
    scrubMetadata: (metadata, options) => scrubMetadataWith(metadata, sha256, options),
    scrubGattTree: (gattTree, options) => scrubGattTreeWith(gattTree, sha256, options),
  };
}

/**
 * Deterministically hash a hardware Bluetooth MAC address asynchronously
 * (defaults to Web Crypto `crypto.subtle.digest`).
 */
export async function hashMacAddressAsync(
  mac: string,
  options: AsyncScrubberOptions = {},
): Promise<string> {
  const salt = options.salt ?? DEFAULT_SCRUB_SALT;
  const sha256 = options.sha256 ?? webCryptoSha256;
  const normalized = mac.trim().toUpperCase();
  return formatMacFromDigest(await sha256(`${salt}:mac:${normalized}`));
}

/**
 * Deterministically anonymize a device serial number into `anon-<12 hex>` asynchronously
 * (defaults to Web Crypto `crypto.subtle.digest`).
 */
export async function hashSerialAsync(
  serial: string,
  options: AsyncScrubberOptions = {},
): Promise<string> {
  const salt = options.salt ?? DEFAULT_SCRUB_SALT;
  const sha256 = options.sha256 ?? webCryptoSha256;
  return formatSerialFromDigest(await sha256(`${salt}:serial:${serial.trim()}`));
}

/**
 * Deterministically anonymize a Combustion Inc. 0x09C7 4-byte binary serial asynchronously.
 */
export async function scrubCombustionSerialAsync(
  hex: string,
  options: AsyncScrubberOptions = {},
): Promise<string> {
  const parsed = parseCombustionSerialSlice(hex);
  if (!parsed) return hex.toLowerCase();
  const salt = options.salt ?? DEFAULT_SCRUB_SALT;
  const sha256 = options.sha256 ?? webCryptoSha256;
  const hashedSerialHex = bytesToHex(
    await sha256(`${salt}:combustion-serial:${parsed.origSerialHex}`),
  ).slice(0, 8);
  return (
    parsed.lower.slice(0, parsed.serialOffsetChars) +
    hashedSerialHex +
    parsed.lower.slice(parsed.serialOffsetChars + 8)
  );
}

/**
 * Scrub MAC addresses, emails, IPv4 addresses, Bearer tokens, and Wi-Fi/API secrets asynchronously.
 */
export async function scrubTextAsync(
  text: string,
  options: AsyncScrubberOptions = {},
): Promise<string> {
  const uniqueMacs = new Set<string>();
  MAC_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MAC_RE.exec(text)) !== null) {
    uniqueMacs.add(match[0]);
  }

  let macScrubbed = text;
  if (uniqueMacs.size > 0) {
    const entries = await Promise.all(
      Array.from(uniqueMacs, async (mac) => [mac, await hashMacAddressAsync(mac, options)] as const),
    );
    const replacements = new Map<string, string>(entries);
    macScrubbed = text.replace(MAC_RE, (full) => replacements.get(full) ?? full);
  }
  return applyNonMacTextRedactions(macScrubbed);
}

/**
 * Scrub a single capture sample asynchronously (defaults to Web Crypto SHA-256).
 */
export async function scrubSampleAsync<
  TFrame extends ScrubbableFrame,
  TSample extends ScrubbableSample<TFrame>,
>(sample: TSample, options: AsyncScrubberOptions = {}): Promise<TSample> {
  const origMac = sample.frame.address.trim().toUpperCase();
  const origCompact = origMac.replace(/:/g, '').toLowerCase();
  const scrubbedMac = await hashMacAddressAsync(origMac, options);
  const scrubbedCompact = scrubbedMac.replace(/:/g, '').toLowerCase();
  const combustion = isCombustionFrame(sample.frame);
  const chefiq = isChefIqFrame(sample.frame);
  const inkbirdPassive = isInkbirdPassiveMfgFrame(sample.frame);

  const replaceEmbeddedIdentifiers = async (
    hex: string | undefined,
    isPrimaryRaw: boolean,
  ): Promise<string | undefined> => {
    if (!hex) return undefined;
    let out = hex.toLowerCase();
    // Protocol-aware MAC anonymization (works even when frame.address is a macOS CoreBluetooth UUID)
    if (chefiq && out.length >= 16 && out.startsWith('03')) {
      out = await scrubEmbeddedMacAtOffsetAsync(out, 4, (m) => hashMacAddressAsync(m, options));
    } else if (isPrimaryRaw && inkbirdPassive && out.length >= 24) {
      out = await scrubEmbeddedMacAtOffsetAsync(out, 4, (m) => hashMacAddressAsync(m, options));
    }
    if (COMPACT_HEX_MAC_RE.test(origCompact) && out.includes(origCompact)) {
      out = out.split(origCompact).join(scrubbedCompact);
    }
    if (isPrimaryRaw && combustion) {
      out = await scrubCombustionSerialAsync(out, options);
    }
    return out;
  };

  const nextFrame: TFrame = {
    ...sample.frame,
    address: scrubbedMac,
  };
  if (sample.frame.rawHex !== undefined) {
    nextFrame.rawHex = await replaceEmbeddedIdentifiers(sample.frame.rawHex, true);
  }
  if (sample.frame.statusHex !== undefined) {
    nextFrame.statusHex = await replaceEmbeddedIdentifiers(sample.frame.statusHex, false);
  }
  if (sample.frame.localName !== undefined) {
    nextFrame.localName = await scrubTextAsync(sample.frame.localName, options);
  }

  const nextSample: TSample = {
    ...sample,
    frame: nextFrame,
  };
  if (sample.description !== undefined) {
    nextSample.description = await scrubTextAsync(sample.description, options);
  }
  return nextSample;
}

/**
 * Scrub free-text fields in bundle metadata (`metadata.notes`) asynchronously.
 */
export async function scrubMetadataAsync<TMetadata extends ScrubbableMetadata>(
  metadata: TMetadata,
  options: AsyncScrubberOptions = {},
): Promise<TMetadata> {
  if (metadata.notes === undefined) {
    return { ...metadata };
  }
  return {
    ...metadata,
    notes: await scrubTextAsync(metadata.notes, options),
  };
}

/**
 * Scrub PII from GATT tree descriptions and anonymize DIS Serial Number (0x2A25) sample values asynchronously.
 */
export async function scrubGattTreeAsync<TTree extends ScrubbableGattTree>(
  gattTree: TTree,
  options: AsyncScrubberOptions = {},
): Promise<TTree> {
  const services = await Promise.all(
    gattTree.services.map(async (svc) => {
      const characteristics = await Promise.all(
        svc.characteristics.map(async (ch) => {
          const nextChar: ScrubbableGattCharacteristic = {
            ...ch,
            properties: [...ch.properties],
          };
          if (ch.description !== undefined) {
            nextChar.description = await scrubTextAsync(ch.description, options);
          }
          if (
            ch.sampleValueHex !== undefined &&
            isDisSerialCharacteristic(ch.uuid) &&
            !isAlreadyAnonSerialHex(ch.sampleValueHex)
          ) {
            const anonSerial = await hashSerialAsync(ch.sampleValueHex, options);
            nextChar.sampleValueHex = bytesToHex(encodeUtf8(anonSerial));
          }
          return nextChar;
        }),
      );
      return {
        ...svc,
        ...(svc.description !== undefined
          ? { description: await scrubTextAsync(svc.description, options) }
          : {}),
        characteristics,
      };
    }),
  );
  return {
    ...gattTree,
    services,
  };
}

/**
 * Create a bound asynchronous privacy scrubber (defaults to Web Crypto SHA-256).
 */
export function createAsyncScrubber(sha256: AsyncSha256Fn = webCryptoSha256): AsyncPrivacyScrubber {
  return {
    hashMacAddress: (mac, salt = DEFAULT_SCRUB_SALT) =>
      hashMacAddressAsync(mac, { salt, sha256 }),
    hashSerial: (serial, salt = DEFAULT_SCRUB_SALT) =>
      hashSerialAsync(serial, { salt, sha256 }),
    scrubCombustionSerial: (hex, salt = DEFAULT_SCRUB_SALT) =>
      scrubCombustionSerialAsync(hex, { salt, sha256 }),
    scrubText: (text, options) => scrubTextAsync(text, { ...options, sha256 }),
    scrubSample: (sample, options) => scrubSampleAsync(sample, { ...options, sha256 }),
    scrubMetadata: (metadata, options) => scrubMetadataAsync(metadata, { ...options, sha256 }),
    scrubGattTree: (gattTree, options) => scrubGattTreeAsync(gattTree, { ...options, sha256 }),
  };
}
