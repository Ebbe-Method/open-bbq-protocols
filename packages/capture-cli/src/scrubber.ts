import { createHash } from 'node:crypto';
import type { CaptureSample } from '@open-bbq/test-harness';

const MAC_RE = /\b([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2})\b/g;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const WIFI_SECRET_RE = /((?:ssid|psk|wifi_password|password|api[_-]?key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi;

export interface ScrubOptions {
  /** Per-session salt so hashed MACs/serials cannot be reversed across contributors. */
  salt?: string;
}

/**
 * Deterministically hash a hardware Bluetooth MAC address into a locally-administered
 * unicast MAC (`02:xx:xx:xx:xx:xx`, bit 0x02 set, bit 0x01 cleared) so multi-frame
 * correlation is preserved while the real hardware MAC is never published.
 */
export function hashMacAddress(mac: string, salt = 'open-bbq-protocols-v1'): string {
  const normalized = mac.trim().toUpperCase();
  const digest = createHash('sha256').update(`${salt}:mac:${normalized}`).digest();
  const b0 = (digest[0]! | 0x02) & 0xfe;
  const bytes = [b0, digest[1]!, digest[2]!, digest[3]!, digest[4]!, digest[5]!];
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

/**
 * Deterministically anonymize a device serial number into a short pseudonymous token.
 */
export function hashSerial(serial: string, salt = 'open-bbq-protocols-v1'): string {
  const digest = createHash('sha256')
    .update(`${salt}:serial:${serial.trim()}`)
    .digest('hex')
    .slice(0, 12);
  return `anon-${digest}`;
}

/**
 * Scrub MAC addresses, emails, IPv4 addresses, Bearer tokens, and Wi-Fi secrets from arbitrary text.
 */
export function scrubText(text: string, options: ScrubOptions = {}): string {
  const salt = options.salt ?? 'open-bbq-protocols-v1';
  let out = text.replace(MAC_RE, (full) => hashMacAddress(full, salt));
  out = out.replace(EMAIL_RE, '[redacted-email]');
  out = out.replace(IPV4_RE, '[redacted-ip]');
  out = out.replace(BEARER_RE, 'Bearer [redacted-token]');
  out = out.replace(WIFI_SECRET_RE, '$1[redacted]');
  return out;
}

/**
 * Scrub a single CaptureSample (hashes frame.address, replaces embedded MAC bytes inside
 * rawHex/statusHex if the original address appears verbatim, and scrubs description text).
 */
export function scrubSample(sample: CaptureSample, options: ScrubOptions = {}): CaptureSample {
  const salt = options.salt ?? 'open-bbq-protocols-v1';
  const origMac = sample.frame.address.toUpperCase();
  const origCompact = origMac.replace(/:/g, '').toLowerCase();
  const scrubbedMac = hashMacAddress(origMac, salt);
  const scrubbedCompact = scrubbedMac.replace(/:/g, '').toLowerCase();

  const replaceEmbeddedMac = (hex?: string): string | undefined => {
    if (!hex) return undefined;
    const lower = hex.toLowerCase();
    if (origCompact.length === 12 && lower.includes(origCompact)) {
      return lower.split(origCompact).join(scrubbedCompact);
    }
    return lower;
  };

  return {
    ...sample,
    description: sample.description ? scrubText(sample.description, options) : undefined,
    frame: {
      ...sample.frame,
      address: scrubbedMac,
      rawHex: replaceEmbeddedMac(sample.frame.rawHex),
      statusHex: replaceEmbeddedMac(sample.frame.statusHex),
      localName: sample.frame.localName ? scrubText(sample.frame.localName, options) : undefined,
    },
  };
}
