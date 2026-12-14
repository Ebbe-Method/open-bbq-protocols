import type { CheckContext, CheckResult, FixtureCheck } from './types.js';

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/;
const SECRET_RE = /(?:wifi_password|psk|ssid|bearer\s+[A-Za-z0-9_-]{16,}|api[_-]?key\s*[:=])/i;
const MAC_RE = /\b([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2})\b/g;

/**
 * Checks whether a MAC address is locally administered (bit 1 of the first octet set:
 * x2, x6, xA, xE), which is what @open-bbq/capture-cli's privacy scrubber emits.
 */
export function isScrubbedMac(mac: string): boolean {
  const firstOctet = parseInt(mac.slice(0, 2), 16);
  return (firstOctet & 0x02) !== 0;
}

export const privacyPiiCheck: FixtureCheck = {
  id: 'privacy-pii',
  description:
    'Ensures zero unredacted PII (emails, private IPs, Wi-Fi secrets, or non-anonymized hardware MACs) in fixture files.',

  run({ bundle }: CheckContext): CheckResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    for (const [filename, content] of Object.entries(bundle.rawFiles)) {
      if (EMAIL_RE.test(content)) {
        errors.push(`${filename}: contains an unredacted email address`);
      }
      if (SECRET_RE.test(content)) {
        errors.push(`${filename}: contains potential Wi-Fi or credential secret`);
      }
      if (IPV4_RE.test(content)) {
        errors.push(`${filename}: contains a literal IPv4 address`);
      }

      let match: RegExpExecArray | null;
      MAC_RE.lastIndex = 0;
      const badMacs = new Set<string>();
      while ((match = MAC_RE.exec(content)) !== null) {
        const mac = match[0].toUpperCase();
        if (!isScrubbedMac(mac)) {
          badMacs.add(mac);
        }
      }
      for (const mac of badMacs) {
        errors.push(
          `${filename}: MAC "${mac}" is not locally-administered/scrubbed (first octet must have bit 0x02 set, e.g. 02:xx:... via bbq-capture scrubber)`,
        );
      }
    }

    return {
      checkId: 'privacy-pii',
      status: errors.length === 0 ? 'pass' : 'fail',
      summary:
        errors.length === 0
          ? 'Zero unredacted PII or raw hardware MACs detected.'
          : `${errors.length} privacy violation(s) found.`,
      errors,
      warnings,
    };
  },
};
