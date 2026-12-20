// Passive BLE advertisement capture store for Class A / broadcast multi-brand
// thermometers: Combustion Inc. (0x09C7), Govee H5055 (0xEC88 / 0x88EC / 0x0301 / Govee_H5055),
// Inkbird iBBQ (iBBQ / xBBQ / IBT-*), and Govee H5191 (service UUID 0x9151).
#pragma once

#include <cstdint>
#include <map>
#include <string>
#include <vector>

#include "esphome/core/hal.h"

#if defined(__has_include) && __has_include("drivers/chefiq.h")
#include "drivers/chefiq.h"
#else
#include "chefiq.h"
#endif

namespace grill_box {

static const size_t MAX_PASSIVE_DEVICES = 12;

struct PassiveDevice {
  std::string protocol;
  std::string address;
  std::string company_id;
  std::string local_name;
  std::string raw_hex;
  int rssi = 0;
  uint32_t seen = 0;
};

inline std::map<std::string, PassiveDevice> &passive_devices() {
  static std::map<std::string, PassiveDevice> devices;
  return devices;
}

// The H5191 puts bytes of its own address where the company id goes, so the
// company id is different on each unit. It is known by its 16-bit service UUID.
static const uint16_t GOVEE_H5191_SERVICE_UUID16 = 0x9151;

inline std::string identify_passive_protocol(uint16_t company_id, const std::string &local_name,
                                             size_t data_len, uint16_t service_uuid16 = 0) {
  if (service_uuid16 == GOVEE_H5191_SERVICE_UUID16) {
    return data_len == 20 ? "govee_h5191" : "";
  }
  if (company_id == 0x09C7 && data_len >= 18) return "combustion";
  if ((company_id == 0xEC88 || company_id == 0x88EC || company_id == 0x0301) && data_len >= 14) {
    if (local_name.empty() || local_name.compare(0, 11, "Govee_H5055") == 0 ||
        local_name.compare(0, 7, "GVH5055") == 0) {
      return "govee_h5055";
    }
  }
  if (local_name.compare(0, 11, "Govee_H5055") == 0 || local_name.compare(0, 7, "GVH5055") == 0) {
    if (data_len >= 14) return "govee_h5055";
  }
  if (local_name.compare(0, 4, "iBBQ") == 0 || local_name.compare(0, 4, "xBBQ") == 0 ||
      local_name.compare(0, 4, "IBT-") == 0) {
    if (data_len >= 10) return "inkbird_ibbq";
  }
  return "";
}

inline bool note_passive_mfg(const std::string &address, uint16_t company_id,
                             const std::string &local_name, const std::vector<uint8_t> &data,
                             int rssi = 0, std::string *matched_protocol = nullptr,
                             uint16_t service_uuid16 = 0) {
  if (data.empty() || data.size() > 31) return false;
  std::string proto =
      identify_passive_protocol(company_id, local_name, data.size(), service_uuid16);
  if (proto.empty()) return false;

  auto &all = passive_devices();
  std::string key = proto + "|" + address;
  auto known = all.find(key);
  if (known == all.end() && all.size() >= MAX_PASSIVE_DEVICES) return false;

  uint32_t now = esphome::millis();
  if (now == 0) now = 1;

  char cid[5];
  snprintf(cid, sizeof(cid), "%04x", (unsigned) company_id);
  all[key] = {proto, address, cid, local_name, hex_of(data), rssi, now};
  if (matched_protocol != nullptr) *matched_protocol = proto;
  return true;
}

inline void prune_passive_devices(uint32_t now) {
  auto &all = passive_devices();
  for (auto it = all.begin(); it != all.end();) {
    if (it->second.seen == 0 || now - it->second.seen > PROBE_STALE_MS) {
      it = all.erase(it);
    } else {
      ++it;
    }
  }
}

}  // namespace grill_box
