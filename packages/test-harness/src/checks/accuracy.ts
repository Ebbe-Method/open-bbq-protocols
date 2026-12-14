import { cToF, type SensorRole } from '@open-bbq/protocols';
import type { CheckContext, CheckResult, FixtureCheck } from './types.js';

export const ACCURACY_TOLERANCE_F = 0.5;

export const accuracyCheck: FixtureCheck = {
  id: 'accuracy',
  description: `Replays samples.jsonl through @open-bbq/protocols and verifies every sensor within ±${ACCURACY_TOLERANCE_F}°F.`,

  run({ bundle, registry }: CheckContext): CheckResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const protocolId = bundle.metadata.protocol;

    // Track 1 (Device Scout) bundles may not have a decoder implemented yet.
    if (!protocolId || !registry.getById(protocolId)) {
      const sample0 = bundle.samples[0];
      if (!sample0 || !registry.resolve(sample0.frame)) {
        return {
          checkId: 'accuracy',
          status: 'skip',
          summary: 'No decoder registered yet (Track 1 Captured — Needs Decoder).',
          errors: [],
          warnings: [],
        };
      }
    }

    let checkedSensors = 0;
    let maxDeltaF = 0;

    for (let i = 0; i < bundle.samples.length; i++) {
      const sample = bundle.samples[i]!;
      const label = `sample[${i}] (${sample.stage})`;
      const decoded = registry.decode(sample.frame);

      const expectedSensors = sample.expected.sensors ?? {};
      const expectedEntries = Object.entries(expectedSensors) as Array<[SensorRole, number]>;
      const hasExpectedData =
        expectedEntries.length > 0 ||
        (sample.expected.batteryPct !== undefined && sample.expected.batteryPct !== null) ||
        sample.expected.docked !== undefined;

      if (!decoded) {
        if (hasExpectedData) {
          errors.push(`${label}: decoder returned null for frame with expected output`);
        }
        continue;
      }

      if (decoded.warnings && decoded.warnings.length > 0) {
        for (const w of decoded.warnings) {
          if (!warnings.includes(w)) warnings.push(w);
        }
      }

      const unit = sample.expected.unit ?? 'F';
      for (const [role, expectedVal] of expectedEntries) {
        const expectedF = unit === 'C' ? cToF(expectedVal) : expectedVal;
        const actual = decoded.sensors.find((s) => s.role === role);
        if (!actual) {
          errors.push(`${label}: missing expected sensor role "${role}"`);
          continue;
        }
        const deltaF = Math.abs(actual.tempF - expectedF);
        checkedSensors++;
        if (deltaF > maxDeltaF) maxDeltaF = deltaF;
        if (deltaF > ACCURACY_TOLERANCE_F) {
          errors.push(
            `${label} role "${role}": got ${actual.tempF}°F, expected ${expectedF.toFixed(1)}°F (Δ=${deltaF.toFixed(2)}°F > ±${ACCURACY_TOLERANCE_F}°F)`,
          );
        }
      }

      if (sample.expected.unmeasuredRoles) {
        for (const role of sample.expected.unmeasuredRoles) {
          const unexpected = decoded.sensors.find((s) => s.role === role);
          if (unexpected) {
            errors.push(
              `${label}: role "${role}" should be unmeasured/omitted, but decoded ${unexpected.tempF}°F`,
            );
          }
        }
      }

      if (sample.expected.batteryPct !== undefined && sample.expected.batteryPct !== null) {
        if (decoded.batteryPct !== sample.expected.batteryPct) {
          errors.push(
            `${label}: battery mismatch (got ${String(decoded.batteryPct)}, expected ${sample.expected.batteryPct})`,
          );
        }
      }

      if (sample.expected.docked !== undefined && decoded.docked !== sample.expected.docked) {
        errors.push(
          `${label}: docked mismatch (got ${String(decoded.docked)}, expected ${String(sample.expected.docked)})`,
        );
      }
    }

    return {
      checkId: 'accuracy',
      status: errors.length === 0 ? 'pass' : 'fail',
      summary:
        errors.length === 0
          ? `Verified ${checkedSensors} sensor readings across ${bundle.samples.length} samples (max Δ=${maxDeltaF.toFixed(2)}°F).`
          : `${errors.length} accuracy mismatch(es).`,
      errors,
      warnings,
    };
  },
};
