# `@open-bbq/protocols`

Runtime-agnostic TypeScript BLE protocol decoders for BBQ thermometers and smart grill controllers. Zero runtime dependencies and zero Node-only APIs — runs identically in **Node.js**, **Deno / Supabase Edge Functions**, and **browsers**.

## Supported Decoders (v1)

- **Chef iQ** — `CQ60` passive `0x05CD` & `CQ60-4C-HUB` GATT
- **MEATER** — Gen 1 (`MEATER` / `MEATER+`) 2-sensor GATT & Gen 2 (`MEATER 2 Plus` / `MEATER Pro`) 6-sensor auto-detect GATT
- **ThermoPro** — `TP938` / `TP920W` TempGauge `0x30` BCD GATT + normalized passthrough
- **Govee** — `H5055` passive multi-probe BLE, `H5191` (GoveeLife) passive single wireless probe
- **Inkbird** — `IBT-2X` / `IBT-4XS` / `IBT-6XS` iBBQ passive & `0xFFF4` notify
- **Combustion Inc.** — `Predictive Thermometer` `0x09C7` packed 13-bit 8-sensor passive BLE
- **Declarative Passive Engine** — data-driven JSON protocol decoders (`createDeclarativeDecoder`)

## Installation

### Node / npm (GitHub Release tarball — zero registry setup)

```bash
npm install https://github.com/Ebbe-Method/open-bbq-protocols/releases/download/v1.0.0/open-bbq-protocols-1.0.0.tgz
```

### Deno / Supabase Edge Functions (pinned single-file ESM + types)

```ts
// @ts-types="https://github.com/Ebbe-Method/open-bbq-protocols/releases/download/v1.0.0/open-bbq-protocols-1.0.0.d.ts"
export * from "https://github.com/Ebbe-Method/open-bbq-protocols/releases/download/v1.0.0/open-bbq-protocols-1.0.0.mjs";
```

## Quick Usage

```ts
import { decodeFrame } from "@open-bbq/protocols";

const reading = decodeFrame({
  protocol: "chefiq",
  address: "F2:FD:DD:B5:A1:B1",
  transport: "ble_mfg",
  companyId: "05cd",
  rawHex: "0150ed00e200e200e300e400e400ed003916",
  battery: 82,
});

console.log(reading?.sensors);
```

## Subpath Exports

- `@open-bbq/protocols` — full public API (`decodeFrame`, `ProtocolRegistry`, decoders, types, slot helpers, declarative engine)
- `@open-bbq/protocols/types` — core TypeScript interfaces and `VALID_SENSOR_ROLES`
- `@open-bbq/protocols/decoders` — individual device decoders and constants
- `@open-bbq/protocols/declarative` — declarative JSON decoder schema and engine

## License

[MIT](LICENSE)
