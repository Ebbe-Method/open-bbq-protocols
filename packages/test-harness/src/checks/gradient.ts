import { cToF } from '@open-bbq/protocols';
import type { CheckContext, CheckResult, FixtureCheck } from './types.js';

export const MIN_GRADIENT_SPREAD_F = 30;

export const gradientCheck: FixtureCheck = {
  id: 'gradient',
  description:
    'Requires a split-sensor thermal gradient sample (>=30°F spread) for multi-sensor probes to disambiguate sensor slots.',

  run({ bundle }: CheckContext): CheckResult {
    if (bundle.metadata.sensorCount <= 1) {
      return {
        checkId: 'gradient',
        status: 'pass',
        summary: 'Single-sensor device; split-sensor gradient not required.',
        errors: [],
        warnings: [],
      };
    }

    const gradientSamples = bundle.samples.filter((s) => s.stage === 'gradient');
    if (gradientSamples.length === 0) {
      return {
        checkId: 'gradient',
        status: 'fail',
        summary: 'Missing required "gradient" stage sample for multi-sensor device.',
        errors: [
          `Device declares sensorCount=${bundle.metadata.sensorCount} but has no stage="gradient" sample.`,
        ],
        warnings: [],
      };
    }

    let bestSpreadF = 0;
    let bestDistinctCount = 0;

    for (const sample of gradientSamples) {
      const unit = sample.expected.unit ?? 'F';
      const valsF = Object.values(sample.expected.sensors ?? {})
        .filter((v): v is number => typeof v === 'number')
        .map((v) => (unit === 'C' ? cToF(v) : v));
      if (valsF.length < 2) continue;
      const spreadF = Math.max(...valsF) - Math.min(...valsF);
      const distinct = new Set(valsF.map((v) => Math.round(v))).size;
      if (spreadF > bestSpreadF) bestSpreadF = spreadF;
      if (distinct > bestDistinctCount) bestDistinctCount = distinct;
    }

    const errors: string[] = [];
    if (bestSpreadF < MIN_GRADIENT_SPREAD_F) {
      errors.push(
        `Gradient sample thermal spread is ${bestSpreadF.toFixed(1)}°F, below required ${MIN_GRADIENT_SPREAD_F}°F.`,
      );
    }
    if (bestDistinctCount < 2) {
      errors.push('Gradient sample must have at least 2 distinct sensor temperatures.');
    }

    return {
      checkId: 'gradient',
      status: errors.length === 0 ? 'pass' : 'fail',
      summary:
        errors.length === 0
          ? `Split-sensor gradient verified (spread ${bestSpreadF.toFixed(1)}°F across ${bestDistinctCount} distinct readings).`
          : 'Split-sensor gradient check failed.',
      errors,
      warnings: [],
    };
  },
};
