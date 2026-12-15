// Host stand-in for the ESP-IDF header, for test/grill_box_test.cpp.
#pragma once
#include <cstddef>
#include <cstdint>

inline void esp_fill_random(void *out, size_t length) {
  for (size_t i = 0; i < length; i++) {
    static_cast<uint8_t *>(out)[i] = (uint8_t) (i * 37 + 11);
  }
}
