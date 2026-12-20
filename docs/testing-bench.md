# Return-Safe Probe Testing Bench & Onboarding Guide

**Core Rule: "Capture Once, Replay Forever."**  
A thermometer is not onboarded until it leaves behind a privacy-scrubbed, schema `1.0` **Golden Capture Bundle** (`fixtures/<brand>/<model>/`) that proves byte-for-byte decoding and edge-case handling in CI — so you never need the physical probe again.

## 1. Return-Safe Rules (Zero Smoke, Zero Mess)

- **No food, grease, smoke, rubs, or open flames.** Smoke odor and soot ruin returnability and teach nothing about the BLE wire protocol that a clean oven and an unlit closed-lid kettle don't already cover.
- **Keep packaging intact.** Photograph the box, model sticker, FCC ID, and internal layout before unboxing so repacking is effortless.
- **Respect thermal limits!** Wireless probes have a much lower internal-tip rating (~200–212°F / 93–100°C) than their ambient ceramic cap (~525–1000°F). **Never heat an internal probe tip past 195°F (90°C)** during bench testing.
- **Keep wired jacks dry.** Submerge only the stainless probe tip in water baths (or seal non-waterproof wired plugs in a clean zip-top bag).

## 2. Reusable Bench Kit

1. **ESP32 Grill Box** running [firmware/grill-box](../firmware/grill-box/) with **USB Capture Mode** enabled (emits `BBQ_CAPTURE_V1 {...}` JSON frames over USB serial for `bbq-capture`).
2. **Linux/macOS/Windows laptop** running `@open-bbq/capture-cli` (`bbq-capture`) and optionally `bleak` / `btmon` for interactive GATT inspection.
3. **Android phone (recommended)** with **Developer Options → Enable Bluetooth HCI snoop log** + **nRF Connect for Mobile** (or iOS + macOS PacketLogger). Pairing once with the official vendor app yields a complete `btsnoop_hci.log` capturing auth handshakes, writes, and telemetry.
4. **Calibrated reference thermometer** (e.g., Thermapen or a known-good probe) alongside the vendor app readout.

## 3. The 6 Return-Safe Bench Stages

| Stage | Clean Equipment | Target Temp | What It Proves |
|---|---|---|---|
| **1. `baseline`** | Clean kitchen counter | ~68–75°F (20–24°C) | Idle offset, docked vs. undocked state, battery reporting |
| **2. `ice-bath`** | Glass of stirred ice water | **32–34°F (0–1°C)** | Low-end accuracy, near-zero / signed integer encoding |
| **3. `kettle-ramp`** | Mug of hot water from an electric kettle | **110°F → 180°F** | Smooth rising curve, tenths-of-degree precision, °C vs °F wire format |
| **4. `gradient`** *(Required for multi-sensor probes)* | Tip in cool water or cold wet paper towel + foil; ambient end exposed to warm dry air (~250°F) | **Tip ~60–110°F while Ambient ~225–275°F** | **Disambiguates every sensor slot** (`tip`, `ring1..N`, `ambient`). If all sensors read the same temp, byte slots cannot be proven. |
| **5. `oven`** | Clean, dry electric oven or air fryer on clean foil/silicone mat (3–5 min max; **pull before tip reaches 190°F!**) | **Ambient 250–350°F, Tip < 190°F** | High-byte rollovers past `255°F` / `127°C` and metal door RF attenuation |
| **6. `unlit-grill-rf`** | Cold, clean, **unlit** BBQ kettle/smoker with lid closed, ESP32 at 10 ft & 25 ft | Warm probe (~120–160°F), **no fire** | Faraday-cage RSSI attenuation, out-of-range drop, automatic reconnect |

## 4. Protocol Classes

- **Class A — Passive Broadcast** (Chef iQ, Govee, Combustion): no BLE connection required; multiple listeners work concurrently.
- **Class B — Open GATT / Simple Handshake** (MEATER Gen 1/2, ThermoPro TP938, classic Inkbird iBBQ `0xFFF0`): ESP32 connects, sends fixed init bytes if needed, subscribes to notifications, and forwards raw hex. Check single-slot vendor-app contention!
- **Class C — Auth / Encrypted GATT** (Weber iGrill challenge-response, newer authenticated wireless probes): extract handshake from Android HCI snoop and document contention behavior.

## 5. Explore an Unknown Device First (Optional)

If you do not know the protocol class of a device, record it with the probe bench before you make a bundle. [`tools/probe-bench`](../tools/probe-bench/README.md) runs three listeners together: a spare ESP32 with the scan-everything [`firmware/ble-scout`](../firmware/ble-scout/ble-scout.yaml), the computer's Bluetooth, and an Android phone that records the vendor app's screen and its Bluetooth HCI log.

```bash
tools/probe-bench/bench.sh start <brand>-<model>
tools/probe-bench/bench.sh mark ice-bath "reference thermometer reads 0.4 C"
tools/probe-bench/bench.sh stop
tools/probe-bench/bench.sh report
```

The report ranks each device in range by how much its payload changes. A Class A device is near the top. If the payload does not change with temperature, the device is Class B or Class C, and the readings are in the phone's HCI log.

A session is raw data with real Bluetooth addresses. Do not commit it. Make the Golden Capture Bundle with `bbq-capture` or `bbq_scout.py`, which replace each address.

## 6. Golden Capture Bundle Exit Gate

Before repacking and returning a probe, verify your bundle passes `npm run validate:fixtures`:

- [ ] `metadata.json`, `samples.jsonl`, `notes.md`, and `gatt-tree.json` (for Class B/C) match `schemaVersion: "1.0"`.
- [ ] `privacy-pii` passes: zero real MAC addresses (all MACs locally-administered `02:xx:...` via `bbq-capture` scrubber), zero emails, IPs, or Wi-Fi secrets.
- [ ] `coverage` passes: `baseline`, `ice-bath`, and `kettle-ramp`/`oven` present with `>= 100°F` span.
- [ ] `gradient` passes (multi-sensor probes): `>= 30°F` thermal spread across distinct sensors.
- [ ] `battery-sentinels` passes: battery % and unplugged/unmeasured or docked sentinel states captured.
- [ ] `accuracy` passes (Track 2 Decoder PR): every decoded sensor within **±0.5°F** of ground truth.
