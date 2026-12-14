// Modular Chef iQ CQ60 passive broadcast (0x05CD) and CQ60-4C-HUB GATT repeater
// driver. Preserves exact Braai-AI wire compatibility and HubGate backoff logic.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "esphome/core/hal.h"

namespace grill_box {

static const uint32_t PROBE_STALE_MS = 60000;
static const size_t MAX_PROBES = 8;
// A probe the box hears first-hand is not overwritten by the hub's slower copy.
static const uint32_t DIRECT_FRESH_MS = 20000;

struct Probe {
  std::string payload;
  uint32_t seen;
  // When the probe's own broadcast was last heard; 0 if only the hub reports it.
  uint32_t heard;
  // Type 0x03 status record, and the battery percent from it or from a hub field. -1 unknown.
  std::string status;
  int battery;
  int rssi;
};

inline std::string hex_of(const std::vector<uint8_t> &data) {
  std::string hex;
  hex.reserve(data.size() * 2);
  char byte[3];
  for (uint8_t value : data) {
    snprintf(byte, sizeof(byte), "%02x", value);
    hex += byte;
  }
  return hex;
}

inline std::map<std::string, Probe> &probes() {
  static std::map<std::string, Probe> seen;
  return seen;
}

// Record type 0x01 carries the temperatures; type 0x03 carries status/battery.
inline bool note(const std::string &address, const std::vector<uint8_t> &data, bool direct = true,
                 int rssi = 0) {
  if (data.empty() || data.size() > 31) return false;
  auto &all = probes();
  auto known = all.find(address);
  uint32_t now = esphome::millis();
  if (now == 0) now = 1;
  // Status record: keep the battery without replacing a temperature payload.
  if (data[0] == 0x03 && data.size() >= 9) {
    if (known == all.end() && all.size() >= MAX_PROBES) return false;
    int battery = data[8] <= 100 ? data[8] : -1;
    // Battery-only records must not refresh temperature freshness.
    if (known == all.end()) {
      all[address] = {"", 0, 0, hex_of(data), battery, rssi};
      return true;
    }
    known->second.status = hex_of(data);
    if (battery >= 0) known->second.battery = battery;
    if (rssi != 0) known->second.rssi = rssi;
    return true;
  }
  if (data.size() < 16 || data[0] != 0x01) return false;
  if (known == all.end() && all.size() >= MAX_PROBES) return false;
  uint32_t heard = direct ? now : 0;
  if (!direct && known != all.end() && known->second.heard != 0) {
    if (now - known->second.heard < DIRECT_FRESH_MS) return false;
  }
  std::string status = known == all.end() ? "" : known->second.status;
  int battery = known == all.end() ? -1 : known->second.battery;
  int prev_rssi = known == all.end() ? 0 : known->second.rssi;
  all[address] = {hex_of(data), now, heard, status, battery, rssi != 0 ? rssi : prev_rssi};
  return true;
}

struct HubProbe {
  uint8_t mac[6] = {};
  bool has_mac = false;
  bool out = false;
  int battery = -1;
  float fahrenheit[16] = {};
  bool has[16] = {};
};

inline bool commit_hub_probe(const HubProbe &probe, bool *report) {
  if (!probe.has_mac) return false;
  bool described = probe.has[0x28 - 0x20];
  if (report != nullptr && described) *report = true;
  if (!probe.out || !described) return false;
  static const uint8_t SLOT_TAGS[7] = {0x2c, 0x24, 0x28, 0x29, 0x2a, 0x2b, 0x2c};
  std::vector<uint8_t> record = {0x01, 0x50};
  for (uint8_t tag : SLOT_TAGS) {
    uint16_t raw = 0x7FFF;
    float f = probe.fahrenheit[tag - 0x20];
    if (probe.has[tag - 0x20] && f >= 32.0f && f <= 600.0f) {
      raw = (uint16_t) lroundf((f - 32.0f) * 50.0f / 9.0f);
    }
    record.push_back(raw & 0xFF);
    record.push_back(raw >> 8);
  }
  record.push_back(0);
  record.push_back(0);
  char address[18];
  snprintf(address, sizeof(address), "%02X:%02X:%02X:%02X:%02X:%02X", probe.mac[0], probe.mac[1],
           probe.mac[2], probe.mac[3], probe.mac[4], probe.mac[5]);
  bool kept = note(address, record, false);
  if (kept && probe.battery >= 0) probes()[address].battery = probe.battery;
  return kept;
}

inline bool hub_note(const std::vector<uint8_t> &data, bool *report = nullptr) {
  if (report != nullptr) *report = false;
  HubProbe current;
  bool any = false;
  for (size_t i = 0; i + 4 <= data.size();) {
    uint8_t tag = data[i], type = data[i + 2], length = data[i + 3];
    if (i + 4 + length > data.size()) return any;
    const uint8_t *value = &data[i + 4];
    if (tag == 0x10 && length == 6) {
      if (current.has_mac) any = commit_hub_probe(current, report) || any;
      current = HubProbe();
      memcpy(current.mac, value, 6);
      current.has_mac = true;
    } else if (tag == 0x20 && length == 1) {
      current.out = value[0] == 1;
    } else if (tag == 0x22 && length == 1 && value[0] <= 100) {
      current.battery = value[0];
    } else if (tag >= 0x20 && tag < 0x30 && type == 0x09 && length == 4) {
      memcpy(&current.fahrenheit[tag - 0x20], value, 4);
      current.has[tag - 0x20] = true;
    }
    i += 4 + length;
  }
  return commit_hub_probe(current, report) || any;
}

// Shared exponential backoff gate for single-slot GATT peripherals (Chef iQ hub & MEATER).
static const uint32_t HUB_TRY_MS = 10000;
static const uint32_t HUB_WAIT_MIN_MS = 30000;
static const uint32_t HUB_WAIT_MAX_MS = 300000;

struct BackoffGate {
  bool trying = false;
  bool tried = false;
  uint32_t since = 0;
  uint32_t wait = 0;
};

using HubGate = BackoffGate;

inline bool gate_try(BackoffGate &gate) {
  uint32_t now = esphome::millis();
  if (gate.trying) return false;
  if (gate.tried && now - gate.since < gate.wait) return false;
  gate.wait = gate.wait == 0 ? HUB_WAIT_MIN_MS : std::min(gate.wait * 2, HUB_WAIT_MAX_MS);
  gate.trying = true;
  gate.tried = true;
  gate.since = now;
  return true;
}

inline bool gate_stand_down(BackoffGate &gate, bool idle) {
  if (!gate.trying || !idle || esphome::millis() - gate.since < HUB_TRY_MS) return false;
  gate.trying = false;
  return true;
}

inline void gate_working(BackoffGate &gate) { gate.wait = 0; }
inline void gate_reset(BackoffGate &gate) { gate = BackoffGate(); }

inline HubGate &hub_gate() {
  static HubGate gate;
  return gate;
}

inline bool hub_try() { return gate_try(hub_gate()); }
inline bool hub_stand_down(bool idle) { return gate_stand_down(hub_gate(), idle); }
inline void hub_working() { gate_working(hub_gate()); }
inline void hub_reset() { gate_reset(hub_gate()); }

}  // namespace grill_box
