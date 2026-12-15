# MEATER 2 Plus / MEATER Pro (Gen 2) — Capture Notes

- **Provenance:** `synthetic` — **NOT yet hardware-captured**. This fixture validates the Gen 2 service UUID (`c9e2746c-59f1-4e54-a0dd-e1e54555cf8b`) and 6-sensor (`tip`, `ring1..ring4`, `ambient`) signed `1/32°C` (`raw / 32`) auto-detection path in `@open-bbq/protocols` and `firmware/grill-box/` (including negative temperatures and high-heat ambient > 600°F).
- **Hardware Verification Needed:** When a physical MEATER 2 Plus / MEATER Pro is tested on the return-safe bench, capture its real GATT tree and `7edda774` notifications (via Android HCI snoop or ESP32 USB Capture Mode) to promote status from `CI Verified` to `Hardware Verified`.
- **Single-Slot GATT Contention:** Yes. Controlled via the Grill Box `Connect to MEATER` pause switch and exponential backoff gate.
