import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  validateGattTree,
  validateMetadata,
  validateSample,
  type BundleMetadata,
  type CaptureSample,
  type GattTreeDocument,
  type GoldenBundle,
} from './schema.js';

export interface LoadedBundleResult {
  bundle: GoldenBundle | null;
  schemaErrors: string[];
  dirPath: string;
  slug: string;
}

export function discoverBundleDirs(fixturesRoot: string): string[] {
  if (!existsSync(fixturesRoot)) return [];
  const results: string[] = [];

  function walk(dir: string): void {
    const entries = readdirSync(dir).sort();
    if (entries.includes('metadata.json')) {
      results.push(dir);
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      }
    }
  }

  walk(fixturesRoot);
  return results;
}

export function loadBundle(dirPath: string, fixturesRoot?: string): LoadedBundleResult {
  const slug = fixturesRoot ? relative(fixturesRoot, dirPath).replace(/\\/g, '/') : dirPath;
  const schemaErrors: string[] = [];
  const rawFiles: Record<string, string> = {};

  const metaPath = join(dirPath, 'metadata.json');
  const samplesPath = join(dirPath, 'samples.jsonl');
  const notesPath = join(dirPath, 'notes.md');
  const gattPath = join(dirPath, 'gatt-tree.json');

  let metadata: BundleMetadata | null = null;
  if (!existsSync(metaPath)) {
    schemaErrors.push('Missing required metadata.json');
  } else {
    const raw = readFileSync(metaPath, 'utf8');
    rawFiles['metadata.json'] = raw;
    try {
      const parsed: unknown = JSON.parse(raw);
      const errs = validateMetadata(parsed);
      schemaErrors.push(...errs);
      if (errs.length === 0) metadata = parsed as BundleMetadata;
    } catch (err) {
      schemaErrors.push(`metadata.json is invalid JSON: ${(err as Error).message}`);
    }
  }

  let gattTree: GattTreeDocument | null = null;
  if (existsSync(gattPath)) {
    const raw = readFileSync(gattPath, 'utf8');
    rawFiles['gatt-tree.json'] = raw;
    try {
      const parsed: unknown = JSON.parse(raw);
      const errs = validateGattTree(parsed);
      schemaErrors.push(...errs);
      if (errs.length === 0) gattTree = parsed as GattTreeDocument;
    } catch (err) {
      schemaErrors.push(`gatt-tree.json is invalid JSON: ${(err as Error).message}`);
    }
  }

  const samples: CaptureSample[] = [];
  if (!existsSync(samplesPath)) {
    schemaErrors.push('Missing required samples.jsonl');
  } else {
    const raw = readFileSync(samplesPath, 'utf8');
    rawFiles['samples.jsonl'] = raw;
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) {
      schemaErrors.push('samples.jsonl must contain at least one sample line');
    }
    for (let i = 0; i < lines.length; i++) {
      try {
        const parsed: unknown = JSON.parse(lines[i]!);
        const errs = validateSample(parsed, i);
        schemaErrors.push(...errs);
        if (errs.length === 0) samples.push(parsed as CaptureSample);
      } catch (err) {
        schemaErrors.push(`samples.jsonl:${i + 1} invalid JSON: ${(err as Error).message}`);
      }
    }
  }

  let notesMarkdown = '';
  if (!existsSync(notesPath)) {
    schemaErrors.push('Missing required notes.md');
  } else {
    notesMarkdown = readFileSync(notesPath, 'utf8');
    rawFiles['notes.md'] = notesMarkdown;
    if (notesMarkdown.trim().length < 20) {
      schemaErrors.push('notes.md must contain meaningful device/capture notes (>= 20 chars)');
    }
  }

  if (!metadata || schemaErrors.length > 0) {
    return { bundle: null, schemaErrors, dirPath, slug };
  }

  return {
    bundle: {
      slug,
      dirPath,
      metadata,
      gattTree,
      samples,
      notesMarkdown,
      rawFiles,
    },
    schemaErrors,
    dirPath,
    slug,
  };
}
