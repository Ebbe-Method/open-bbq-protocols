# MEATER 2 Plus / MEATER Pro (Gen 2) — Capture Notes

- **Provenance:** `synthetic` — **NOT yet hardware-captured**. This fixture validates the 6-sensor (`tip`, `ring1..ring4`, `ambient`) auto-detection path in `@open-bbq/protocols` and the ESP32 raw-hex forwarding pipeline.
- **Hardware Verification Needed:** When a physical MEATER 2 Plus / MEATER Pro is tested on the return-safe bench, capture its real GATT tree and `7edda774` notifications (via Android HCI snoop or ESP32 USB Capture Mode) and update `packages/protocols/src/decoders/meater.ts` if the Gen 2 scaling/byte order differs from the provisional 1/16°C layout.
- **Single-Slot GATT Contention:** Yes. Controlled via the Grill Box `Connect to MEATER` pause switch and exponential backoff gate.
