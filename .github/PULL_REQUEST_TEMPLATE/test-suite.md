## Track 3 — Test Suite & Capture Tooling PR

### Scope
- [ ] New pluggable check module in `packages/test-harness/src/checks/`
- [ ] Fixture schema update (backward-compatible with `schemaVersion: "1.0"` or versioned migration)
- [ ] Capture CLI adapter / privacy scrubber enhancement in `packages/capture-cli/`
- [ ] Bench methodology update in `docs/testing-bench.md`

### Motivation & Design
Explain what protocol edge case, bench failure mode, or capture workflow friction this solves.

### Verification
- [ ] Added unit tests covering pass and fail cases
- [ ] Existing Golden Capture Bundles in `fixtures/` remain green under `npm run validate:fixtures`
- [ ] `npm run build && npm test && npm run check:matrix` passes
