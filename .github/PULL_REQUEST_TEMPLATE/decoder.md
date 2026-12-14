## Track 2 — Protocol Decoder PR

**Target Device(s):** `<Brand> <Model>`  
**Protocol ID:** `<protocol_id>`  
**Fixture Bundle:** `fixtures/<brand>/<model>/`

### Summary of Changes
- [ ] Added declarative JSON spec (`packages/protocols/src/declarative/`) OR runtime-agnostic decoder (`packages/protocols/src/decoders/`)
- [ ] Registered decoder in `packages/protocols/src/registry.ts`
- [ ] Zero Node-only imports (`node:*`, `Buffer`, `process.*`) inside `packages/protocols/src/`
- [ ] Added unit tests in `packages/protocols/test/`
- [ ] (Optional) Added modular ESP32 driver in `firmware/grill-box/common/drivers/` + host C++ tests in `firmware/grill-box/test/grill_box_test.cpp`

### Verification
- [ ] `npm run build` passes
- [ ] `npm test` passes
- [ ] `npm run validate:fixtures` passes with `±0.5°F` accuracy across all recorded stages
- [ ] `npm run generate:matrix` && `npm run check:matrix` passes (`SUPPORTED_DEVICES.md` updated)
- [ ] `npm run test:firmware` passes with `-Wall -Werror`
