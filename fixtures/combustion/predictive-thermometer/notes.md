# Combustion Inc. Predictive Thermometer — Capture Notes

- **Provenance:** `reference-spec` generated directly from Combustion Inc.'s official public Probe BLE Specification (`combustion-inc/combustion-documentation`, Company ID `0x09C7`).
- **Sensor Encoding:** 8 sensors (T1..T8 mapped to `tip`, `ring1`, `ring2`, `ring3`, `ring4`, `internal`, `surface`, `ambient`, matching Braai-AI PR #375) packed tightly into 104 bits (13 bytes, LSB-first) using the official probe resolution `(raw * 0.05) - 20°C` (valid raw `1..8190`, range `-19.95°C..+389.50°C`; raw `0` or `0x1FFF` = unmeasured).
- **Protocol Class:** Class A passive broadcast. No BLE connection needed; multiple receivers (official app, Display, ESP32 Grill Box) can listen simultaneously.
