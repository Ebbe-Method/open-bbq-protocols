#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  FIXTURE_SCHEMA_VERSION,
  type BenchStage,
  type BundleMetadata,
  type CaptureSample,
  type GattTreeDocument,
  type ProtocolClass,
} from '@open-bbq/test-harness';
import { scrubGattTree, scrubMetadata, scrubSample, scrubText } from './scrubber.js';
import { parseUsbCaptureStream } from './serial.js';
import { RETURN_SAFE_STAGES } from './stages.js';

export const DEFAULT_PROBE_CONTRIBUTE_URL = 'https://api.braai.ai/functions/v1/probe-contribute';

export interface WriteBundleInput {
  outDir: string;
  metadata: BundleMetadata;
  samples: CaptureSample[];
  notesMarkdown: string;
  gattTree?: GattTreeDocument | null;
  salt?: string;
}

export interface ScrubbedBundleOutput {
  metadata: BundleMetadata;
  samples: CaptureSample[];
  notesMarkdown: string;
  gattTree: GattTreeDocument | null;
}

export interface ProbeContributePayload {
  schemaVersion: typeof FIXTURE_SCHEMA_VERSION;
  brand: string;
  model: string;
  kind: BundleMetadata['kind'];
  protocolClass: ProtocolClass;
  sensorCount: number;
  singleSlotGatt: boolean;
  captureMethod: string;
  metadata: BundleMetadata;
  gattTree: GattTreeDocument | null;
  samples: CaptureSample[];
  notes: string;
  honeypot: string;
}

export interface SubmitCaptureResult {
  ok: boolean;
  status: number;
  receiptCode?: string;
  githubIssueUrl?: string;
  error?: string;
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export function writeScrubbedBundle(opts: WriteBundleInput): ScrubbedBundleOutput {
  mkdirSync(opts.outDir, { recursive: true });
  const scrubOpts = { salt: opts.salt };
  const scrubbedMetadata = scrubMetadata(opts.metadata, scrubOpts);
  const scrubbedSamples = opts.samples.map((s) => scrubSample(s, scrubOpts));
  const scrubbedNotes = scrubText(opts.notesMarkdown, scrubOpts);
  const scrubbedGattTree = opts.gattTree ? scrubGattTree(opts.gattTree, scrubOpts) : null;

  writeFileSync(
    join(opts.outDir, 'metadata.json'),
    `${JSON.stringify(scrubbedMetadata, null, 2)}\n`,
    'utf8',
  );
  if (scrubbedGattTree) {
    writeFileSync(
      join(opts.outDir, 'gatt-tree.json'),
      `${JSON.stringify(scrubbedGattTree, null, 2)}\n`,
      'utf8',
    );
  }
  writeFileSync(
    join(opts.outDir, 'samples.jsonl'),
    `${scrubbedSamples.map((s) => JSON.stringify(s)).join('\n')}\n`,
    'utf8',
  );
  writeFileSync(join(opts.outDir, 'notes.md'), `${scrubbedNotes.trimEnd()}\n`, 'utf8');

  return {
    metadata: scrubbedMetadata,
    samples: scrubbedSamples,
    notesMarkdown: scrubbedNotes,
    gattTree: scrubbedGattTree,
  };
}

export function buildProbeContributePayload(opts: {
  metadata: BundleMetadata;
  samples: CaptureSample[];
  notesMarkdown: string;
  gattTree?: GattTreeDocument | null;
  captureMethod?: string;
  salt?: string;
}): ProbeContributePayload {
  const scrubOpts = { salt: opts.salt };
  const scrubbedMetadata = scrubMetadata(opts.metadata, scrubOpts);
  const scrubbedSamples = opts.samples.map((s) => scrubSample(s, scrubOpts));
  const scrubbedNotes = scrubText(opts.notesMarkdown, scrubOpts);
  const scrubbedGattTree = opts.gattTree ? scrubGattTree(opts.gattTree, scrubOpts) : null;

  return {
    schemaVersion: FIXTURE_SCHEMA_VERSION,
    brand: scrubbedMetadata.brand,
    model: scrubbedMetadata.model,
    kind: scrubbedMetadata.kind,
    protocolClass: scrubbedMetadata.protocolClass,
    sensorCount: scrubbedMetadata.sensorCount,
    singleSlotGatt: scrubbedMetadata.singleSlotGatt,
    captureMethod: opts.captureMethod ?? 'capture-cli',
    metadata: scrubbedMetadata,
    gattTree: scrubbedGattTree,
    samples: scrubbedSamples,
    notes: scrubbedNotes,
    honeypot: '',
  };
}

export async function submitScrubbedCapture(
  submitUrl: string,
  payload: ProbeContributePayload,
  fetchFn: FetchLike = fetch as unknown as FetchLike,
): Promise<SubmitCaptureResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(submitUrl);
  } catch {
    return { ok: false, status: 0, error: `Invalid submit URL: ${submitUrl}` };
  }
  const isLocalHttp =
    parsedUrl.protocol === 'http:' &&
    (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1');
  if (parsedUrl.protocol !== 'https:' && !isLocalHttp) {
    return {
      ok: false,
      status: 0,
      error: `Refusing to submit over insecure protocol "${parsedUrl.protocol}". Use https://.`,
    };
  }

  const response = await fetchFn(parsedUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const bodyText = await response.text();
  let parsedBody: Record<string, unknown> | null = null;
  try {
    parsedBody = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null;
  } catch {
    parsedBody = null;
  }

  if (!response.ok) {
    const errMsg =
      (typeof parsedBody?.error === 'string' && parsedBody.error) ||
      (typeof parsedBody?.message === 'string' && parsedBody.message) ||
      `HTTP ${response.status}`;
    return { ok: false, status: response.status, error: errMsg };
  }

  return {
    ok: true,
    status: response.status,
    ...(typeof parsedBody?.receiptCode === 'string' ? { receiptCode: parsedBody.receiptCode } : {}),
    ...(typeof parsedBody?.githubIssueUrl === 'string'
      ? { githubIssueUrl: parsedBody.githubIssueUrl }
      : {}),
  };
}

function parseSensorInputs(raw: string): Record<string, number> {
  const sensors: Record<string, number> = {};
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [role, valStr] = trimmed.split('=').map((s) => s.trim());
    const num = Number(valStr);
    if (role && Number.isFinite(num)) {
      sensors[role] = num;
    }
  }
  return sensors;
}

