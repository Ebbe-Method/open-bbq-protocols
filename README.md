# open-bbq-protocols

Open-source BBQ thermometer & smart grill controller BLE protocol library, multi-chip ESP32 Grill Box firmware, and return-safe probe capture & verification toolkit.

MIT licensed. Built for [Braai-AI](https://braai.ai), Home Assistant, and the broader open BBQ community.

## What's Inside

| Path | Description |
|---|---|
| [`packages/protocols`](packages/protocols) (`@open-bbq/protocols`) | Runtime-agnostic TypeScript BLE protocol decoders (runs in Deno Edge Functions, Node, and browsers), auto-dispatch registry, declarative JSON passive decoder engine, and reserved v2 controller command schema. |
| [`packages/cloud-connectors`](packages/cloud-connectors) (`@open-bbq/cloud-connectors`) | Runtime-agnostic TypeScript connectors for official public BBQ cloud REST APIs (**FireBoard v1**, **MEATER Cloud v1**, **Govee Developer API v1**) with request-count cooldown budgeting, optional Web Crypto AES-256-GCM token encryption, and `@open-bbq/protocols` interop. |
| [`packages/test-harness`](packages/test-harness) (`@open-bbq/test-harness`) | Schema `1.0` Golden Capture Bundle validator, pluggable bench checks (`±0.5°F` accuracy, split-sensor gradient, PII scrubbing, battery/sentinels, thermal coverage), and `SUPPORTED_DEVICES.md` matrix generator. |
| [`packages/capture-cli`](packages/capture-cli) (`@open-bbq/capture-cli`) | Guided 6-stage return-safe capture CLI (`bbq-capture`) with ESP32 USB Capture Mode stream ingestion, optional `--submit-url` upload, and built-in privacy scrubber. |
| [`tools/bbq-scout`](tools/bbq-scout/bbq_scout.py) (`bbq_scout.py`) | Standalone, single-file Python 3 + `bleak` BLE scout helper (macOS, Windows, Linux — zero repo clone required) with ASD-STE100 prompts and identical SHA-256 privacy scrubbing. |
| [`firmware/grill-box`](firmware/grill-box) | Modular ESPHome `2026.11.1` (ESP-IDF) firmware for classic **ESP32**, **ESP32-S3**, and **ESP32-C3** with Improv Serial, captive portal, self-pairing, automatic HTTP OTA (boot + daily + safe rollback + Update Now), USB Capture Mode, and additive v2 JSON ingest. |
| [`tools/probe-bench`](tools/probe-bench) (`bench.sh`) | Exploration recorder for an unknown device. One command records an ESP32 scout ([`firmware/ble-scout`](firmware/ble-scout/ble-scout.yaml)), the computer's Bluetooth and an Android phone (vendor app screen and Bluetooth HCI log) together, with a marker for each bench stage and a report that ranks the devices by payload change. |
| [`fixtures`](fixtures) | Versioned (`schemaVersion: "1.0"`) Golden Capture Bundles replayed in CI on every commit. |

## Have a BBQ Probe? Share a Clean Capture (No GitHub Account Needed)

Want to help add your BBQ thermometer? Share a clean kitchen capture in 5 minutes — no coding or GitHub account required:

- **Live Guided Page:** [https://braai.ai/contribute](https://braai.ai/contribute) (Chrome/Edge Web Bluetooth, 1-command `bbq_scout.py`, or free phone `nRF Connect` app)
- **Simple Step-by-Step Guide (ASD-STE100):** [`docs/contribute-dad-guide.md`](docs/contribute-dad-guide.md)
- **Have Your AI Help:** give [`docs/contribute-agent-guide.md`](docs/contribute-agent-guide.md) to Claude, ChatGPT, Grok, or any assistant, and it walks you through the test one step at a time.

## Bounties

Want a device supported sooner? [Post a bounty](https://github.com/Ebbe-Method/open-bbq-protocols/issues/new?template=bounty.yml). Want to earn one? See the [open bounties](https://github.com/Ebbe-Method/open-bbq-protocols/issues?q=is%3Aissue+is%3Aopen+label%3Abounty) and the [bounty rules](docs/bounties.md).

## Supported Devices

See the auto-generated compatibility matrix in [**SUPPORTED_DEVICES.md**](SUPPORTED_DEVICES.md).

v1 includes decoders and reference fixtures for:
- **Chef iQ** (`CQ60` passive `0x05CD` + `CQ60-4C-HUB` GATT)
- **MEATER** (`MEATER` / `MEATER+` Gen 1 2-sensor GATT + `MEATER 2 Plus` / `MEATER Pro` Gen 2 6-sensor auto-detect GATT)
- **ThermoPro** (`TP938` / `TP920W` TempGauge `0x30` BCD GATT + normalized passthrough)
- **Govee** (`H5055` passive multi-probe BLE, `H5191` GoveeLife passive single wireless probe)
- **Inkbird** (`IBT-2X` / `IBT-4XS` / `IBT-6XS` iBBQ passive & `0xFFF4` notify)
- **Combustion Inc.** (`Predictive Thermometer` `0x09C7` packed 13-bit 8-sensor passive BLE)

> **v2 Smart Grill Controllers:** v1 focuses on read-only temperature sensors, while reserving an explicit `capabilities` and `commands` schema namespace in `@open-bbq/protocols` for future bidirectional smart grill controllers with mandatory safety guardrails.

## Installing `@open-bbq/protocols`

### npm via GitHub Release Tarball (Zero npm Setup)

Install the pinned `v1.0.0` release tarball directly — no npm registry account or `.npmrc` token required:

```bash
npm install https://github.com/Ebbe-Method/open-bbq-protocols/releases/download/v1.0.0/open-bbq-protocols-1.0.0.tgz
```

### Deno / Supabase Edge Functions (Pinned Single-File ESM)

Import the zero-dependency single-file ES2022 bundle alongside its matching `.d.ts` declaration file from the immutable GitHub Release URL (no flaky third-party CDN):

```ts
// @ts-types="https://github.com/Ebbe-Method/open-bbq-protocols/releases/download/v1.0.0/open-bbq-protocols-1.0.0.d.ts"
export * from "https://github.com/Ebbe-Method/open-bbq-protocols/releases/download/v1.0.0/open-bbq-protocols-1.0.0.mjs";
```

### Automated npm OIDC Trusted Publishing (Opt-In)

The release workflow ([`.github/workflows/release.yml`](.github/workflows/release.yml)) automatically builds and attaches `open-bbq-protocols-<version>.tgz`, `open-bbq-protocols-<version>.mjs`, `open-bbq-protocols-<version>.d.ts`, and `SHA256SUMS.txt` on every `v*` tag push. Its `publish-npm` job is skipped by default until enabled:

1. Ensure the initial `@open-bbq/protocols` package exists on npmjs.com, then in its package settings add a **Trusted Publisher** for GitHub repository `Ebbe-Method/open-bbq-protocols` and workflow filename `release.yml`.
2. In GitHub repository **Settings → Secrets and variables → Actions → Variables**, create repository variable `ENABLE_NPM_PUBLISH` set to `true`.
3. Future `v*` tag releases (or `workflow_dispatch` runs) will publish `@open-bbq/protocols` with `npm publish --provenance --access public` via OIDC — no long-lived npm token needed.

## Quickstart

```bash
# Install workspace dependencies (Node >= 22)
npm install

# Build all packages & run TypeScript unit tests
npm run build
npm test

# Validate all Golden Capture Bundles against decoders
npm run validate:fixtures

# Regenerate / verify SUPPORTED_DEVICES.md
npm run generate:matrix
npm run check:matrix

# Run host C++ unit tests for the ESP32 Grill Box firmware (-Wall -Werror)
npm run test:firmware
```

### Decode a BLE Frame in TypeScript (Node, Deno, or Browser)

```ts
import { decodeFrame } from '@open-bbq/protocols';

const reading = decodeFrame({
  protocol: 'chefiq',
  address: 'F2:FD:DD:B5:A1:B1',
  transport: 'ble_mfg',
  companyId: '05cd',
  rawHex: '0150ed00e200e200e300e400e400ed003916',
  battery: 82,
});

console.log(reading?.sensors);
```

## Official Cloud REST API Connectors

For Wi-Fi/cloud-connected thermometers that publish official public REST APIs, [`@open-bbq/cloud-connectors`](packages/cloud-connectors/README.md) provides runtime-agnostic adapters for:
- **FireBoard Cloud REST API v1** (FireBoard 2, Drive, Pro, Spark, Pulse)
- **MEATER Public Cloud REST API v1** (MEATER Block, Pro XL, MEATER Cloud app)
- **Govee Official Developer API v1** (Govee Wi-Fi BBQ thermometers & temperature sensors)

> ThermoWorks RFX/Cloud and Traeger WiFIRE are excluded because they do not offer official public APIs.

## Documentation

- [Simple Probe Contribution Guide — ASD-STE100 (`docs/contribute-dad-guide.md`)](docs/contribute-dad-guide.md)
- [Protocol Schema & Wire Contract (`docs/protocol-schema.md`)](docs/protocol-schema.md)
- [Return-Safe Testing Bench Playbook (`docs/testing-bench.md`)](docs/testing-bench.md)
- [ESP32 Grill Box Firmware Guide (`docs/esp32-grill-box.md`)](docs/esp32-grill-box.md)
- [Contributing Guide — 3 Contributor Tracks (`CONTRIBUTING.md`)](CONTRIBUTING.md)

## Independence, safety, and rules

This project is independent. It is not affiliated with, endorsed by, or sponsored by any thermometer, grill, or controller maker, and brand names are used only to say which devices the code can read. It is not a food-safety or fire-safety device: always check doneness with a thermometer you trust.

- [How the project learns a protocol, and what it will not do (`INTEROP_POLICY.md`)](INTEROP_POLICY.md)
- [Contact for device makers, trademarks, and no-warranty notice (`LEGAL.md`)](LEGAL.md)

## License

[MIT](LICENSE)
