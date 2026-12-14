# Protocol Schema & Wire Contract

This document defines the wire contract between the ESP32 Grill Box (`firmware/grill-box`), cloud/local ingest endpoints (such as Braai-AI's `grill-box-ingest`), and the runtime-agnostic `@open-bbq/protocols` TypeScript library.

## 1. Raw-Hex-First Decoding Boundary

The ESP32 Grill Box handles BLE radio management — passive scanning, active GATT handshakes/subscriptions, and backoff rationing — and forwards **raw hex bytes** to `@open-bbq/protocols`. Decoding fixes and new passive devices ship without reflashing hardware. Pre-decoded `normalized` payloads are accepted as an optional fallback (e.g., ThermoPro TP938).

## 2. Wire Contract: `grill-box-ingest` v2 (Backward-Compatible)

v2 payloads are **strictly additive**: legacy v1 `{ name?, gauge, chefiq }` fields remain untouched alongside `schemaVersion: 2`, `firmwareVersion`, `chipFamily`, and `devices[]`.

```json
{
  "schemaVersion": 2,
  "name": "braai-box-a1b2c3",
  "firmwareVersion": "2.0.0",
  "chipFamily": "ESP32-S3",
  "gauge": { "temperatureF": 250.5, "battery": 92 },
  "chefiq": [
    {
      "address": "02:43:51:60:00:01",
      "payload": "0150ed00e200e200e300e400e400ed003916",
      "battery": 82,
      "status": "0350024351600001520100"
    }
  ],
  "devices": [
    {
      "protocol": "meater",
      "address": "02:4D:45:41:01:01",
      "transport": "gatt_notify",
      "serviceUuid": "a75cc7fc-c956-488f-ac2a-2dbc08b63a04",
      "sourceId": "7edda774-045e-4bbf-909b-45d1991a2876",
      "rawHex": "c003c80030000000",
      "battery": 90,
      "firmwareRev": "v1.0.5",
      "rssi": -68
    },
    {
      "protocol": "combustion",
      "address": "02:09:C7:00:00:01",
      "transport": "ble_mfg",
      "companyId": "09c7",
      "rawHex": "0101020304480369480da92135b806d7301b0000",
      "rssi": -59
    }
  ]
}
```

## 3. Normalized Output (`DecodedDeviceReading`)

Every decoder in `@open-bbq/protocols` outputs the same runtime-agnostic structure:

```ts
export type SensorRole =
  | 'tip' | 'internal' | 'ring1' | 'ring2' | 'ring3' | 'ring4'
  | 'surface' | 'ambient' | 'grill'
  | 'probe1' | 'probe2' | 'probe3' | 'probe4' | 'probe5' | 'probe6';

export interface DecodedDeviceReading {
  protocol: string;
  brand: string;
  model?: string;
  kind: 'probe' | 'gauge' | 'controller';
  address: string;
  sensors: Array<{ role: SensorRole; tempC: number; tempF: number }>;
  batteryPct?: number;
  docked?: boolean;
  capabilities?: DeviceCapabilities; // Reserved for v2 smart grill controllers
  warnings?: string[];
}
```

## 4. Declarative JSON Passive Decoder Engine

Simple Class A passive broadcast thermometers can be added without custom TypeScript logic using `createDeclarativeDecoder(spec)` (`packages/protocols/src/declarative/`):

```json
{
  "schemaVersion": "1.0",
  "id": "example_probe",
  "brand": "Example BBQ",
  "model": "P1",
  "kind": "probe",
  "match": {
    "companyId": "abcd",
    "minLength": 8,
    "byteMatches": [{ "offset": 0, "value": 66 }]
  },
  "sensors": [
    { "role": "tip", "format": "int16le", "offset": 2, "scale": 0.1, "invalidValues": [-1, 32767] },
    { "role": "ambient", "format": "int16le", "offset": 4, "scale": 0.1, "invalidAboveOrEqual": 32752 }
  ],
  "battery": { "offset": 6, "maxValue": 100 }
}
```

Supported formats: `uint8`, `uint16le`, `int16le`, `uint16be`, `int16be`, and `bits13le` (LSB-first packed 13-bit integers).

## 5. Reserved v2 Extension: Bidirectional Smart Grill Controllers

v1 devices are strictly read-only sensors (`kind: 'probe' | 'gauge'`). To prepare for v2 bidirectional smart grill controllers (pellet grills, kamado fan controllers, pit dampers) without breaking consumers, `DecodedDeviceReading` reserves `capabilities` and `CommandSpec` with mandatory safety guardrails:

```ts
capabilities: {
  writable: true,
  commands: ['set_pit_target'],
  commandSpecs: [
    {
      name: 'set_pit_target',
      description: 'Set smoker pit target temperature',
      parameters: {
        targetC: { type: 'number', min: 65, max: 260, unit: 'C', required: true }
      },
      safety: {
        minTargetC: 65,
        maxTargetC: 260,
        requiresLocalConfirm: true,
        requiresActiveSession: true,
        rateLimitSeconds: 10
      }
    }
  ]
}
```

## 6. Runtime-Agnostic Guarantee

`packages/protocols/src/` forbids Node-only APIs (`node:*`, `Buffer`, `process.*`), verified automatically in `packages/protocols/test/registry.test.ts`. It imports directly into Deno Edge Functions, Node.js, Cloudflare Workers, and browsers.
