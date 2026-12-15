# Chef iQ CQ60 — Capture Notes

- **Provenance:** `reference-spec` (baseline packet is a scrubbed real CQ60 broadcast; ice bath, kettle, gradient, oven, and sentinel vectors are generated from the verified Braai-AI slot layout).
- **Protocol Class:** Class A passive BLE broadcast under Bluetooth Company ID `0x05CD` (record `0x01` temperatures in tenths of °C little-endian at slots 2, 3, 4, and 6; record `0x03` battery percent at byte 8).
- **Optional Hub Repeater:** `CQ60-4C-HUB` exposes a single-slot GATT feed (`048a00ff-...` / `048af000-...`) that repeats docked/undocked probes; the ESP32 Grill Box supports an opt-out `Use Chef iQ hub` switch to avoid blocking the vendor phone app.
- **Upgrade Path:** Replace synthetic thermal stages with a full 6-stage hardware bench capture to advance status to `Hardware Verified`.
