# ESP32 Grill Box Firmware Guide

The modular ESPHome (`2026.11.1`, ESP-IDF) firmware in [`firmware/grill-box/`](../firmware/grill-box/) turns an inexpensive headless **ESP32**, **ESP32-S3**, or **ESP32-C3** board into a multi-brand BLE-to-Wi-Fi bridge with zero configuration editing required.

## 1. Supported Hardware Targets

| Board Overlay | Chip Family | Example Hardware |
|---|---|---|
| [`boards/esp32.yaml`](../firmware/grill-box/boards/esp32.yaml) | `ESP32` | Classic ESP32 DevKit (`esp32dev`, ESP32-WROOM) |
| [`boards/esp32-s3.yaml`](../firmware/grill-box/boards/esp32-s3.yaml) | `ESP32-S3` | ESP32-S3 DevKitC / Seeed XIAO ESP32S3 |
| [`boards/esp32-c3.yaml`](../firmware/grill-box/boards/esp32-c3.yaml) | `ESP32-C3` | ESP32-C3 DevKitM / SuperMini |

All three targets are built in a single CI matrix ([`.github/workflows/firmware.yml`](../.github/workflows/firmware.yml)) and shipped in one multi-chip `esp-web-tools` `manifest.json` plus an ESPHome HTTP OTA `ota-manifest.json`.

## 2. Provisioning & Self-Pairing

1. **Browser Flashing (`esp-web-tools`):** Plug the board into USB and click **Install** in Braai-AI Settings (or any page hosting `manifest.json`).
2. **Wi-Fi Setup:** Configure Wi-Fi directly in the browser via **Improv Serial**, or connect to the open **`Braai Box Setup`** captive portal hotspot.
3. **Self-Pairing:** On first boot, the box generates a 43-character base64url key via hardware RNG (`esp_fill_random`) and announces itself under `braai-box-<6 hex>`. Claim it in Settings — no YAML editing or pasted secrets required.

## 3. Automatic HTTP OTA & Safe Rollback

- Configured with `ota: platform: http_request` + `update: platform: http_request` pointing at `ota-manifest.json`.
- Checks for updates **on boot** (once Wi-Fi connects) and **every 24 hours**.
- Includes an **`Update Now`** button entity for on-demand checks and updates.
- Protected by ESP-IDF bootloader rollback (`safe_mode: boot_is_good_after: 1min`): if a new firmware crashes before staying healthy for 60 seconds, the bootloader automatically rolls back to the previous working slot.

## 4. Multi-Brand BLE Drivers & Single-Slot Contention

- **Chef iQ (`common/drivers/chefiq.h`):** Passively captures `0x05CD` probe broadcasts (`0x01` temps, `0x03` battery) and optionally joins a `CQ60-4C-HUB` with `HubGate` backoff + **`Use Chef iQ hub`** switch.
- **MEATER (`common/drivers/meater.h`):** Auto-detects **Gen 1 (`MEATER` / `MEATER+`, 2 sensors)** and **Gen 2 (`MEATER 2 Plus` / `MEATER Pro`, 6 sensors)** over direct GATT (`a75cc7fc-...`). Rationed by `MeaterGate` exponential backoff (10s try window; 30s → 5min backoff) so passive scanning is never starved, plus a **`Connect to MEATER`** pause switch to release MEATER's single BLE slot for the official vendor app.
- **ThermoPro (`common/drivers/thermopro_tp938.h`):** Auto-discovers `TP938` / `TP920W` gauges, performs login + UTC+8 clock sync + unit config + frame ACKs, and emits both raw hex and normalized gauge telemetry.
- **Passive Multi-Brand Scanner (`common/drivers/passive_scan.h`):** Passively forwards raw broadcasts from **Combustion Inc. (`0x09C7`)**, **Govee (`H5055`)**, and **Inkbird (`iBBQ` / `IBT-*`)** with zero connection contention.

## 5. USB Capture Mode (Track 1 Device Scout Workflow)

Flip the **`USB Capture Mode`** diagnostic switch **ON** (via Home Assistant or ESPHome API) while connected to your computer over USB. Every heard advertisement and GATT notification is printed as a structured single-line JSON record:

```text
BBQ_CAPTURE_V1 {"protocol":"meater","address":"AA:BB:...","transport":"gatt_notify","sourceId":"7edda774-045e-4bbf-909b-45d1991a2876","rawHex":"c003c80030000000","rssi":-64}
```

Pipe the USB serial log straight into `@open-bbq/capture-cli`:

```bash
npx bbq-capture guide --serial-log capture.log
```

## 6. Local Development & Testing

```bash
# Run host C++ unit tests (-Wall -Werror)
npm run test:firmware

# Compile a board locally with ESPHome 2026.11.1
esphome compile firmware/grill-box/boards/esp32.yaml
esphome compile firmware/grill-box/boards/esp32-s3.yaml
esphome compile firmware/grill-box/boards/esp32-c3.yaml
```
