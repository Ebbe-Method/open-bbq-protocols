// ThermoPro TP938 / TP920W TempGauge BLE GATT telemetry parser and state store.
// Preserves exact Braai-AI 0x30 BCD tenths-°C parsing and clock sync framing.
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

inline constexpr const char *TP938_SERVICE_UUID = "1086fff0-3343-4817-8bb2-b32206336ce8";
inline constexpr const char *TP938_WRITE_CHAR_UUID = "1086fff1-3343-4817-8bb2-b32206336ce8";
inline constexpr const char *TP938_NOTIFY_CHAR_UUID = "1086fff2-3343-4817-8bb2-b32206336ce8";

struct Tp938Reading {
  bool valid = false;
  float temp_c = NAN;
  float temp_f = NAN;
  int battery = -1;
};

struct Tp938State {
  std::string address;
  std::string raw_hex;
  float temp_c = NAN;
  float temp_f = NAN;
  int battery = -1;
  uint32_t seen = 0;
};

inline Tp938State &tp938_state() {
  static Tp938State state;
  return state;
}

inline bool is_tp938_name(const std::string &name) {
  return (name.size() >= 5 && name.compare(0, 5, "TP938") == 0) ||
         (name.size() >= 5 && name.compare(0, 5, "TP920") == 0);
}

// Frame: [0x30][len][battery][...][bcd_hi][bcd_lo][checksum]
inline Tp938Reading parse_tp938_frame(const std::vector<uint8_t> &x) {
  Tp938Reading out;
  if (x.size() < 8 || x[0] != 0x30) return out;
  size_t end = 2 + x[1];
  if (x.size() <= end || end < 7) return out;
  uint8_t sum = 0;
  for (size_t i = 0; i < end; i++) sum = (uint8_t) (sum + x[i]);
  if (sum != x[end]) return out;

  uint8_t d[4] = {(uint8_t) (x[5] >> 4), (uint8_t) (x[5] & 0x0F), (uint8_t) (x[6] >> 4),
                  (uint8_t) (x[6] & 0x0F)};
  for (uint8_t v : d) {
    if (v > 9) return out;
  }
  out.temp_c = (d[0] * 1000 + d[1] * 100 + d[2] * 10 + d[3]) / 10.0f;
  out.temp_f = out.temp_c * 9.0f / 5.0f + 32.0f;
  out.battery = x[2] <= 100 ? x[2] : -1;
  out.valid = true;
  return out;
}

inline Tp938Reading tp938_note(const std::string &address, const std::vector<uint8_t> &x) {
  Tp938Reading parsed = parse_tp938_frame(x);
  if (!parsed.valid) return parsed;
  Tp938State &st = tp938_state();
  uint32_t now = esphome::millis();
  if (now == 0) now = 1;
  st.address = address;
  st.raw_hex = hex_of(x);
  st.temp_c = parsed.temp_c;
  st.temp_f = parsed.temp_f;
  if (parsed.battery >= 0) st.battery = parsed.battery;
  st.seen = now;
  return parsed;
}

// Build UTC+8 clock sync frame (seconds since 2020-01-01).
inline std::vector<uint8_t> tp938_clock_frame(uint64_t utc_timestamp) {
  uint32_t s = 0;
  if (utc_timestamp > 1577836800ULL) {
    s = (uint32_t) (utc_timestamp - 1577836800ULL + 8 * 3600);
  }
  std::vector<uint8_t> f = {0x28, 0x04, (uint8_t) (s >> 24), (uint8_t) (s >> 16),
                            (uint8_t) (s >> 8), (uint8_t) s};
  uint8_t sum = 0;
  for (uint8_t b : f) sum = (uint8_t) (sum + b);
  f.push_back(sum);
  return f;
}

}  // namespace grill_box
