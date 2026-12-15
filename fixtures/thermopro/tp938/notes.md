# ThermoPro TP938 / TP920W TempGauge — Capture Notes

- **Provenance:** `reference-spec` derived directly from Braai-AI's hardware-tested ESPHome `braai-box.yaml` TP938 V1.6 protocol implementation.
- **Handshake:** Requires GATT login write (`01 09 8a 7a ...`), init (`41 00 41`), clock sync (`28 04 ...`), unit setting (`20 01 0f 30`), and per-frame ACK (`30 00 30`) on `1086fff1`.
- **Single-Slot GATT Contention:** Yes. While the ESP32 holds the connection, the official ThermoPro app cannot connect.
