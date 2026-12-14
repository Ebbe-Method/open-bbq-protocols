// MEATER Gen 1 (MEATER / MEATER+, 2 sensors) and Gen 2 (MEATER 2 Plus / MEATER Pro,
// 6 sensors) BLE GATT driver with auto-detection, exponential backoff gate, and
// raw-hex forwarding to @open-bbq/protocols.
#pragma once

#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

#include "esphome/core/hal.h"

#if defined(__has_include) && __has_include("drivers/chefiq.h")
#include "drivers/chefiq.h"
#else
#include "chefiq.h"
#endif

namespace grill_box {

inline constexpr const char *MEATER_SERVICE_UUID = "a75cc7fc-c956-488f-ac2a-2dbc08b63a04";
inline constexpr const char *MEATER_TEMP_CHAR_UUID = "7edda774-045e-4bbf-909b-45d1991a2876";
inline constexpr const char *MEATER_BATTERY_CHAR_UUID = "2adb4877-68d8-4884-bd3c-d83853bf27b8";

struct MeaterState {
  std::string address;
  std::string raw_hex;
  std::string firmware_rev;
  int battery = -1;
  int rssi = 0;
  uint8_t generation = 1;  // 1 = 2-sensor Gen 1, 2 = 6-sensor Gen 2 / Pro
  float tip_f = NAN;
  float ambient_f = NAN;
  uint32_t seen = 0;
};

inline MeaterState &meater_state() {
  static MeaterState state;
  return state;
}

inline BackoffGate &meater_gate() {
  static BackoffGate gate;
  return gate;
}

inline bool meater_try() { return gate_try(meater_gate()); }
inline bool meater_stand_down(bool idle) { return gate_stand_down(meater_gate(), idle); }
inline void meater_working() { gate_working(meater_gate()); }
inline void meater_reset() { gate_reset(meater_gate()); }

inline bool is_meater_name(const std::string &name) {
  if (name.size() < 6) return false;
  return name.compare(0, 6, "MEATER") == 0;
}

// Decode MEATER battery characteristic 2adb4877 (Gen 1: 0..10 in 10% steps; Gen 2: direct 0..100).
inline int decode_meater_battery(const std::vector<uint8_t> &data) {
  if (data.empty()) return -1;
  uint16_t raw = data.size() >= 2 ? (uint16_t) (data[0] | (data[1] << 8)) : data[0];
  if (raw <= 10) return raw * 10;
  if (raw <= 100) return raw;
  return -1;
}

// Auto-detect Gen 1 vs Gen 2 / Pro by payload length (>=12 bytes => 6 sensors) or firmware rev.
inline uint8_t detect_meater_generation(size_t payload_len, const std::string &fw_rev) {
  if (payload_len >= 12) return 2;
  if (fw_rev.size() >= 2) {
    char major = (fw_rev[0] == 'v' || fw_rev[0] == 'V') ? fw_rev[1] : fw_rev[0];
    if (major == '2' || major == '3') return 2;
  }
  return 1;
}

inline bool meater_note_temp(const std::string &address, const std::vector<uint8_t> &data,
                             int rssi = 0) {
  if (data.size() < 6 || data.size() > 32) return false;
  MeaterState &st = meater_state();
  uint32_t now = esphome::millis();
  if (now == 0) now = 1;

  st.address = address;
  st.raw_hex = hex_of(data);
  if (rssi != 0) st.rssi = rssi;
  st.seen = now;
  st.generation = detect_meater_generation(data.size(), st.firmware_rev);

  uint16_t tip_raw = (uint16_t) (data[0] | (data[1] << 8));
  if (tip_raw != 0x0000 && tip_raw != 0xFFFF) {
    float tip_c = (tip_raw + 8.0f) / 16.0f;
    st.tip_f = tip_c * 9.0f / 5.0f + 32.0f;
  } else {
    st.tip_f = NAN;
  }

  if (st.generation == 2 && data.size() >= 12) {
    // Provisional 6th sensor slot (bytes 10..11) for local Home Assistant display.
    // Raw bytes are always forwarded untouched to @open-bbq/protocols.
    uint16_t amb_raw = (uint16_t) (data[10] | (data[11] << 8));
    if (amb_raw != 0x0000 && amb_raw != 0xFFFF) {
      float amb_c = (amb_raw + 8.0f) / 16.0f;
      st.ambient_f = amb_c * 9.0f / 5.0f + 32.0f;
    } else {
      st.ambient_f = NAN;
    }
  } else if (tip_raw != 0x0000 && tip_raw != 0xFFFF) {
    uint16_t ra = (uint16_t) (data[2] | (data[3] << 8));
    uint16_t oa = (uint16_t) (data[4] | (data[5] << 8));
    if (ra != 0xFFFF && oa != 0xFFFF) {
      uint16_t min_val = oa < 48 ? oa : 48;
      float delta = (((float) ra - (float) min_val) * 16.0f * 589.0f) / 1487.0f;
      if (delta < 0.0f) delta = 0.0f;
      float amb_c = ((float) tip_raw + delta + 8.0f) / 16.0f;
      st.ambient_f = amb_c * 9.0f / 5.0f + 32.0f;
    } else {
      st.ambient_f = NAN;
    }
  } else {
    st.ambient_f = NAN;
  }

  meater_working();
  return true;
}

inline int meater_note_battery(const std::vector<uint8_t> &data) {
  int pct = decode_meater_battery(data);
  if (pct >= 0) meater_state().battery = pct;
  return pct;
}

inline void meater_note_firmware(const std::string &fw_rev) {
  MeaterState &st = meater_state();
  st.firmware_rev = fw_rev;
  if (!st.raw_hex.empty()) {
    st.generation = detect_meater_generation(st.raw_hex.size() / 2, fw_rev);
  }
}

inline bool meater_is_fresh(uint32_t now) {
  const MeaterState &st = meater_state();
  return st.seen != 0 && !st.raw_hex.empty() && (now - st.seen <= PROBE_STALE_MS);
}

}  // namespace grill_box
