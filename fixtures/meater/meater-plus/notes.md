# MEATER / MEATER+ (Gen 1) — Capture Notes

- **Provenance:** `reference-spec` (generated from the widely documented MEATER Gen 1 GATT `7edda774` 1/16°C + ambient compensation formula). Pending live hardware capture for `Hardware Verified` promotion.
- **Single-Slot GATT Contention:** Yes. MEATER probes allow only one active BLE client at a time. The ESP32 Grill Box includes an exponential backoff `MeaterGate` and a **`Connect to MEATER`** pause switch so users can yield the BLE slot to the official MEATER app.
- **Thermal Limit:** Keep Gen 1 internal tip below 195°F (90°C) on the bench; ambient cap limit is 527°F (275°C).
