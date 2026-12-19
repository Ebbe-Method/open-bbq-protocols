#!/usr/bin/env node
/**
 * Deterministic release artifact builder for `@open-bbq/protocols`.
 *
 * Produces inside `--out-dir` (default: `release-artifacts`):
 *   - `open-bbq-protocols-<version>.tgz`  (npm tarball from `npm pack`)
 *   - `open-bbq-protocols-<version>.mjs`  (zero-dep single-file ESM bundle for Deno / browsers / Node)
 *   - `open-bbq-protocols-<version>.d.ts` (matching single-file TypeScript declarations)
 *   - `SHA256SUMS.txt`                    (sorted SHA-256 checksums for all artifacts)
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const PROTOCOLS_DIR = join(REPO_ROOT, 'packages', 'protocols');
const BBQ_SCOUT_SOURCE = join(REPO_ROOT, 'tools', 'bbq-scout', 'bbq_scout.py');

function parseArgs(argv) {
  let outDir = join(REPO_ROOT, 'release-artifacts');
  let verifyVersion = null;
  let skipBuild = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const next = argv[++i];
      if (!next) throw new Error('--out-dir requires a path');
      outDir = resolve(process.cwd(), next);
    } else if (arg === '--verify-version') {
      const next = argv[++i];
      if (!next) throw new Error('--verify-version requires a version or tag');
      verifyVersion = next.replace(/^v/, '');
    } else if (arg === '--skip-build') {
      skipBuild = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { outDir, verifyVersion, skipBuild };
}

function collectDtsFiles(entryPath, visited = new Set(), ordered = []) {
  const absPath = resolve(entryPath);
  if (visited.has(absPath)) return ordered;
  visited.add(absPath);

  const sourceText = readFileSync(absPath, 'utf8');
  const sourceFile = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.ES2022, true);

  let hasNonReexportStatements = false;
  for (const stmt of sourceFile.statements) {
    if (
      ts.isExportDeclaration(stmt) &&
      !stmt.exportClause &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith('.')) {
        throw new Error(`Unexpected external re-export "${spec}" in ${absPath}`);
      }
      const target = resolve(dirname(absPath), spec.replace(/\.js$/, '.d.ts'));
      collectDtsFiles(target, visited, ordered);
    } else {
      hasNonReexportStatements = true;
    }
  }

  if (hasNonReexportStatements) {
    ordered.push(absPath);
  }
  return ordered;
}

function stripRelativeImportsFromDts(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.ES2022, true);
  const rangesToRemove = [];

  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith('.')) {
        throw new Error(`Unexpected external import "${spec}" in ${filePath}`);
      }
      rangesToRemove.push([stmt.getFullStart(), stmt.getEnd()]);
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith('.')) {
        throw new Error(`Unexpected external export "${spec}" in ${filePath}`);
      }
      rangesToRemove.push([stmt.getFullStart(), stmt.getEnd()]);
    }
  }

  let output = text;
  for (const [start, end] of rangesToRemove.sort((a, b) => b[0] - a[0])) {
    output = output.slice(0, start) + output.slice(end);
  }

  return output
    .replace(/^\/\/# sourceMappingURL=.*$/gm, '')
    .trim();
}

function verifyDtsTypechecks(dtsPath) {
  const program = ts.createProgram([dtsPath], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    lib: ['lib.es2022.d.ts'],
    types: [],
    typeRoots: [],
    strict: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: false,
  });

  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length > 0) {
    const formatted = diagnostics
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
      .join('\n');
    throw new Error(`Bundled declaration file failed typecheck:\n${formatted}`);
  }
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

async function main() {
  const { outDir, verifyVersion, skipBuild } = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(join(PROTOCOLS_DIR, 'package.json'), 'utf8'));
  const version = pkg.version;

  if (typeof version !== 'string' || version.trim().length === 0) {
    throw new Error('packages/protocols/package.json is missing a valid version');
  }
  if (verifyVersion && verifyVersion !== version) {
    throw new Error(
      `Version mismatch: expected "${verifyVersion}", but packages/protocols/package.json has "${version}"`,
    );
  }

  if (!skipBuild) {
    execFileSync('npm', ['-w', '@open-bbq/protocols', 'run', 'build'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const baseName = `open-bbq-protocols-${version}`;
  const mjsName = `${baseName}.mjs`;
  const dtsName = `${baseName}.d.ts`;
  const tgzName = `${baseName}.tgz`;

  const mjsPath = join(outDir, mjsName);
  const dtsPath = join(outDir, dtsName);
  const tgzPath = join(outDir, tgzName);

  // 1. Build zero-dependency single-file ESM bundle (Deno / Supabase Edge Functions / Browser / Node)
  await esbuild({
    entryPoints: [join(PROTOCOLS_DIR, 'dist', 'index.js')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    outfile: mjsPath,
    banner: {
      js: [
        `// @open-bbq/protocols v${version} — zero-dependency ESM bundle (MIT License)`,
        '// https://github.com/Ebbe-Method/open-bbq-protocols',
      ].join('\n'),
    },
  });

  const mjsContent = readFileSync(mjsPath, 'utf8');
  if (/from\s+['"]node:/.test(mjsContent) || /\bBuffer\b/.test(mjsContent) || /\bprocess\./.test(mjsContent)) {
    throw new Error(`${mjsName} contains forbidden Node-only API references`);
  }
  if (/^\s*import\s/m.test(mjsContent)) {
    throw new Error(`${mjsName} must be zero-dependency with no external import statements`);
  }

  // Verify the single-file ESM bundle imports and decodes cleanly at runtime
  const bundleModule = await import(`${pathToFileURL(mjsPath).href}?t=${Date.now()}`);
  const sample = bundleModule.decodeDeviceFrame({
    protocol: 'chefiq',
    address: 'F2:FD:DD:B5:A1:B1',
    transport: 'ble_mfg',
    companyId: '05cd',
    rawHex: '0150ed00e200e200e300e400e400ed003916',
    battery: 82,
  });
  if (!sample || sample.sensors.length !== 4 || bundleModule.brandLabelForProtocol('chefiq') !== 'Chef iQ') {
    throw new Error(`${mjsName} failed runtime decode self-test`);
  }
  const hashedMac = await bundleModule.hashMacAddressAsync('00:1A:2B:3C:4D:5E');
  if (
    !bundleModule.isScrubbedMacAddress(hashedMac) ||
    !Array.isArray(bundleModule.KNOWN_BLE_DISCOVERY_PROFILES) ||
    bundleModule.KNOWN_BLE_DISCOVERY_PROFILES.length < 7
  ) {
    throw new Error(`${mjsName} failed scrubber/discovery self-test`);
  }

  // 2. Build matching single-file TypeScript declarations
  const dtsFiles = collectDtsFiles(join(PROTOCOLS_DIR, 'dist', 'index.d.ts'));
  const dtsHeader = [
    `// @open-bbq/protocols v${version} — TypeScript declarations (MIT License)`,
    '// https://github.com/Ebbe-Method/open-bbq-protocols',
  ].join('\n');
  const dtsBody = dtsFiles.map(stripRelativeImportsFromDts).filter(Boolean).join('\n\n');
  const dtsOutput = `${dtsHeader}\n\n${dtsBody}\n`;
  writeFileSync(dtsPath, dtsOutput, 'utf8');

  if (/^\s*import\s/m.test(dtsOutput)) {
    throw new Error(`${dtsName} must be self-contained with no import statements`);
  }
  verifyDtsTypechecks(dtsPath);

  // 3. Pack deterministic npm tarball
  const packOutput = execFileSync(
    'npm',
    ['pack', '--pack-destination', outDir, '--json'],
    { cwd: PROTOCOLS_DIR, encoding: 'utf8' },
  );
  const packMeta = JSON.parse(packOutput);
  const packEntry = Array.isArray(packMeta)
    ? packMeta[0]
    : typeof packMeta?.filename === 'string'
      ? packMeta
      : Object.values(packMeta ?? {})[0];
  const packedFilename = packEntry?.filename;
  if (!packedFilename) {
    throw new Error(`npm pack did not report an output filename: ${packOutput}`);
  }
  const packedPath = join(outDir, packedFilename);
  if (packedPath !== tgzPath) {
    renameSync(packedPath, tgzPath);
  }

  // 4. Copy standalone bbq_scout.py helper alongside protocol artifacts
  const scoutName = 'bbq_scout.py';
  copyFileSync(BBQ_SCOUT_SOURCE, join(outDir, scoutName));

  // 5. Write deterministic SHA256SUMS.txt
  const artifactNames = [dtsName, mjsName, tgzName, scoutName].sort();
  const checksumLines = artifactNames.map((name) => `${sha256File(join(outDir, name))}  ${name}`);
  writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`, 'utf8');

  console.log(`Built @open-bbq/protocols v${version} release artifacts in ${outDir}:`);
  for (const line of checksumLines) {
    console.log(`  ${line}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
