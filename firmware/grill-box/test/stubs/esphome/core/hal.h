// Host stand-in for ESPHome's clock, for test/grill_box_test.cpp.
#pragma once
#include <cstdint>

namespace esphome {
inline uint32_t &test_clock() {
  static uint32_t now = 1000;
  return now;
}
inline uint32_t millis() { return test_clock(); }
}  // namespace esphome
