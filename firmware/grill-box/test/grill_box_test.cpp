// Host C++ unit tests for firmware/grill-box/common/grill_box.h and all modular drivers:
//   g++ -std=c++17 -Wall -Werror -I firmware/grill-box/test/stubs -I firmware/grill-box/common firmware/grill-box/test/grill_box_test.cpp -o /tmp/grill_box_test && /tmp/grill_box_test
#include <cmath>
#include <cstdlib>
#include <iostream>

#include "grill_box.h"

static int failures = 0;

static void check(bool ok, const char *what) {
  if (!ok) {
    std::cerr << "FAIL: " << what << "\n";
    failures++;
  }
}

static std::vector<uint8_t> bytes(const std::string &hex) {
  std::vector<uint8_t> out;
  for (size_t i = 0; i + 1 < hex.size(); i += 2) {
    out.push_back((uint8_t) strtol(hex.substr(i, 2).c_str(), nullptr, 16));
  }
  return out;
}

static const char *HUB_OUT =
    "10000d06f2fdddb5a1b1190002010018000001011d00000100200000010112000201000000060408ab0d6b21000101e42200020164"
    "23000904cdcca44224000904295c914225000904ec5195422600000100270000010028000904295c9142290009047b1492422a0009"
    "047b1492422b000904a47092422c000904ec519542";
static const char *DIRECT = "0150ed00e200e200e300e400e400ed003916";
static const char *HUB_DOCKED =
    "10000d06c9611d2cefd5190002010118000001011d00000100200000010012000201000000060405ab0d6b21000101002200020164"
    "2300090400009a4224000904713d9442250009040ad78e422600000100270000010028000904ec5195422900090414ae95422a0009"
    "04713d94422b000904a47092422c0009040ad78e42";

