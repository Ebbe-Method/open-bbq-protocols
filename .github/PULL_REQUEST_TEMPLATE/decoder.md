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

### Provenance (required, see [`INTEROP_POLICY.md`](../../INTEROP_POLICY.md))
- **How the protocol was learned:** broadcast advertisements / owner-approved connection / maker's published spec or API
- **Device owner and firmware revision:**
- **Maker's app used during research?** No / Yes (name the app and the date you accepted its terms)
- **Messages the driver sends to the device, if any, and why each is needed:**

- [ ] This is my own original code. Nothing is copied or decompiled from a maker's app, firmware, or SDK
- [ ] It bypasses no encryption, login, account check, or ownership check, and calls no private cloud service
- [ ] I am not under a confidentiality agreement with the maker, and I am not sharing an employer's information
- [ ] No keys, tokens, account ids, or Wi-Fi details are in the code, tests, or fixtures
