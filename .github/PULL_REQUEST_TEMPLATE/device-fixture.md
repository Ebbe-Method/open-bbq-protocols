## Track 1 — Device Scout PR (Golden Capture Bundle)

**Device:** `<Brand> <Model>`  
**Fixture Path:** `fixtures/<brand>/<model>/`  
**Provenance:** `hardware-captured` / `reference-spec` / `synthetic`

### Return-Safe Capture Checklist (Exit Gate)
- [ ] Followed [`docs/testing-bench.md`](docs/testing-bench.md) — zero smoke, zero food, wireless tip kept under 195°F (90°C)
- [ ] Bundle follows `schemaVersion: "1.0"` (`metadata.json`, `samples.jsonl`, `notes.md`, and `gatt-tree.json` for Class B/C)
- [ ] The device is mine, and the capture follows [`INTEROP_POLICY.md`](../../INTEROP_POLICY.md): no raw phone logs, no maker app code or firmware, nothing covered by a confidentiality agreement
- [ ] Privacy scrubbed via `@open-bbq/capture-cli` (`bbq-capture`): all MACs locally-administered (`02:xx:...`), zero emails/IPs/Wi-Fi secrets
- [ ] Captured `baseline`, `ice-bath`, and `kettle-ramp` or `oven` stages (`>= 100°F` span)
- [ ] Captured `gradient` split-sensor stage (`>= 30°F` spread) for multi-sensor probes
- [ ] Captured battery % and unplugged/unmeasured/docked sentinel state
- [ ] Verified locally with `npm run validate:fixtures` and updated `SUPPORTED_DEVICES.md` via `npm run generate:matrix`

### Hardware & Contention Notes
- **Firmware revision:**
- **Single-slot GATT contention with vendor app?** Yes / No
- **Docked vs. undocked behavior:**
