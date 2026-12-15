import type { CheckContext, CheckResult, FixtureCheck } from './types.js';

export const batterySentinelsCheck: FixtureCheck = {
  id: 'battery-sentinels',
  description:
    'Verifies that battery percentage reporting and unplugged/unmeasured or docked sentinel handling are tested.',

  run({ bundle }: CheckContext): CheckResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    const hasBatterySample = bundle.samples.some(
      (s) => typeof s.expected.batteryPct === 'number' && s.expected.batteryPct >= 0 && s.expected.batteryPct <= 100,
    );
    if (!hasBatterySample) {
      errors.push('No sample verifies batteryPct (0..100).');
    }

    const hasSentinelSample = bundle.samples.some(
      (s) =>
        s.stage === 'sentinel' ||
        (Array.isArray(s.expected.unmeasuredRoles) && s.expected.unmeasuredRoles.length > 0) ||
        s.expected.docked !== undefined,
    );
    if (!hasSentinelSample) {
      errors.push(
        'No sample tests unplugged/unmeasured sentinels, docked state, or stage="sentinel" edge cases.',
      );
    }

    return {
      checkId: 'battery-sentinels',
      status: errors.length === 0 ? 'pass' : 'fail',
      summary:
        errors.length === 0
          ? 'Battery reporting and sentinel/edge-case samples present.'
          : `${errors.length} battery/sentinel coverage issue(s).`,
      errors,
      warnings,
    };
  },
};