function loadOptionalGattTree(pathStr?: string): GattTreeDocument | null {
  if (!pathStr) return null;
  const parsed = JSON.parse(readFileSync(resolve(pathStr), 'utf8')) as GattTreeDocument;
  return parsed;
}

async function runGuidedCapture(opts: {
  serialLogPath?: string;
  gattTreePath?: string;
  outRoot?: string;
  submitUrl?: string;
}): Promise<void> {
  const rl = createInterface({ input, output });
  try {
    console.log('\n=== Open BBQ Protocols — Return-Safe 6-Stage Capture CLI ===');
    console.log('Rules: NO smoke, NO food, NO grease. Keep wireless probe tips under 195°F (90°C).\n');

    const brand = (await rl.question('Brand (e.g. MEATER, Chef iQ, ThermoPro): ')).trim();
    const model = (await rl.question('Model (e.g. MEATER 2 Plus, CQ60): ')).trim();
    const protocolClassRaw = (await rl.question('Protocol class [A=Passive / B=Open GATT / C=Auth GATT] (A): '))
      .trim()
      .toUpperCase();
    const protocolClass: ProtocolClass =
      protocolClassRaw === 'B' || protocolClassRaw === 'C' ? protocolClassRaw : 'A';
    const sensorCount = Math.max(1, parseInt((await rl.question('Sensor count (e.g. 2, 4, 6, 8): ')).trim(), 10) || 1);
    const singleSlot = (await rl.question('Single-slot GATT contention with vendor app? [y/N]: '))
      .trim()
      .toLowerCase()
      .startsWith('y');
    const fwRev = (await rl.question('Firmware revision (optional): ')).trim() || undefined;
    const fccId = (await rl.question('FCC ID (optional): ')).trim() || undefined;
    const metaNotes = (await rl.question('Notes (optional, PII will be scrubbed): ')).trim() || undefined;

    const serialEvents = opts.serialLogPath
      ? parseUsbCaptureStream(readFileSync(resolve(opts.serialLogPath), 'utf8'))
      : [];
    if (opts.serialLogPath) {
      console.log(`Loaded ${serialEvents.length} BBQ_CAPTURE_V1 frame(s) from ${opts.serialLogPath}.\n`);
    }

    const gattTree = loadOptionalGattTree(opts.gattTreePath);

    const samples: CaptureSample[] = [];
    for (let i = 0; i < RETURN_SAFE_STAGES.length; i++) {
      const guide = RETURN_SAFE_STAGES[i]!;
      console.log(`\n--- Stage ${guide.number}/6: ${guide.title} ---`);
      console.log(`Target: ${guide.targetTemp}`);
      console.log(`Equipment: ${guide.equipment}`);
      console.log(`Safety: ${guide.safetyNote}`);
      console.log(`Proves: ${guide.whatItProves}`);

      const defaultEvent = serialEvents[i];
      const rawHex = (
        await rl.question(
          `Raw payload hex${defaultEvent?.frame.rawHex ? ` [${defaultEvent.frame.rawHex}]` : ' (blank to skip stage)'}: `,
        )
      ).trim() || defaultEvent?.frame.rawHex;

      if (!rawHex) {
        console.log('Skipping stage.');
        continue;
      }

      const address = (
        await rl.question(
          `Device MAC${defaultEvent?.frame.address ? ` [${defaultEvent.frame.address}]` : ' (will be scrubbed)'}: `,
        )
      ).trim() || defaultEvent?.frame.address || '02:00:00:00:00:01';

      const sensorsStr = await rl.question(
        'Expected sensor temps in °F (comma-separated role=tempF, e.g. tip=72.5,ambient=73.0): ',
      );
      const battStr = (await rl.question('Expected battery % (optional, 0-100): ')).trim();
      const batteryPct = battStr.length > 0 && Number.isFinite(Number(battStr)) ? Number(battStr) : undefined;
      const unmeasuredStr = (
        await rl.question('Unmeasured/unplugged roles (optional comma-separated, e.g. probe3,probe4): ')
      ).trim();
      const unmeasuredRoles = unmeasuredStr
        ? (unmeasuredStr
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean) as CaptureSample['expected']['unmeasuredRoles'])
        : undefined;
      const dockedStr = (await rl.question('Docked state? [true/false/blank]: ')).trim().toLowerCase();
      const docked = dockedStr === 'true' ? true : dockedStr === 'false' ? false : undefined;

      const resolvedFrame = defaultEvent
        ? { ...defaultEvent.frame, address, rawHex }
        : {
            address,
            transport: protocolClass === 'A' ? ('ble_mfg' as const) : ('gatt_notify' as const),
            rawHex,
          };

      samples.push({
        timestamp: defaultEvent?.timestamp ?? new Date().toISOString(),
        stage: guide.stage as BenchStage,
        description: guide.title,
        frame: resolvedFrame,
        expected: {
          sensors: parseSensorInputs(sensorsStr),
          ...(batteryPct !== undefined ? { batteryPct } : {}),
          ...(unmeasuredRoles && unmeasuredRoles.length > 0 ? { unmeasuredRoles } : {}),
          ...(docked !== undefined ? { docked } : {}),
        },
      });
    }

    const addSentinel = (
      await rl.question('\nRecord an extra sentinel/unplugged sample (recommended for CI validation)? [y/N]: ')
    )
      .trim()
      .toLowerCase()
      .startsWith('y');
    if (addSentinel) {
      const sentinelHex = (await rl.question('Sentinel raw payload hex: ')).trim();
      if (sentinelHex) {
        const sentinelAddr =
          (await rl.question('Device MAC (will be scrubbed): ')).trim() ||
          samples[0]?.frame.address ||
          '02:00:00:00:00:01';
        const unmeasuredStr = (
          await rl.question('Unmeasured/unplugged roles (comma-separated, e.g. ring1,ring2): ')
        ).trim();
        const unmeasuredRoles = unmeasuredStr
          ? (unmeasuredStr
              .split(',')
              .map((r) => r.trim())
              .filter(Boolean) as CaptureSample['expected']['unmeasuredRoles'])
          : undefined;
        samples.push({
          timestamp: new Date().toISOString(),
          stage: 'sentinel',
          description: 'Unplugged / unmeasured sentinel verification',
          frame: {
            address: sentinelAddr,
            transport: protocolClass === 'A' ? 'ble_mfg' : 'gatt_notify',
            rawHex: sentinelHex,
          },
          expected: {
            ...(unmeasuredRoles && unmeasuredRoles.length > 0 ? { unmeasuredRoles } : {}),
          },
        });
      }
    }

    const brandSlug = brand.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown-brand';
    const modelSlug = model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown-model';
    const outDir = resolve(process.cwd(), opts.outRoot ?? 'fixtures', brandSlug, modelSlug);

    const metadata: BundleMetadata = {
      schemaVersion: FIXTURE_SCHEMA_VERSION,
      brand,
      model,
      kind: 'probe',
      protocolClass,
      sensorCount,
      singleSlotGatt: singleSlot,
      provenance: 'hardware-captured',
      verificationStatus: 'captured',
      ...(fccId ? { fccId } : {}),
      ...(fwRev ? { fwRev } : {}),
      ...(metaNotes ? { notes: metaNotes } : {}),
      capturedAt: new Date().toISOString(),
    };

    const notesMarkdown = [
      `# ${brand} ${model} — Capture Notes`,
      '',
      '- Return-safe 6-stage capture completed via `bbq-capture`.',
      `- Single-slot GATT contention: ${singleSlot ? 'Yes (pause toggle recommended)' : 'No'}.`,
      '- MAC addresses and serial numbers scrubbed automatically.',
    ].join('\n');

    const written = writeScrubbedBundle({
      outDir,
      metadata,
      samples,
      notesMarkdown,
      gattTree,
    });
    console.log(`\nWrote privacy-scrubbed Golden Capture Bundle to ${outDir}`);

    if (opts.submitUrl) {
      const confirm = (
        await rl.question(`Send this scrubbed capture to ${opts.submitUrl}? [y/N]: `)
      )
        .trim()
        .toLowerCase();
      if (confirm === 'y' || confirm === 'yes') {
        const payload: ProbeContributePayload = {
          schemaVersion: FIXTURE_SCHEMA_VERSION,
          brand: written.metadata.brand,
          model: written.metadata.model,
          kind: written.metadata.kind,
          protocolClass: written.metadata.protocolClass,
          sensorCount: written.metadata.sensorCount,
          singleSlotGatt: written.metadata.singleSlotGatt,
          captureMethod: 'capture-cli',
          metadata: written.metadata,
          gattTree: written.gattTree,
          samples: written.samples,
          notes: written.notesMarkdown,
          honeypot: '',
        };
        const result = await submitScrubbedCapture(opts.submitUrl, payload);
        if (result.ok) {
          console.log(
            `Submitted scrubbed capture successfully.${result.receiptCode ? ` Receipt: ${result.receiptCode}` : ''}`,
          );
          if (result.githubIssueUrl) {
            console.log(`GitHub Issue: ${result.githubIssueUrl}`);
          }
        } else {
          console.error(`Upload failed (${result.error ?? `HTTP ${result.status}`}). Your local files remain saved in ${outDir}.`);
        }
      } else {
        console.log('Skipped upload. Your scrubbed files remain saved locally.');
      }
    }

    console.log('Next step: run `npm run validate:fixtures` before opening a Track 1 Device Scout PR.');
  } finally {
    rl.close();
  }
}

