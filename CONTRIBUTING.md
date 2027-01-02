# Contributing to open-bbq-protocols

We welcome contributions across **three independent tracks** — whether you own a probe and don't write code, write TypeScript/C++ decoders without owning the hardware, or want to evolve our bench testing and capture tooling.

**Read first:** [`INTEROP_POLICY.md`](INTEROP_POLICY.md) says how this project learns a protocol and what it will not accept (no copied or decompiled maker code, no bypassing encryption or logins, no private cloud services, your own devices only).

---

## Track 1 — Device Scout (No Coding or GitHub Account Required)

Have a BBQ thermometer that isn't `Hardware Verified` yet? Capture a clean, return-safe **Golden Capture Bundle**:

- **Fastest path (no GitHub account required):** Follow the simple ASD-STE100 guide in [`docs/contribute-dad-guide.md`](docs/contribute-dad-guide.md) or open [https://braai.ai/contribute](https://braai.ai/contribute) (supports Chrome/Edge Web Bluetooth, the standalone 1-command [`tools/bbq-scout/bbq_scout.py`](tools/bbq-scout/bbq_scout.py) Python helper, and the free `nRF Connect` phone app).
- **Have your AI help:** paste the link to [`docs/contribute-agent-guide.md`](docs/contribute-agent-guide.md) into Claude, ChatGPT, Grok, or another assistant. That page tells the assistant how to coach you through the capture one step at a time, and how to fix the common problems.
- **Direct GitHub PR path:** Open a PR with **only** `fixtures/<brand>/<model>/`:

1. Follow the return-safe 6-stage guide in [`docs/testing-bench.md`](docs/testing-bench.md) (no smoke, no food, keep wireless probe tips below 195°F / 90°C).
2. Capture raw BLE frames using [`tools/bbq-scout/bbq_scout.py`](tools/bbq-scout/bbq_scout.py), the ESP32 Grill Box **USB Capture Mode** (`BBQ_CAPTURE_V1`), or Android Bluetooth HCI snoop, then run the guided CLI with built-in privacy scrubbing:
   ```bash
   npx bbq-capture guide --serial-log capture.log --submit-url
   ```
3. Verify your bundle locally:
   ```bash
   npm run build
   npm run validate:fixtures
   npm run generate:matrix
   ```
4. Open a PR using the **Device Fixture (Track 1)** template (`.github/PULL_REQUEST_TEMPLATE/device-fixture.md`). CI validates schema, coverage, gradient, and zero unredacted PII, and lists the device as **`Captured — Needs Decoder`** in `SUPPORTED_DEVICES.md`.

---

## Track 2 — Decoder PR (No Hardware Required)

Pick up any **`Captured — Needs Decoder`** bundle in `fixtures/` (or improve an existing decoder) without owning the physical thermometer!

1. Implement a declarative JSON spec (`packages/protocols/src/declarative/`) or a runtime-agnostic TypeScript decoder in `packages/protocols/src/decoders/`.
   - **Rule:** Zero Node-only imports (`node:*`, `Buffer`, `process.*`) inside `packages/protocols/src/` so it runs identically in Deno Edge Functions, Node, and browsers.
2. Register it in `packages/protocols/src/registry.ts` and add unit tests in `packages/protocols/test/`.
3. If the protocol requires active GATT or a new passive filter on ESP32, add a modular driver header under `firmware/grill-box/common/drivers/` and host C++ tests in `firmware/grill-box/test/grill_box_test.cpp`.
4. Run the full local verification suite:
   ```bash
   npm run build
   npm test
   npm run validate:fixtures
   npm run generate:matrix
   npm run test:firmware
   ```
5. Open a PR using the **Protocol Decoder (Track 2)** template (`.github/PULL_REQUEST_TEMPLATE/decoder.md`). Once CI verifies `±0.5°F` accuracy across all stages, the device advances to **`CI Verified`** (and **`Hardware Verified`** once confirmed live on an ESP32 Grill Box with hardware-captured provenance).

---

## Track 3 — Test Suite & Capture Tooling PR

Help improve the protocol testing methodology, capture adapters, and verification checks themselves!

- **Add a pluggable check:** Create an isolated check module in `packages/test-harness/src/checks/<name>.ts`, export it in `checks/index.ts`, and add unit tests in `packages/test-harness/test/`.
- **Improve capture adapters:** Extend `packages/capture-cli/` (e.g., WebSerial, `bleak` bridges, Android `btsnoop_hci.log` parsers, richer scrubbers).
- **Improve the probe bench:** [`tools/probe-bench/`](tools/probe-bench/README.md) records an unknown device from an ESP32 scout, the computer and an Android phone at the same time. Its README lists open ideas: a session-to-bundle converter, a live window, a Windows port.
- **Schema evolution:** Preserve backward compatibility with `schemaVersion: "1.0"` fixtures unless proposing a versioned migration.
- Open a PR using the **Test Suite & Capture Tooling (Track 3)** template (`.github/PULL_REQUEST_TEMPLATE/test-suite.md`).
