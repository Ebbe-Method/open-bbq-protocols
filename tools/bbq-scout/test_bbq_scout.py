"""Unit tests for bbq_scout.py (no physical BLE hardware or bleak package required).

Verifies:
  1. Byte-for-byte SHA-256 privacy scrubber parity with @open-bbq/protocols (TypeScript).
  2. Valid Golden Capture Bundle / probe-contribute JSON generation.
  3. Profile matching, temperature parsing, and ASD-STE100 terminal copy rules.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import unittest
from pathlib import Path

SCOUT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCOUT_DIR.parents[1]
if str(SCOUT_DIR) not in sys.path:
    sys.path.insert(0, str(SCOUT_DIR))

import bbq_scout  # noqa: E402


class TestBbqScoutScrubber(unittest.TestCase):
    def test_mac_and_serial_hashing_format_and_determinism(self) -> None:
        raw_mac = "00:1A:2B:3C:4D:5E"
        hashed_upper = bbq_scout.hash_mac_address(raw_mac, "test-salt")
        hashed_lower = bbq_scout.hash_mac_address(raw_mac.lower(), "test-salt")
        self.assertEqual(hashed_upper, hashed_lower)
        self.assertNotEqual(hashed_upper, raw_mac)
        self.assertTrue(bbq_scout.is_scrubbed_mac(hashed_upper))

        first_octet = int(hashed_upper[:2], 16)
        self.assertEqual(first_octet & 0x03, 0x02)

        # Handles macOS CoreBluetooth UUID addresses cleanly
        macos_uuid = "12345678-1234-1234-1234-1234567890AB"
        hashed_uuid = bbq_scout.hash_mac_address(macos_uuid, "test-salt")
        self.assertTrue(bbq_scout.is_scrubbed_mac(hashed_uuid))

        serial = bbq_scout.hash_serial("SN-123456", "test-salt")
        self.assertRegex(serial, r"^anon-[0-9a-f]{12}$")

    def test_combustion_serial_scrub_with_and_without_company_prefix(self) -> None:
        no_prefix = "01deadbeef480369480da92135b806d7301b0000"
        with_prefix = "c70901deadbeef480369480da92135b806d7301b0000"

        scrubbed_no = bbq_scout.scrub_combustion_serial(no_prefix, "test-salt")
        scrubbed_yes = bbq_scout.scrub_combustion_serial(with_prefix, "test-salt")

        self.assertNotIn("deadbeef", scrubbed_no)
        self.assertTrue(scrubbed_no.startswith("01"))
        self.assertEqual(scrubbed_no[10:], "480369480da92135b806d7301b0000")

        self.assertTrue(scrubbed_yes.startswith("c70901"))
        self.assertEqual(scrubbed_yes[6:14], scrubbed_no[2:10])
        self.assertEqual(scrubbed_yes[14:], "480369480da92135b806d7301b0000")

        # Non-0x01 product type and short frames remain lowercase untouched
        self.assertEqual(
            bbq_scout.scrub_combustion_serial("02DEADBEEF480369480DA92135B806D7301B0000"),
            "02deadbeef480369480da92135b806d7301b0000",
        )
        self.assertEqual(bbq_scout.scrub_combustion_serial("01DEADBEEF"), "01deadbeef")

    def test_scrub_text_and_sample_and_gatt_tree(self) -> None:
        dirty = (
            'Captured by dad@example.com on 192.168.1.50 ssid=HomeNet '
            'wifi_password="secret123" api_key=abc999 Bearer tok_12345 MAC 00:1A:2B:3C:4D:5E'
        )
        clean = bbq_scout.scrub_text(dirty, "test-salt")
        for secret in (
            "dad@example.com",
            "192.168.1.50",
            "HomeNet",
            "secret123",
            "abc999",
            "tok_12345",
            "00:1A:2B:3C:4D:5E",
        ):
            self.assertNotIn(secret, clean)

        sample = {
            "timestamp": "2026-12-19T12:00:00Z",
            "stage": "baseline",
            "description": "Room temp by dad@example.com on 00:1A:2B:3C:4D:5E",
            "frame": {
                "protocol": "chefiq",
                "address": "00:1A:2B:3C:4D:5E",
                "transport": "ble_mfg",
                "companyId": "05cd",
                "localName": "CQ60 00:1A:2B:3C:4D:5E",
                "rawHex": "0150ed00e200e200e300e400e400ed003916",
                "statusHex": "0350001a2b3c4d5e520100",
            },
            "expected": {"batteryPct": 82},
        }
        scrubbed = bbq_scout.scrub_sample(sample, "test-salt")
        self.assertTrue(bbq_scout.is_scrubbed_mac(scrubbed["frame"]["address"]))
        self.assertNotIn("001a2b3c4d5e", scrubbed["frame"]["statusHex"])
        self.assertIn(
            scrubbed["frame"]["address"].replace(":", "").lower(),
            scrubbed["frame"]["statusHex"],
        )
        self.assertNotIn("dad@example.com", scrubbed["description"])
        self.assertNotIn("00:1A:2B:3C:4D:5E", scrubbed["frame"]["localName"])

    def test_byte_for_byte_parity_with_typescript_scrubber(self) -> None:
        """Cross-check Python scrubber outputs directly against compiled @open-bbq/protocols."""
        dist_index = REPO_ROOT / "packages" / "protocols" / "dist" / "index.js"
        if not dist_index.exists():
            self.skipTest("packages/protocols/dist/index.js not built yet")

        node_script = f"""