async function runSubmitBundleDir(bundleDir: string, submitUrl: string, skipPrompt: boolean): Promise<void> {
  const dir = resolve(bundleDir);
  const metadata = JSON.parse(readFileSync(join(dir, 'metadata.json'), 'utf8')) as BundleMetadata;
  const samplesRaw = readFileSync(join(dir, 'samples.jsonl'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const samples = samplesRaw.map((line) => JSON.parse(line) as CaptureSample);
  const notesPath = join(dir, 'notes.md');
  const notesMarkdown = existsSync(notesPath) ? readFileSync(notesPath, 'utf8') : '';
  const gattPath = join(dir, 'gatt-tree.json');
  const gattTree = existsSync(gattPath)
    ? (JSON.parse(readFileSync(gattPath, 'utf8')) as GattTreeDocument)
    : null;

  if (!skipPrompt) {
    const rl = createInterface({ input, output });
    try {
      const confirm = (
        await rl.question(
          `Send scrubbed capture for ${metadata.brand} ${metadata.model} (${samples.length} sample(s)) to ${submitUrl}? [y/N]: `,
        )
      )
        .trim()
        .toLowerCase();
      if (confirm !== 'y' && confirm !== 'yes') {
        console.log('Cancelled upload.');
        return;
      }
    } finally {
      rl.close();
    }
  }

  const payload = buildProbeContributePayload({
    metadata,
    samples,
    notesMarkdown,
    gattTree,
    captureMethod: 'capture-cli',
  });
  const result = await submitScrubbedCapture(submitUrl, payload);
  if (!result.ok) {
    console.error(`Submit failed: ${result.error ?? `HTTP ${result.status}`}`);
    process.exit(1);
  }
  console.log(
    `Submitted scrubbed capture.${result.receiptCode ? ` Receipt: ${result.receiptCode}` : ''}`,
  );
  if (result.githubIssueUrl) {
    console.log(`GitHub Issue: ${result.githubIssueUrl}`);
  }
}

function runParseSerial(inputPath: string, outPath?: string): void {
  const raw = readFileSync(resolve(inputPath), 'utf8');
  const events = parseUsbCaptureStream(raw);
  const samples: CaptureSample[] = events.map((ev) =>
    scrubSample({
      timestamp: ev.timestamp,
      stage: 'baseline',
      frame: ev.frame,
      expected: {},
    }),
  );
  const jsonl = samples.map((s) => JSON.stringify(s)).join('\n') + (samples.length ? '\n' : '');
  if (outPath) {
    writeFileSync(resolve(outPath), jsonl, 'utf8');
    console.log(`Parsed & scrubbed ${samples.length} capture frame(s) -> ${outPath}`);
  } else {
    process.stdout.write(jsonl);
  }
}

function resolveSubmitUrlArg(args: string[]): string | undefined {
  const idx = args.indexOf('--submit-url');
  if (idx < 0) return undefined;
  const next = args[idx + 1];
  if (!next || next.startsWith('--')) {
    return DEFAULT_PROBE_CONTRIBUTE_URL;
  }
  return next;
}

function printHelp(): void {
  console.log(`bbq-capture — Return-safe BBQ probe capture CLI & privacy scrubber

Usage:
  bbq-capture guide [--serial-log <file>] [--gatt-tree <file>] [--out <fixtures-dir>] [--submit-url [<url>]]
  bbq-capture submit <bundle-dir> [--submit-url <url>] [--yes]
  bbq-capture parse-serial <logfile> [--out <samples.jsonl>]
  bbq-capture stages

Default submit URL:
  ${DEFAULT_PROBE_CONTRIBUTE_URL}
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === 'stages') {
    for (const s of RETURN_SAFE_STAGES) {
      console.log(`${s.number}. [${s.stage}] ${s.title} (${s.targetTemp})`);
      console.log(`   Equipment: ${s.equipment}`);
      console.log(`   Safety:    ${s.safetyNote}`);
    }
    return;
  }

  if (cmd === 'parse-serial') {
    const logFile = args[1];
    if (!logFile) {
      console.error('Usage: bbq-capture parse-serial <logfile> [--out <samples.jsonl>]');
      process.exit(1);
    }
    const outIdx = args.indexOf('--out');
    const outPath = outIdx >= 0 ? args[outIdx + 1] : undefined;
    runParseSerial(logFile, outPath);
    return;
  }

  if (cmd === 'guide') {
    const logIdx = args.indexOf('--serial-log');
    const serialLogPath = logIdx >= 0 ? args[logIdx + 1] : undefined;
    const gattIdx = args.indexOf('--gatt-tree');
    const gattTreePath = gattIdx >= 0 ? args[gattIdx + 1] : undefined;
    const outIdx = args.indexOf('--out');
    const outRoot = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1]! : 'fixtures';
    const submitUrl = resolveSubmitUrlArg(args);
    await runGuidedCapture({ serialLogPath, gattTreePath, outRoot, submitUrl });
    return;
  }

  if (cmd === 'submit') {
    const bundleDir = args[1];
    if (!bundleDir || bundleDir.startsWith('--')) {
      console.error('Usage: bbq-capture submit <bundle-dir> [--submit-url <url>] [--yes]');
      process.exit(1);
    }
    const submitUrl = resolveSubmitUrlArg(args) ?? DEFAULT_PROBE_CONTRIBUTE_URL;
    const skipPrompt = args.includes('--yes') || args.includes('-y');
    await runSubmitBundleDir(bundleDir, submitUrl, skipPrompt);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
