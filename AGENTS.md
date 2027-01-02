# open-bbq-protocols: agent instructions

BLE decoders for BBQ thermometers, a test bench that replays real captures, and ESP32 firmware. If a person asked you to help them share data from their own probe, follow `docs/contribute-agent-guide.md` instead of this file.

## Check your change

```bash
npm ci
npm run verify          # build, typecheck, tests, fixtures, device list, bbq-scout tests
npx vitest run <file>   # one test file
npm run test:firmware   # only when firmware/ changed (needs g++)
```

The fixture and device-list commands run compiled code, so build before you run them alone.

## Add or fix a decoder

1. Read `INTEROP_POLICY.md`. It decides what may be used as a source, and it applies to code you write from memory too: never copy or translate a maker's app, firmware or SDK.
2. Find or add the capture in `fixtures/<brand>/<model>/` (format: `docs/protocol-schema.md`).
3. Write the decoder in `packages/protocols/src/`, and register it in `registry.ts`. Temperatures must be within 0.5 °F of the reference readings.
4. Run `npm run generate:matrix`, then `npm run verify`.
5. Open the pull request with the matching template in `.github/PULL_REQUEST_TEMPLATE/`. State how the protocol was learned.

## Rules CI cannot fully check

- `packages/protocols` and `packages/cloud-connectors` run in Deno, browsers and Node. Use web standard APIs only: no `node:` imports, no `Buffer`.
- Never invent a capture or a temperature. Mark a made-up fixture `synthetic`; `hardware-captured` means a person measured it.
- Fixtures hold no real MAC address, email, serial number or key. The scrubber in `packages/protocols/src/scrubber.ts` shows the hashed form.
- `SUPPORTED_DEVICES.md` and `SUPPORTED_DEVICES.json` are generated. Change the fixtures, not the files.
- The code reads. Do not add a command that changes a device's settings or heat.
- A `v*` tag publishes a release. Leave tags to a maintainer.