int main() {
  auto &all = grill_box::probes();
  uint32_t &clock = esphome::test_clock();

  // --- 1. Chef iQ direct + hub compatibility (preserved from Braai-AI) ---
  check(!grill_box::hub_note(bytes(HUB_DOCKED)), "a docked probe is skipped");
  bool report = false;
  grill_box::hub_note(bytes(HUB_DOCKED), &report);
  check(report, "a docked probe still counts as a probe report");
  grill_box::hub_note({0x30, 0x00, 0x00, 0x01, 0x05}, &report);
  check(!report, "a notification without a probe is not a report");
  check(all.empty(), "nothing stored for a docked probe");

  check(grill_box::hub_note(bytes(HUB_OUT)), "an undocked probe is stored");
  check(all.count("F2:FD:DD:B5:A1:B1") == 1, "stored under the probe's address");
  check(all["F2:FD:DD:B5:A1:B1"].battery == 100, "the hub field 0x22 is the battery percent");
  check(all["F2:FD:DD:B5:A1:B1"].payload == "0150ed00e200e200e400e400e500ed000000",
        "hub reading takes the broadcast's shape");

  check(grill_box::note("F2:FD:DD:B5:A1:B1", bytes(DIRECT)), "the direct broadcast is stored");
  clock += 5000;
  check(!grill_box::hub_note(bytes(HUB_OUT), &report),
        "the hub does not overwrite a fresh direct reading");
  check(report, "still counted as heard from the hub");
  check(all["F2:FD:DD:B5:A1:B1"].payload == DIRECT, "the direct reading is kept");
  clock += grill_box::DIRECT_FRESH_MS;
  check(grill_box::hub_note(bytes(HUB_OUT)), "hub takes over once direct broadcast goes quiet");
  check(grill_box::note("F2:FD:DD:B5:A1:B1", bytes(DIRECT)), "direct broadcast replaces hub copy");
  check(grill_box::note("F2:FD:DD:B5:A1:B1", bytes("0350f2fdddb5a1b1520100")), "status record kept");
  check(all["F2:FD:DD:B5:A1:B1"].battery == 0x52, "battery comes from status record");

  // --- 2. HubGate & MeaterGate exponential backoff ---
  check(grill_box::hub_try(), "first hub beacon starts a try");
  check(!grill_box::hub_try(), "one try at a time");
  clock += grill_box::HUB_TRY_MS;
  check(grill_box::hub_stand_down(true), "idle link after try gives scan back");
  clock += grill_box::HUB_WAIT_MIN_MS;
  check(grill_box::hub_try(), "retry after min wait");
  grill_box::hub_working();
  grill_box::hub_reset();

  check(grill_box::meater_try(), "first MEATER adv starts a try");
  check(!grill_box::meater_try(), "MEATER one try at a time");
  clock += grill_box::HUB_TRY_MS;
  check(grill_box::meater_stand_down(true), "idle MEATER link yields scan");
  check(!grill_box::meater_try(), "MEATER waits during backoff");
  clock += grill_box::HUB_WAIT_MIN_MS;
  check(grill_box::meater_try(), "MEATER retries after backoff");
  grill_box::meater_reset();

  // --- 3. MEATER Gen 1 & Gen 2 auto-detect ---
  check(grill_box::is_meater_name("MEATER"), "recognizes MEATER name");
  check(grill_box::is_meater_name("MEATER+"), "recognizes MEATER+ name");
  check(!grill_box::is_meater_name("TP938"), "does not confuse TP938 for MEATER");
  check(grill_box::meater_note_battery(bytes("0900")) == 90, "Gen 1 MEATER battery = 90%");
  check(grill_box::meater_note_battery(bytes("5500")) == 85, "Direct MEATER battery = 85%");

  check(grill_box::meater_note_temp("02:4D:45:41:01:01", bytes("c003c80030000000"), -68),
        "Gen 1 MEATER 8-byte payload noted");
  check(grill_box::meater_state().generation == 1, "8-byte payload detected as Gen 1");
  check(std::fabs(grill_box::meater_state().tip_f - 140.9f) < 0.2f, "Gen 1 tip temp ~140.9F");
  check(std::fabs(grill_box::meater_state().ambient_f - 249.3f) < 0.5f,
        "Gen 1 ambient temp ~249.3F");

  // Gen 2 / Pro 12-byte 6-sensor signed 1/32°C payload auto-detect + Gen 2 service UUID c9e2746c
  // [tip=-5.0C (-160=0xFF60), r1=10C, r2=25C, r3=45C, r4=60C (1920=0x0780), ambient=350.0C (11200=0x2BC0)]
  check(grill_box::meater_note_temp("02:4D:45:41:02:01", bytes("60ff40012003a0058007c02b"), -62,
                                    grill_box::MEATER_GEN2_SERVICE_UUID, "MEATER 2 Plus"),
        "Gen 2 MEATER 12-byte signed 1/32C payload noted");
  check(grill_box::meater_state().generation == 2, "12-byte payload auto-detected as Gen 2");
  check(grill_box::meater_state().service_uuid == grill_box::MEATER_GEN2_SERVICE_UUID,
        "Gen 2 service UUID c9e2746c stored");
  check(std::fabs(grill_box::meater_state().tip_f - 23.0f) < 0.2f,
        "Gen 2 negative signed 1/32C tip temp == 23.0F (-5C)");
  check(std::fabs(grill_box::meater_state().ambient_f - 662.0f) < 0.2f,
        "Gen 2 high-heat signed 1/32C ambient temp == 662.0F (350C)");

  // --- 4. ThermoPro TP938 0x30 BCD & clock sync ---
  auto tp = grill_box::tp938_note("02:54:50:93:08:01", bytes("30055c00000222b5"));
  check(tp.valid, "valid TP938 0x30 frame parsed");
  check(std::fabs(tp.temp_c - 22.2f) < 0.05f, "TP938 temp_c == 22.2");
  check(tp.battery == 92, "TP938 battery == 92%");
  check(!grill_box::parse_tp938_frame(bytes("30055c00000222b6")).valid,
        "TP938 bad checksum rejected");
  auto clk = grill_box::tp938_clock_frame(1700000000ULL);
  check(clk.size() == 7 && clk[0] == 0x28 && clk[1] == 0x04, "TP938 clock frame valid");

  // --- 5. Passive BLE capture (Combustion 0x09C7, Govee H5055, Inkbird iBBQ) ---
  std::string matched;
  check(grill_box::note_passive_mfg("02:09:C7:00:00:01", 0x09C7, "",
                                    bytes("0101020304480369480da92135b806d7301b0000"), -59,
                                    &matched),
        "Combustion 0x09C7 captured passively");
  check(matched == "combustion", "Combustion protocol matched");
  check(grill_box::note_passive_mfg("02:47:56:50:55:01", 0xEC88, "Govee_H5055",
                                    bytes("00004b0c008a020000000000390300000000"), -60, &matched),
        "Govee H5055 (0xEC88) captured passively");
  check(matched == "govee_h5055", "Govee H5055 protocol matched");
  check(grill_box::note_passive_mfg("02:49:4E:4B:00:01", 0x0000, "iBBQ",
                                    bytes("000002494e4b00015802f6ff"), -63, &matched),
        "Inkbird iBBQ captured passively");
  check(matched == "inkbird_ibbq", "Inkbird iBBQ protocol matched");
  // The H5191 company id is bytes of the unit's address, so only the service UUID identifies it.
  check(grill_box::note_passive_mfg("02:11:22:33:44:55", 0x3344, "",
                                    bytes("5541000201c83c040898ffffffff0834ffffffff"), -50,
                                    &matched, 0x9151),
        "Govee H5191 captured passively by service UUID 0x9151");
  check(matched == "govee_h5191", "Govee H5191 protocol matched");
  check(!grill_box::note_passive_mfg("02:11:22:33:44:56", 0x3344, "",
                                     bytes("5541000201c83c040898ffffffff0834ffffffff"), -50,
                                     &matched),
        "the same payload with no service UUID is not taken");
  check(!grill_box::note_passive_mfg("02:11:22:33:44:57", 0x3344, "", bytes("5541000201c83c04"),
                                     -50, &matched, 0x9151),
        "a short H5191 payload is not taken");

  // --- 6. Additive v2 JSON body preserves v1 fields + adds schemaVersion:2 & devices[] ---
  // Refresh direct Chef iQ broadcast after the backoff-clock tests above.
  check(grill_box::note("F2:FD:DD:B5:A1:B1", bytes(DIRECT), true, -61),
        "fresh Chef iQ broadcast noted before v2 body");
  bool has_data = false;
  std::string json = grill_box::body(true, 250.5f, 92.0f, "braai-box-abc123", &has_data, "2.0.0",
                                     "ESP32-S3");
  check(has_data, "body reports has_data=true");
  check(json.find("\"schemaVersion\":2") != std::string::npos, "v2 schemaVersion present");
  check(json.find("\"firmwareVersion\":\"2.0.0\"") != std::string::npos, "firmwareVersion present");
  check(json.find("\"chipFamily\":\"ESP32-S3\"") != std::string::npos, "chipFamily present");
  check(json.find("\"gauge\":{\"temperatureF\":250.5,\"battery\":92}") != std::string::npos,
        "legacy v1 gauge preserved");
  check(json.find("\"chefiq\":[{") != std::string::npos, "legacy v1 chefiq array preserved");
  check(json.find("\"protocol\":\"thermopro_tp938\"") != std::string::npos,
        "devices[] includes thermopro_tp938");
  check(json.find("\"protocol\":\"chefiq\"") != std::string::npos, "devices[] includes chefiq");
  check(json.find("\"protocol\":\"meater2\"") != std::string::npos, "devices[] includes meater2");
  check(json.find("c9e2746c-59f1-4e54-a0dd-e1e54555cf8b") != std::string::npos,
        "devices[] includes MEATER Gen 2 serviceUuid");
  check(json.find("\"protocol\":\"combustion\"") != std::string::npos,
        "devices[] includes combustion");
  check(json.find("\"protocol\":\"govee_h5055\"") != std::string::npos,
        "devices[] includes govee_h5055");
  check(json.find("\"protocol\":\"inkbird_ibbq\"") != std::string::npos,
        "devices[] includes inkbird_ibbq");
  check(json.find("\"protocol\":\"govee_h5191\"") != std::string::npos,
        "devices[] includes govee_h5191");

  // --- 7. USB Capture Mode line formatting & self-pairing key ---
  std::string cap = grill_box::format_usb_capture_line("meater", "02:4D:45:41:01:01", "gatt_notify",
                                                       "c003c80030000000", "",
                                                       grill_box::MEATER_TEMP_CHAR_UUID, -65);
  check(cap.find("BBQ_CAPTURE_V1 {") == 0, "USB capture line starts with BBQ_CAPTURE_V1");
  check(cap.find("\"rawHex\":\"c003c80030000000\"") != std::string::npos,
        "USB capture line includes rawHex");
  check(grill_box::new_key().size() == 43, "new_key() generates 43-char base64url key");

  // --- 8. Staleness expiry ---
  clock += grill_box::PROBE_STALE_MS + 1000;
  bool stale_has = true;
  std::string stale = grill_box::body(false, NAN, NAN, "braai-box-abc123", &stale_has);
  check(!stale_has, "stale readings expire and do not report has_data");
  check(stale.find("\"devices\":[]") != std::string::npos, "stale devices pruned");

  if (failures == 0) std::cout << "grill_box_test: all checks passed\n";
  return failures == 0 ? 0 : 1;
}