import {{
  hashMacAddressAsync,
  hashSerialAsync,
  scrubCombustionSerialAsync,
  scrubTextAsync,
  scrubSampleAsync,
  scrubGattTreeAsync,
  scrubMetadataAsync,
}} from {json.dumps(dist_index.as_uri())};

const salt = 'open-bbq-protocols-v1';
const sample = {{
  timestamp: '2026-12-19T12:00:00Z',
  stage: 'baseline',
  description: 'Room temp dad@example.com 00:1A:2B:3C:4D:5E',
  frame: {{
    protocol: 'combustion',
    address: '00:1A:2B:3C:4D:5E',
    transport: 'ble_mfg',
    companyId: '09c7',
    localName: 'Combustion 00:1A:2B:3C:4D:5E',
    rawHex: 'c70901deadbeef480369480da92135b806d7301b0000',
    statusHex: '0350001a2b3c4d5e520100',
  }},
  expected: {{ sensors: {{ tip: 72.5 }} }},
}};
const gattTree = {{
  schemaVersion: '1.0',
  services: [{{
    uuid: '0000180a-0000-1000-8000-00805f9b34fb',
    description: 'DIS 00:1A:2B:3C:4D:5E',
    characteristics: [{{
      uuid: '00002a25-0000-1000-8000-00805f9b34fb',
      properties: ['read'],
      description: 'Serial owner@example.com',
      sampleValueHex: '534e2d39383736',
    }}],
  }}],
}};
const metadata = {{ notes: 'Host 10.0.0.5 ssid=MyWifi wifi_password=secret Bearer abc123' }};

const out = {{
  mac: await hashMacAddressAsync('00:1A:2B:3C:4D:5E', {{ salt }}),
  serial: await hashSerialAsync('SN-987654321', {{ salt }}),
  combNoPrefix: await scrubCombustionSerialAsync('01deadbeef480369480da92135b806d7301b0000', {{ salt }}),
  combWithPrefix: await scrubCombustionSerialAsync('c70901deadbeef480369480da92135b806d7301b0000', {{ salt }}),
  text: await scrubTextAsync('dad@example.com 192.168.0.5 ssid=Net psk="pw" Bearer xyz MAC 00:1A:2B:3C:4D:5E', {{ salt }}),
  sample: await scrubSampleAsync(sample, {{ salt }}),
  gattTree: await scrubGattTreeAsync(gattTree, {{ salt }}),
  metadata: await scrubMetadataAsync(metadata, {{ salt }}),
}};
console.log(JSON.stringify(out));
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", node_script],
            check=True,
            capture_output=True,
            text=True,
        )
        ts_out = json.loads(proc.stdout)

        salt = "open-bbq-protocols-v1"
        self.assertEqual(bbq_scout.hash_mac_address("00:1A:2B:3C:4D:5E", salt), ts_out["mac"])
        self.assertEqual(bbq_scout.hash_serial("SN-987654321", salt), ts_out["serial"])
        self.assertEqual(
            bbq_scout.scrub_combustion_serial("01deadbeef480369480da92135b806d7301b0000", salt),
            ts_out["combNoPrefix"],
        )
        self.assertEqual(
            bbq_scout.scrub_combustion_serial("c70901deadbeef480369480da92135b806d7301b0000", salt),
            ts_out["combWithPrefix"],
        )
        self.assertEqual(
            bbq_scout.scrub_text(
                'dad@example.com 192.168.0.5 ssid=Net psk="pw" Bearer xyz MAC 00:1A:2B:3C:4D:5E',
                salt,
            ),
            ts_out["text"],
        )

        py_sample = bbq_scout.scrub_sample(
            {
                "timestamp": "2026-12-19T12:00:00Z",
                "stage": "baseline",
                "description": "Room temp dad@example.com 00:1A:2B:3C:4D:5E",
                "frame": {
                    "protocol": "combustion",
                    "address": "00:1A:2B:3C:4D:5E",
                    "transport": "ble_mfg",
                    "companyId": "09c7",
                    "localName": "Combustion 00:1A:2B:3C:4D:5E",
                    "rawHex": "c70901deadbeef480369480da92135b806d7301b0000",
                    "statusHex": "0350001a2b3c4d5e520100",
                },
                "expected": {"sensors": {"tip": 72.5}},
            },
            salt,
        )
        self.assertEqual(py_sample, ts_out["sample"])

        py_tree = bbq_scout.scrub_gatt_tree(
            {
                "schemaVersion": "1.0",
                "services": [
                    {
                        "uuid": "0000180a-0000-1000-8000-00805f9b34fb",
                        "description": "DIS 00:1A:2B:3C:4D:5E",
                        "characteristics": [
                            {
                                "uuid": "00002a25-0000-1000-8000-00805f9b34fb",
                                "properties": ["read"],
                                "description": "Serial owner@example.com",
                                "sampleValueHex": "534e2d39383736",
                            }
                        ],
                    }
                ],
            },
            salt,
        )
        self.assertEqual(py_tree, ts_out["gattTree"])

        py_meta = bbq_scout.scrub_metadata(
            {"notes": "Host 10.0.0.5 ssid=MyWifi wifi_password=secret Bearer abc123"},
            salt,
        )
        self.assertEqual(py_meta, ts_out["metadata"])


