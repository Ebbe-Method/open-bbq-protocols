# Govee H5055 — Capture Notes

- **Provenance:** `reference-spec` derived from the open-source `govee-ble` / Theengs H5055 passive BLE parser (`<hhhchhh` signed int16 LE in tenths of °C, Company ID `0xEC88` / `0x88EC` / `0x0301`).
- **Protocol Class:** Class A passive broadcast. No GATT connection is required, so the official Govee Home app continues working concurrently.
- **Per-Channel Stable Slots:** Each advertisement carries one pair of independent physical probe jacks (`probe1/2`, `probe3/4`, or `probe5/6`). Consumers should key channels via `deviceSlotKey(address, role)` (`ADDRESS#probeN`) so alternating probe pairs never collide.
