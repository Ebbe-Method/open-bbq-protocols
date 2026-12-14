import { defaultRegistry, type ProtocolRegistry } from '@open-bbq/protocols';
import type { GoldenBundle } from '../schema.js';
import { accuracyCheck } from './accuracy.js';
import { batterySentinelsCheck } from './battery-sentinels.js';
import { coverageCheck } from './coverage.js';
import { gradientCheck } from './gradient.js';
import { privacyPiiCheck } from './privacy-pii.js';
import type { CheckResult, FixtureCheck } from './types.js';

export * from './types.js';
export * from './accuracy.js';
export * from './gradient.js';
export * from './privacy-pii.js';
export * from './battery-sentinels.js';
export * from './coverage.js';

export const defaultChecks: readonly FixtureCheck[] = [
  privacyPiiCheck,
  coverageCheck,
  gradientCheck,
  batterySentinelsCheck,
  accuracyCheck,
];

export interface RunChecksOptions {
  registry?: ProtocolRegistry;
  checks?: readonly FixtureCheck[];
}

export function runChecks(bundle: GoldenBundle, options: RunChecksOptions = {}): CheckResult[] {
  const registry = options.registry ?? defaultRegistry;
  const checks = options.checks ?? defaultChecks;
  return checks.map((check) => check.run({ bundle, registry }));
}
