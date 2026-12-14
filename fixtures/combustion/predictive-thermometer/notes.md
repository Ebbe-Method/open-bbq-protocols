# Combustion Inc. Predictive Thermometer — Capture Notes

- **Provenance:** `reference-spec` generated directly from Combustion Inc.'s official public Probe BLE Specification (`combustion-inc/combustion-documentation`, Company ID `0x09C7`).
- **Sensor Encoding:** 8 sensors (T1..T8 mapped to `tip`, `internal`, `ring1`, `ring2`, `ring3`, `ring4`, `surface`, `ambient`) packed tightly into 104 bits (13 bytes, LSB-first) using the official probe resolution `(raw * 0.05) - 20°C` (valid raw `1..8191`, range `-19.95°C..+389.55°C`; raw `0` = invalid/unmeasured). Note that `0.1°C/LSB` in Combustion's documentation applies only to Engine/prediction setpoints, not T1..T8 probe sensors.
- **Protocol Class:** Class A passive broadcast. No BLE connection needed; multiple receivers (official app, Display, ESP32 Grill Box) can listen simultaneously.
