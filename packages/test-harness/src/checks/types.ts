import type { ProtocolRegistry } from '@open-bbq/protocols';
import type { GoldenBundle } from '../schema.js';

export type CheckStatus = 'pass' | 'fail' | 'skip';

export interface CheckResult {
  checkId: string;
  status: CheckStatus;
  summary: string;
  errors: string[];
  warnings: string[];
}

export interface CheckContext {
  bundle: GoldenBundle;
  registry: ProtocolRegistry;
}

export interface FixtureCheck {
  readonly id: string;
  readonly description: string;
  run(ctx: CheckContext): CheckResult;
}