class TestBbqScoutBundleAndHelpers(unittest.TestCase):
    def test_build_capture_bundle_produces_valid_scrubbed_payload(self) -> None:
        bundle = bbq_scout.build_capture_bundle(
            brand="MEATER",
            model="MEATER+",
            protocol_class="B",
            sensor_count=2,
            single_slot_gatt=True,
            protocol="meater",
            fw_rev="v1.0.5",
            notes="Tested by dad@example.com on 00:1A:2B:3C:4D:5E",
            gatt_tree={
                "schemaVersion": "1.0",
                "services": [
                    {
                        "uuid": "a75cc7fc-c956-488f-ac2a-2dbc08b63a04",
                        "characteristics": [
                            {
                                "uuid": "7edda774-045e-4bbf-909b-45d1991a2876",
                                "properties": ["notify", "read"],
                            }
                        ],
                    },
                    {
                        "uuid": bbq_scout.BLE_DIS_SERVICE_UUID,
                        "characteristics": [
                            {
                                "uuid": bbq_scout.BLE_DIS_SERIAL_CHAR_UUID,
                                "properties": ["read"],
                                "sampleValueHex": "534e31323334",
                            }
                        ],
                    },
                ],
            },
            samples=[
                {
                    "timestamp": "2026-12-19T12:00:00Z",
                    "stage": "baseline",
                    "description": "Room Temperature Test",
                    "frame": {
                        "protocol": "meater",
                        "address": "00:1A:2B:3C:4D:5E",
                        "transport": "gatt_notify",
                        "serviceUuid": "a75cc7fc-c956-488f-ac2a-2dbc08b63a04",
                        "sourceId": "7edda774-045e-4bbf-909b-45d1991a2876",
                        "rawHex": "5801320030000000",
                    },
                    "expected": {"sensors": {"tip": 71.6, "ambient": 73.0}},
                }
            ],
        )

        self.assertEqual(bundle["schemaVersion"], "1.0")
        self.assertEqual(bundle["brand"], "MEATER")
        self.assertEqual(bundle["model"], "MEATER+")
        self.assertEqual(bundle["protocolClass"], "B")
        self.assertEqual(bundle["captureMethod"], "bbq-scout")
        self.assertEqual(bundle["honeypot"], "")

        serialized = json.dumps(bundle)
        self.assertNotIn("dad@example.com", serialized)
        self.assertNotIn("00:1A:2B:3C:4D:5E", serialized)
        self.assertNotIn("534e31323334", serialized)
        self.assertTrue(bbq_scout.is_scrubbed_mac(bundle["samples"][0]["frame"]["address"]))

    def test_profile_matching_and_temp_parsing(self) -> None:
        self.assertEqual(bbq_scout.match_known_profile(company_ids=["05cd"])["id"], "chefiq")
        self.assertEqual(
            bbq_scout.match_known_profile(
                service_uuids=["a75cc7fc-c956-488f-ac2a-2dbc08b63a04"]
            )["id"],
            "meater",
        )
        self.assertEqual(bbq_scout.match_known_profile(local_name="TP938-001")["id"], "thermopro_tp938")
        self.assertEqual(bbq_scout.match_known_profile(company_ids=["09c7"])["id"], "combustion")

        sensors, unit = bbq_scout.parse_reference_temperatures("72.5")
        self.assertEqual(sensors, {"tip": 72.5})
        self.assertEqual(unit, "F")

        sensors_c, unit_c = bbq_scout.parse_reference_temperatures("tip=22.4, ambient=23.1 C")
        self.assertEqual(sensors_c, {"tip": 22.4, "ambient": 23.1})
        self.assertEqual(unit_c, "C")

    def test_terminal_copy_obeys_ste100_rules(self) -> None:
        for warning in bbq_scout.SAFETY_WARNINGS:
            self.assertTrue(warning.startswith("WARNING:"))
            self.assertLessEqual(len(warning.split()), 20)

        for stage in bbq_scout.BENCH_STAGES:
            for line in stage["instructions"]:
                words = line.split()
                self.assertLessEqual(
                    len(words),
                    20,
                    f"Instruction exceeds 20 words ({len(words)}): {line}",
                )
                self.assertIsNone(
                    re.search(r"\b(has|have|had)\s+(been|[a-z]+ed)\b", line, re.IGNORECASE),
                    f"Present/past perfect verb in: {line}",
                )

    def test_post_rejects_non_https_remote_url(self) -> None:
        with self.assertRaises(ValueError):
            bbq_scout.post_capture_bundle("http://example.com/probe-contribute", {})


if __name__ == "__main__":
    unittest.main()
