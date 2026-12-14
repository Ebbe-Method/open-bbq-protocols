# Inkbird iBBQ (IBT-2X / IBT-4XS / IBT-6XS) — Capture Notes

- **Provenance:** `reference-spec` derived from the open iBBQ `0xFFF0`/`0xFFF4` BLE protocol and passive manufacturer data format.
- **Unplugged Sentinel:** Empty probe jacks report `0xFFF6` (`-10` signed int16) or `0xFFFF`, both cleanly filtered by `inkbirdIbbqDecoder`.
- **Passive vs. Active:** Some iBBQ firmware revisions broadcast probe temperatures passively in manufacturer data (`[6-byte MAC][N x int16 LE tenths °C]`), while others require subscribing to GATT characteristic `0xFFF4`. Both transports are supported.
