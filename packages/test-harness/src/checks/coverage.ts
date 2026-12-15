import { cToF } from '@open-bbq/protocols';
import type { CheckContext, CheckResult, FixtureCheck } from './types.js';

export const MIN_TEMP_SPAN_F = 100;

export const coverageCheck: FixtureCheck = {
  id: 'coverage',
  description:
    'Checks multi-point bench stage coverage (low ice-bath, ambient baseline, high kettle/oven, and >=100°F span).',

  run({ bundle }: CheckContext): CheckResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    const stages = new Set(bundle.samples.map((s) => s.stage));
    if (!stages.has('baseline')) {
      errors.push('Missing "baseline" (~68-75°F) bench stage sample.');
    }
    if (!stages.has('ice-bath')) {
      errors.push('Missing "ice-bath" (~32-36°F) bench stage sample.');
    }
    if (!stages.has('kettle-ramp') && !stages.has('oven')) {
      errors.push('Missing high-temperature stage ("kettle-ramp" or "oven").');
    }

    const allTempsF: number[] = [];
    for (const s of bundle.samples) {
      const unit = s.expected.unit ?? 'F';
      for (const v of Object.values(s.expected.sensors ?? {})) {
        if (typeof v === 'number') {
          allTempsF.push(unit === 'C' ? cToF(v) : v);
        }
      }
    }

    if (allTempsF.length < 2) {
      errors.push('Bundle must contain at least 2 temperature readings across samples.');
    } else {
      const minF = Math.min(...allTempsF);
      const maxF = Math.max(...allTempsF);
      const spanF = maxF - minF;
      if (spanF < MIN_TEMP_SPAN_F) {
        errors.push(
          `Temperature span is ${spanF.toFixed(1)}°F (${minF.toFixed(1)}°F..${maxF.toFixed(1)}°F), below required ${MIN_TEMP_SPAN_F}°F.`,
        );
      }
    }

    if (
      (bundle.metadata.protocolClass === 'B' || bundle.metadata.protocolClass === 'C') &&
      !bundle.gattTree
    ) {
      errors.push(
        `Protocol Class ${bundle.metadata.protocolClass} device requires gatt-tree.json in its Golden Capture Bundle.`,
      );
    }

    if (!stages.has('unlit-grill-rf')) {
      warnings.push('No "unlit-grill-rf" RF attenuation sample recorded yet.');
    }

    return {
      checkId: 'coverage',
      status: errors.length === 0 ? 'pass' : 'fail',
      summary:
        errors.length === 0
          ? `Covered ${stages.size} stages across ${bundle.samples.length} samples.`
          : `${errors.length} coverage gap(s).`,
      errors,
      warnings,
    };
  },
};
