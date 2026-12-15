// Open BBQ Protocols — Multi-Brand ESP32 Grill Box Core Router & Uploader.
// Keeps per-brand driver state fresh, emits backward-compatible additive v2 JSON
// payloads to grill-box-ingest, and formats USB Capture Mode serial lines.
#pragma once

#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "esp_random.h"
#include "esphome/core/hal.h"

#if defined(__has_include) && __has_include("drivers/chefiq.h")
#include "drivers/chefiq.h"
#include "drivers/meater.h"
#include "drivers/passive_scan.h"
#include "drivers/thermopro_tp938.h"
#else
#include "chefiq.h"
#include "meater.h"
#include "passive_scan.h"
#include "thermopro_tp938.h"
#endif

namespace grill_box {

inline std::string json_escape(const std::string &in) {
  std::string out;
  out.reserve(in.size());
  for (char c : in) {
    if (c == '"' || c == '\\') {
      out += '\\';
      out += c;
    } else if ((unsigned char) c >= 0x20) {
      out += c;
    }
  }
  return out;
}

// A self-pairing box makes its own account key on first boot: 32 random bytes
// as 43 base64url characters, matching the Braai Settings key shape.
inline std::string new_key() {
  static const char *alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  uint8_t raw[33] = {0};
  esp_fill_random(raw, 32);
  std::string out;
  out.reserve(44);
  for (int i = 0; i < 33; i += 3) {
    uint32_t chunk = (raw[i] << 16) | (raw[i + 1] << 8) | raw[i + 2];
    out += alphabet[(chunk >> 18) & 63];
    out += alphabet[(chunk >> 12) & 63];
    out += alphabet[(chunk >> 6) & 63];
    out += alphabet[chunk & 63];
  }
  return out.substr(0, 43);
}

inline const char *bearer(const std::string &key) {
  static std::string header;
  header = "Bearer " + key;
  return header.c_str();
}

// Formats a single-line USB Capture Mode record consumed by `@open-bbq/capture-cli`.
inline std::string format_usb_capture_line(const std::string &protocol, const std::string &address,
                                           const std::string &transport, const std::string &raw_hex,
                                           const std::string &company_id = "",
                                           const std::string &source_id = "", int rssi = 0) {
  std::string out = "BBQ_CAPTURE_V1 {\"protocol\":\"" + json_escape(protocol) + "\",\"address\":\"" +
                    json_escape(address) + "\",\"transport\":\"" + json_escape(transport) +
                    "\",\"rawHex\":\"" + json_escape(raw_hex) + "\"";
  if (!company_id.empty()) out += ",\"companyId\":\"" + json_escape(company_id) + "\"";
  if (!source_id.empty()) out += ",\"sourceId\":\"" + json_escape(source_id) + "\"";
  if (rssi != 0) {
    char buf[24];
    snprintf(buf, sizeof(buf), ",\"rssi\":%d", rssi);
    out += buf;
  }
  out += "}";
  return out;
}

// Build additive v2 JSON body (schemaVersion: 2, firmwareVersion, chipFamily, devices[])
// while preserving 100% backward compatibility with legacy v1 { name?, gauge, chefiq }.
inline std::string body(bool gauge_ok, float gauge_f, float battery, const char *name = nullptr,
                        bool *has_data = nullptr, const char *firmware_version = "2.0.0",
                        const char *chip_family = "ESP32") {
  auto &chefiq_all = probes();
  uint32_t now = esphome::millis();
  for (auto it = chefiq_all.begin(); it != chefiq_all.end();) {
    if (it->second.seen == 0 || now - it->second.seen > PROBE_STALE_MS) {
      it = chefiq_all.erase(it);
    } else {
      ++it;
    }
  }
  prune_passive_devices(now);

  gauge_ok = gauge_ok && !std::isnan(gauge_f);
  bool any_chefiq = false;
  for (auto &entry : chefiq_all) {
    if (!entry.second.payload.empty()) any_chefiq = true;
  }
  bool has_meater = meater_is_fresh(now);
  bool has_passive = !passive_devices().empty();
  bool any_reading = gauge_ok || any_chefiq || has_meater || has_passive;

  if (has_data != nullptr) *has_data = any_reading;
  if (!any_reading && name == nullptr) return "";

  std::string out = "{\"schemaVersion\":2,";
  if (name != nullptr) out += "\"name\":\"" + json_escape(name) + "\",";
  if (firmware_version != nullptr) {
    out += "\"firmwareVersion\":\"" + json_escape(firmware_version) + "\",";
  }
  if (chip_family != nullptr) {
    out += "\"chipFamily\":\"" + json_escape(chip_family) + "\",";
  }

  char number[64];

  // Legacy v1 gauge field (kept for seamless backward compatibility)
  if (gauge_ok) {
    snprintf(number, sizeof(number), "\"gauge\":{\"temperatureF\":%.1f", gauge_f);
    out += number;
    if (!std::isnan(battery)) {
      snprintf(number, sizeof(number), ",\"battery\":%d", (int) battery);
      out += number;
    }
    out += "},";
  }

  // Legacy v1 chefiq array (kept for seamless backward compatibility)
  out += "\"chefiq\":[";
  bool first_chefiq = true;
  for (auto &entry : chefiq_all) {
    if (entry.second.payload.empty()) continue;
    if (!first_chefiq) out += ",";
    first_chefiq = false;
    out += "{\"address\":\"" + json_escape(entry.first) + "\",\"payload\":\"" +
           json_escape(entry.second.payload) + "\"";
    if (entry.second.battery >= 0 && entry.second.battery <= 100) {
      snprintf(number, sizeof(number), ",\"battery\":%d", entry.second.battery);
      out += number;
    }
    if (!entry.second.status.empty()) {
      out += ",\"status\":\"" + json_escape(entry.second.status) + "\"";
    }
    out += "}";
  }
  out += "],\"devices\":[";

  bool first_dev = true;
  auto append_comma = [&]() {
    if (!first_dev) out += ",";
    first_dev = false;
  };

  // 1. ThermoPro TP938 gauge in devices[]
  if (gauge_ok) {
    append_comma();
    const Tp938State &tp = tp938_state();
    std::string tp_addr = tp.address.empty() ? "00:00:00:00:00:00" : tp.address;
    float temp_c = (gauge_f - 32.0f) * 5.0f / 9.0f;
    out += "{\"protocol\":\"thermopro_tp938\",\"address\":\"" + json_escape(tp_addr) +
           "\",\"transport\":\"gatt_notify\",\"sourceId\":\"" + std::string(TP938_NOTIFY_CHAR_UUID) +
           "\"";
    if (!tp.raw_hex.empty()) out += ",\"rawHex\":\"" + json_escape(tp.raw_hex) + "\"";
    snprintf(number, sizeof(number), "%.2f", (double) temp_c);
    out += ",\"normalized\":{\"kind\":\"gauge\",\"sensors\":[{\"slot\":\"grill\",\"tempC\":";
    out += number;
    out += "}]}";
    if (!std::isnan(battery)) {
      snprintf(number, sizeof(number), ",\"battery\":%d", (int) battery);
      out += number;
    }
    out += "}";
  }

  // 2. Chef iQ probes in devices[]
  for (auto &entry : chefiq_all) {
    if (entry.second.payload.empty()) continue;
    append_comma();
    out += "{\"protocol\":\"chefiq\",\"address\":\"" + json_escape(entry.first) +
           "\",\"transport\":\"ble_mfg\",\"companyId\":\"05cd\",\"rawHex\":\"" +
           json_escape(entry.second.payload) + "\"";
    if (!entry.second.status.empty()) {
      out += ",\"statusHex\":\"" + json_escape(entry.second.status) + "\"";
    }
    if (entry.second.battery >= 0 && entry.second.battery <= 100) {
      snprintf(number, sizeof(number), ",\"battery\":%d", entry.second.battery);
      out += number;
    }
    if (entry.second.rssi != 0) {
      snprintf(number, sizeof(number), ",\"rssi\":%d", entry.second.rssi);
      out += number;
    }
    out += "}";
  }

  // 3. MEATER Gen 1 / Gen 2 probe in devices[]
  if (has_meater) {
    append_comma();
    const MeaterState &m = meater_state();
    const char *proto = m.generation == 2 ? "meater2" : "meater";
    const std::string svc = m.service_uuid.empty()
                                ? std::string(m.generation == 2 ? MEATER_GEN2_SERVICE_UUID
                                                                : MEATER_SERVICE_UUID)
                                : m.service_uuid;
    out += "{\"protocol\":\"" + std::string(proto) + "\",\"address\":\"" + json_escape(m.address) +
           "\",\"transport\":\"gatt_notify\",\"serviceUuid\":\"" + json_escape(svc) +
           "\",\"sourceId\":\"" + std::string(MEATER_TEMP_CHAR_UUID) + "\"";
    if (!m.local_name.empty()) {
      out += ",\"localName\":\"" + json_escape(m.local_name) + "\"";
    }
    out += ",\"rawHex\":\"" + json_escape(m.raw_hex) + "\"";
    if (m.battery >= 0 && m.battery <= 100) {
      snprintf(number, sizeof(number), ",\"battery\":%d", m.battery);
      out += number;
    }
    if (!m.firmware_rev.empty()) {
      out += ",\"firmwareRev\":\"" + json_escape(m.firmware_rev) + "\"";
    }
    if (m.rssi != 0) {
      snprintf(number, sizeof(number), ",\"rssi\":%d", m.rssi);
      out += number;
    }
    out += "}";
  }

  // 4. Passive Govee / Inkbird / Combustion devices in devices[]
  for (auto &entry : passive_devices()) {
    const PassiveDevice &d = entry.second;
    append_comma();
    out += "{\"protocol\":\"" + json_escape(d.protocol) + "\",\"address\":\"" +
           json_escape(d.address) + "\",\"transport\":\"ble_mfg\"";
    if (!d.company_id.empty()) out += ",\"companyId\":\"" + json_escape(d.company_id) + "\"";
    if (!d.local_name.empty()) out += ",\"localName\":\"" + json_escape(d.local_name) + "\"";
    out += ",\"rawHex\":\"" + json_escape(d.raw_hex) + "\"";
    if (d.rssi != 0) {
      snprintf(number, sizeof(number), ",\"rssi\":%d", d.rssi);
      out += number;
    }
    out += "}";
  }

  out += "]}";
  return out;
}

}  // namespace grill_box
