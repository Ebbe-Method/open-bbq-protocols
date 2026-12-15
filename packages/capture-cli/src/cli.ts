#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  FIXTURE_SCHEMA_VERSION,
  type BenchStage,
  type BundleMetadata,
  type CaptureSample,
  type ProtocolClass,
} from '@open-bbq/test-harness';
import { scrubSample, scrubText } from './scrubber.js';
import { parseUsbCaptureStream } from './serial.js';
import { RETURN_SAFE_STAGES } from './stages.js';

export interface WriteBundleInput {
  outDir: string;
  metadata: BundleMetadata;
  samples: CaptureSample[];
  notesMarkdown: string;
  salt?: string;
}

export function writeScrubbedBundle(opts: WriteBundleInput): void {
  mkdirSync(opts.outDir, { recursive: true });
  const scrubbedSamples = opts.samples.map((s) => scrubSample(s, { salt: opts.salt }));
  const scrubbedNotes = scrubText(opts.notesMarkdown, { salt: opts.salt });

  writeFileSync(
    join(opts.outDir, 'metadata.json'),
    `${JSON.stringify(opts.metadata, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    join(opts.outDir, 'samples.jsonl'),
    `${scrubbedSamples.map((s) => JSON.stringify(s)).join('\n')}\n`,
    'utf8',
  );
  writeFileSync(join(opts.outDir, 'notes.md'), `${scrubbedNotes.trimEnd()}\n`, 'utf8');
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

async function runGuidedCapture(serialLogPath?: string, outRoot = 'fixtures'): Promise<void> {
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

    const serialEvents = serialLogPath
      ? parseUsbCaptureStream(readFileSync(resolve(serialLogPath), 'utf8'))
      : [];
    if (serialLogPath) {
      console.log(`Loaded ${serialEvents.length} BBQ_CAPTURE_V1 frame(s) from ${serialLogPath}.\n`);
    }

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

    const brandSlug = brand.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const modelSlug = model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const outDir = resolve(process.cwd(), outRoot, brandSlug, modelSlug);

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
      capturedAt: new Date().toISOString(),
    };

    const notesMarkdown = [
      `# ${brand} ${model} — Capture Notes`,
      '',
      '- Return-safe 6-stage capture completed via `bbq-capture`.',
      `- Single-slot GATT contention: ${singleSlot ? 'Yes (pause toggle recommended)' : 'No'}.`,
      '- MAC addresses and serial numbers scrubbed automatically.',
    ].join('\n');

    writeScrubbedBundle({ outDir, metadata, samples, notesMarkdown });
    console.log(`\nWrote privacy-scrubbed Golden Capture Bundle to ${outDir}`);
    console.log('Next step: run `npm run validate:fixtures` before opening a Track 1 Device Scout PR.');
  } finally {
    rl.close();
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

function printHelp(): void {
  console.log(`bbq-capture — Return-safe BBQ probe capture CLI & privacy scrubber

Usage:
  bbq-capture guide [--serial-log <file>] [--out <fixtures-dir>]
  bbq-capture parse-serial <logfile> [--out <samples.jsonl>]
  bbq-capture stages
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
    const serialLog = logIdx >= 0 ? args[logIdx + 1] : undefined;
    const outIdx = args.indexOf('--out');
    const outRoot = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1]! : 'fixtures';
    await runGuidedCapture(serialLog, outRoot);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
