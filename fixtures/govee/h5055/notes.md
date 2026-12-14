# Govee H5055 — Capture Notes

- **Provenance:** `reference-spec` derived from the open-source `govee-ble` H5055 passive BLE parser (`SIX_PROBES_MAPPING` + `<hhhchhh` packed structure).
- **Protocol Class:** Class A passive broadcast. No GATT connection is required, so the official Govee Home app continues working concurrently.
- **Channel Multiplexing:** Each advertisement carries one pair of channels (`probe1/2`, `probe3/4`, or `probe5/6`) selected by `data[3] & 0xC0`. Unplugged ports are masked out via the low 6 bits of `data[3]` and/or `0xFFFF` (`-1`).
