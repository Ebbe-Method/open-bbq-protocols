#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runChecks, type CheckResult } from './checks/index.js';
import { discoverBundleDirs, loadBundle } from './loader.js';

export interface BundleValidationReport {
  slug: string;
  ok: boolean;
  schemaErrors: string[];
  checks: CheckResult[];
}

export function validateFixturesDirectory(fixturesRoot: string): BundleValidationReport[] {
  const dirs = discoverBundleDirs(fixturesRoot);
  const reports: BundleValidationReport[] = [];

  for (const dir of dirs) {
    const loaded = loadBundle(dir, fixturesRoot);
    if (!loaded.bundle) {
      reports.push({
        slug: loaded.slug,
        ok: false,
        schemaErrors: loaded.schemaErrors,
        checks: [],
      });
      continue;
    }

    const checks = runChecks(loaded.bundle);
    const ok = loaded.schemaErrors.length === 0 && checks.every((c) => c.status !== 'fail');
    reports.push({
      slug: loaded.slug,
      ok,
      schemaErrors: loaded.schemaErrors,
      checks,
    });
  }

  return reports;
}

function main(): void {
  const targetArg = process.argv[2] ?? 'fixtures';
  const fixturesRoot = resolve(process.cwd(), targetArg);
  const reports = validateFixturesDirectory(fixturesRoot);

  if (reports.length === 0) {
    console.error(`No Golden Capture Bundles found under ${fixturesRoot}`);
    process.exit(1);
  }

  let failed = 0;
  for (const report of reports) {
    const badge = report.ok ? 'PASS' : 'FAIL';
    console.log(`[${badge}] ${report.slug}`);
    for (const err of report.schemaErrors) {
      console.error(`  - schema: ${err}`);
    }
    for (const check of report.checks) {
      const icon = check.status === 'pass' ? 'ok' : check.status === 'skip' ? 'skip' : 'FAIL';
      console.log(`  - ${check.checkId} (${icon}): ${check.summary}`);
      for (const err of check.errors) {
        console.error(`      ERROR: ${err}`);
      }
      for (const warn of check.warnings) {
        console.log(`      WARN: ${warn}`);
      }
    }
    if (!report.ok) failed++;
  }

  console.log(`\nValidated ${reports.length} bundle(s): ${reports.length - failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
