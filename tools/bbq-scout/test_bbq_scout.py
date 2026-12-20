"""Unit tests for bbq_scout.py (no physical BLE hardware or bleak package required).

Verifies:
  1. Byte-for-byte SHA-256 privacy scrubber parity with @open-bbq/protocols (TypeScript).
  2. Valid Golden Capture Bundle / probe-contribute JSON generation.
  3. Profile matching, temperature parsing, and ASD-STE100 terminal copy rules.
"""

from __future__ import annotations

import asyncio
import json
import re
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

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

    def test_scrubs_chefiq_and_inkbird_embedded_macs_with_macos_uuid_address(self) -> None:
        macos_uuid = "12345678-1234-1234-1234-1234567890AB"
        expected_compact = (
            bbq_scout.hash_mac_address("00:1A:2B:3C:4D:5E", "test-salt").replace(":", "").lower()
        )

        # Standalone Chef iQ 0x03 status record
        standalone = bbq_scout.scrub_sample(
            {
                "timestamp": "2026-12-19T12:00:00Z",
                "stage": "baseline",
                "frame": {
                    "protocol": "chefiq",
                    "address": macos_uuid,
                    "transport": "ble_mfg",
                    "companyId": "05cd",
                    "rawHex": "0350001a2b3c4d5e520100",
                },
                "expected": {"batteryPct": 82},
            },
            "test-salt",
        )
        self.assertNotIn("001a2b3c4d5e", standalone["frame"]["rawHex"])
        self.assertEqual(standalone["frame"]["rawHex"], f"0350{expected_compact}520100")

        # Companion Chef iQ statusHex attached to 0x01 temperature frame
        companion = bbq_scout.scrub_sample(
            {
                "timestamp": "2026-12-19T12:00:00Z",
                "stage": "baseline",
                "frame": {
                    "protocol": "chefiq",
                    "address": macos_uuid,
                    "transport": "ble_mfg",
                    "companyId": "05cd",
                    "rawHex": "0150ed00e200e200e300e400e400ed003916",
                    "statusHex": "0350001a2b3c4d5e520100",
                },
                "expected": {"batteryPct": 82},
            },
            "test-salt",
        )
        self.assertNotIn("001a2b3c4d5e", companion["frame"]["statusHex"])
        self.assertEqual(companion["frame"]["statusHex"], f"0350{expected_compact}520100")

        # Inkbird passive ble_mfg 8-byte preamble+MAC header
        inkbird = bbq_scout.scrub_sample(
            {
                "timestamp": "2026-12-19T12:00:00Z",
                "stage": "baseline",
                "frame": {
                    "protocol": "inkbird_ibbq",
                    "address": macos_uuid,
                    "transport": "ble_mfg",
                    "localName": "iBBQ",
                    "rawHex": "0000001a2b3c4d5e6c02bf04f6fff6ff",
                },
                "expected": {},
            },
            "test-salt",
        )
        self.assertNotIn("001a2b3c4d5e", inkbird["frame"]["rawHex"])
        self.assertEqual(inkbird["frame"]["rawHex"], f"0000{expected_compact}6c02bf04f6fff6ff")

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
const chefiqMacos = {{
  timestamp: '2026-12-19T12:00:00Z',
  stage: 'baseline',
  frame: {{
    protocol: 'chefiq',
    address: '12345678-1234-1234-1234-1234567890AB',
    transport: 'ble_mfg',
    companyId: '05cd',
    rawHex: '0350001a2b3c4d5e520100',
  }},
  expected: {{ batteryPct: 82 }},
}};

const out = {{
  mac: await hashMacAddressAsync('00:1A:2B:3C:4D:5E', {{ salt }}),
  serial: await hashSerialAsync('SN-987654321', {{ salt }}),
  combNoPrefix: await scrubCombustionSerialAsync('01deadbeef480369480da92135b806d7301b0000', {{ salt }}),
  combWithPrefix: await scrubCombustionSerialAsync('c70901deadbeef480369480da92135b806d7301b0000', {{ salt }}),
  text: await scrubTextAsync('dad@example.com 192.168.0.5 ssid=Net psk="pw" Bearer xyz MAC 00:1A:2B:3C:4D:5E', {{ salt }}),
  sample: await scrubSampleAsync(sample, {{ salt }}),
  chefiqMacos: await scrubSampleAsync(chefiqMacos, {{ salt }}),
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

        py_chefiq_macos = bbq_scout.scrub_sample(
            {
                "timestamp": "2026-12-19T12:00:00Z",
                "stage": "baseline",
                "frame": {
                    "protocol": "chefiq",
                    "address": "12345678-1234-1234-1234-1234567890AB",
                    "transport": "ble_mfg",
                    "companyId": "05cd",
                    "rawHex": "0350001a2b3c4d5e520100",
                },
                "expected": {"batteryPct": 82},
            },
            salt,
        )
        self.assertEqual(py_chefiq_macos, ts_out["chefiqMacos"])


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

        # Profile-aware default sensor role mapping
        govee_profile = bbq_scout.match_known_profile(company_ids=["ec88"])
        inkbird_profile = bbq_scout.match_known_profile(local_name="iBBQ")
        thermopro_profile = bbq_scout.match_known_profile(local_name="TP938-1")
        meater_profile = bbq_scout.match_known_profile(local_name="MEATER")

        self.assertEqual(
            bbq_scout.parse_reference_temperatures(
                "72.5", default_role=bbq_scout.default_sensor_role_for_profile(govee_profile)
            ),
            ({"probe1": 72.5}, "F"),
        )
        self.assertEqual(
            bbq_scout.parse_reference_temperatures(
                "72.5", default_role=bbq_scout.default_sensor_role_for_profile(inkbird_profile)
            ),
            ({"probe1": 72.5}, "F"),
        )
        self.assertEqual(
            bbq_scout.parse_reference_temperatures(
                "225.0", default_role=bbq_scout.default_sensor_role_for_profile(thermopro_profile)
            ),
            ({"grill": 225.0}, "F"),
        )
        self.assertEqual(
            bbq_scout.parse_reference_temperatures(
                "71.6", default_role=bbq_scout.default_sensor_role_for_profile(meater_profile)
            ),
            ({"tip": 71.6}, "F"),
        )

        sensors_c, unit_c = bbq_scout.parse_reference_temperatures("tip=22.4, ambient=23.1 C")
        self.assertEqual(sensors_c, {"tip": 22.4, "ambient": 23.1})
        self.assertEqual(unit_c, "C")

    def test_build_stage_samples_merges_companion_status_and_scopes_expectations(self) -> None:
        # 1. MEATER temp + MEATER battery char -> merged into one sample with statusHex + sensors + batteryPct
        meater_samples = bbq_scout.build_stage_samples(
            [
                {
                    "protocol": "meater",
                    "address": "00:1A:2B:3C:4D:5E",
                    "transport": "gatt_notify",
                    "serviceUuid": "a75cc7fc-c956-488f-ac2a-2dbc08b63a04",
                    "sourceId": "7edda774-045e-4bbf-909b-45d1991a2876",
                    "rawHex": "5801320030000000",
                },
                {
                    "protocol": "meater",
                    "address": "00:1A:2B:3C:4D:5E",
                    "transport": "gatt_read",
                    "serviceUuid": "a75cc7fc-c956-488f-ac2a-2dbc08b63a04",
                    "sourceId": bbq_scout.MEATER_BATTERY_CHAR_UUID,
                    "rawHex": "0900",
                },
            ],
            stage="baseline",
            description="Room Temperature Test",
            sensors_map={"tip": 71.6, "ambient": 73.0},
            battery_pct=90,
            timestamp="2026-12-19T12:00:00Z",
        )
        self.assertEqual(len(meater_samples), 1)
        self.assertEqual(meater_samples[0]["frame"]["statusHex"], "0900")
        self.assertEqual(
            meater_samples[0]["expected"],
            {"sensors": {"tip": 71.6, "ambient": 73.0}, "batteryPct": 90},
        )

        # 2. Separate temp char + standard BLE 0x2A19 battery char -> scoped expectations
        split_samples = bbq_scout.build_stage_samples(
            [
                {
                    "protocol": "inkbird_ibbq",
                    "address": "00:1A:2B:3C:4D:5E",
                    "transport": "gatt_notify",
                    "serviceUuid": "0000fff0-0000-1000-8000-00805f9b34fb",
                    "sourceId": "0000fff4-0000-1000-8000-00805f9b34fb",
                    "rawHex": "e200f6ff",
                },
                {
                    "protocol": "inkbird_ibbq",
                    "address": "00:1A:2B:3C:4D:5E",
                    "transport": "gatt_read",
                    "serviceUuid": bbq_scout.BLE_BATTERY_SERVICE_UUID,
                    "sourceId": bbq_scout.BLE_BATTERY_LEVEL_CHAR_UUID,
                    "rawHex": "5a",
                },
            ],
            stage="baseline",
            description="Room Temperature Test",
            sensors_map={"probe1": 72.7},
            battery_pct=90,
            timestamp="2026-12-19T12:00:00Z",
        )
        self.assertEqual(len(split_samples), 2)
        self.assertEqual(split_samples[0]["expected"], {"sensors": {"probe1": 72.7}})
        self.assertEqual(split_samples[1]["expected"], {"batteryPct": 90})

        # 3. Chef iQ 0x01 temp + 0x03 status -> merged statusHex
        chefiq_samples = bbq_scout.build_stage_samples(
            [
                {
                    "protocol": "chefiq",
                    "address": "00:1A:2B:3C:4D:5E",
                    "transport": "ble_mfg",
                    "companyId": "05cd",
                    "rawHex": "0150ed00e200e200e300e400e400ed003916",
                },
                {
                    "protocol": "chefiq",
                    "address": "00:1A:2B:3C:4D:5E",
                    "transport": "ble_mfg",
                    "companyId": "05cd",
                    "rawHex": "0350001a2b3c4d5e520100",
                },
            ],
            stage="baseline",
            description="Room Temperature Test",
            sensors_map={"tip": 72.7},
            battery_pct=82,
            timestamp="2026-12-19T12:00:00Z",
        )
        self.assertEqual(len(chefiq_samples), 1)
        self.assertEqual(chefiq_samples[0]["frame"]["statusHex"], "0350001a2b3c4d5e520100")
        self.assertEqual(
            chefiq_samples[0]["expected"],
            {"sensors": {"tip": 72.7}, "batteryPct": 82},
        )

    def test_capture_stage_frames_reads_unnotified_readable_characteristics(self) -> None:
        temp_uuid = "7edda774-045e-4bbf-909b-45d1991a2876"
        batt_uuid = bbq_scout.MEATER_BATTERY_CHAR_UUID
        svc_uuid = "a75cc7fc-c956-488f-ac2a-2dbc08b63a04"

        class FakeGattClient:
            is_connected = True

            def __init__(self) -> None:
                self.read_calls: list[str] = []

            async def start_notify(self, uuid: str, cb: object) -> None:
                if uuid == batt_uuid:
                    cb(uuid, bytearray.fromhex("0900"))  # type: ignore[operator]

            async def stop_notify(self, _uuid: str) -> None:
                return None

            async def read_gatt_char(self, uuid: str) -> bytearray:
                self.read_calls.append(uuid)
                if uuid == temp_uuid:
                    return bytearray.fromhex("5801320030000000")
                return bytearray.fromhex("0900")

        client = FakeGattClient()
        gatt_tree = {
            "schemaVersion": "1.0",
            "services": [
                {
                    "uuid": svc_uuid,
                    "characteristics": [
                        {"uuid": temp_uuid, "properties": ["notify", "read"]},
                        {"uuid": batt_uuid, "properties": ["notify", "read"]},
                    ],
                }
            ],
        }
        selected = {"address": "00:1A:2B:3C:4D:5E", "name": "MEATER"}

        frames = asyncio.run(
            bbq_scout.capture_stage_frames(
                selected=selected,
                client=client,
                gatt_tree=gatt_tree,
                protocol_id="meater",
                protocol_class="B",
                duration_seconds=0.01,
            )
        )
        source_ids = {f["sourceId"] for f in frames}
        self.assertIn(batt_uuid, source_ids)
        self.assertIn(temp_uuid, source_ids)
        # Only unnotified temp characteristic is read; notified battery characteristic is not re-read
        self.assertEqual(client.read_calls, [temp_uuid])

    def test_capture_stage_frames_preserves_ads_for_class_a_even_if_gatt_connected(self) -> None:
        class FakeConnectedClient:
            is_connected = True

            async def start_notify(self, _uuid: str, _cb: object) -> None:
                raise AssertionError("Class A capture must not use GATT-only notify path")

            async def read_gatt_char(self, _uuid: str) -> bytearray:
                raise AssertionError("Class A capture must not use GATT-only read path")

        class FakeScanner:
            def __init__(self, detection_callback: object) -> None:
                self._cb = detection_callback

            async def start(self) -> None:
                device = SimpleNamespace(address="00:1A:2B:3C:4D:5E")
                adv = SimpleNamespace(
                    manufacturer_data={0x05CD: bytes.fromhex("0150ed00e200e200e300e400e400ed003916")},
                    service_data={},
                    rssi=-62,
                    local_name="CQ60",
                )
                self._cb(device, adv)  # type: ignore[operator]

            async def stop(self) -> None:
                return None

        gatt_tree = {
            "schemaVersion": "1.0",
            "services": [
                {
                    "uuid": bbq_scout.BLE_DIS_SERVICE_UUID,
                    "characteristics": [
                        {"uuid": bbq_scout.BLE_DIS_MODEL_CHAR_UUID, "properties": ["read"]}
                    ],
                }
            ],
        }
        selected = {"address": "00:1A:2B:3C:4D:5E", "name": "CQ60"}

        with mock.patch.object(bbq_scout, "_import_bleak", return_value=(object, FakeScanner)):
            frames = asyncio.run(
                bbq_scout.capture_stage_frames(
                    selected=selected,
                    client=FakeConnectedClient(),
                    gatt_tree=gatt_tree,
                    protocol_id="chefiq",
                    protocol_class="A",
                    duration_seconds=0.01,
                )
            )

        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0]["transport"], "ble_mfg")
        self.assertEqual(frames[0]["companyId"], "05cd")
        self.assertEqual(frames[0]["rawHex"], "0150ed00e200e200e300e400e400ed003916")

    def test_device_list_puts_probes_first_and_labels_each_device(self) -> None:
        chefiq = bbq_scout.KNOWN_BLE_PROFILES[0]
        phone = {"name": "iPad", "rssi": -30, "manufacturerData": {"004c": "10"}, "profile": None, "hintMatch": False}
        unknown = {"name": "(No Name)", "rssi": -33, "manufacturerData": {"dd20": "00"}, "profile": None, "hintMatch": False}
        silent = {"name": "(No Name)", "rssi": -51, "manufacturerData": {}, "profile": None, "hintMatch": False}
        known = {"name": "CQ60", "rssi": -80, "manufacturerData": {"05cd": "00"}, "profile": chefiq, "hintMatch": False}
        hinted = {"name": "MEATER", "rssi": -90, "manufacturerData": {}, "profile": None, "hintMatch": True}

        ordered = sorted([phone, unknown, silent, known, hinted], key=bbq_scout.device_sort_key)
        self.assertEqual(ordered, [hinted, known, unknown, silent, phone])

        self.assertEqual(bbq_scout.device_list_tag(hinted), " [MATCH]")
        self.assertEqual(bbq_scout.device_list_tag(known), " [Chef iQ]")
        self.assertEqual(bbq_scout.device_list_tag(unknown), " (possible probe)")
        self.assertEqual(bbq_scout.device_list_tag(phone), " (phone, watch, or computer)")
        # A device with a second, unknown company ID is not written off as a phone.
        mixed = {"name": "X", "rssi": -40, "manufacturerData": {"004c": "10", "dd20": "00"}, "profile": None, "hintMatch": False}
        self.assertFalse(bbq_scout.is_probably_not_a_probe(mixed))
        self.assertFalse(bbq_scout.is_probably_not_a_probe(silent))

    def test_unknown_probe_that_broadcasts_is_recorded_from_its_broadcasts(self) -> None:
        choose = bbq_scout.choose_protocol_class
        meater = next(p for p in bbq_scout.KNOWN_BLE_PROFILES if p["id"] == "meater")
        # A known profile decides, whatever the scan showed.
        self.assertEqual(choose(meater, True, True), "B")
        # Unknown probe that broadcasts data: listen, even when a connection opened.
        self.assertEqual(choose(None, True, True), "A")
        self.assertEqual(choose(None, False, True), "A")
        # Unknown probe that broadcasts nothing: use the connection when there is one.
        self.assertEqual(choose(None, True, False), "B")
        self.assertEqual(choose(None, False, False), "A")
        # --mode overrides.
        self.assertEqual(choose(meater, True, True, mode="broadcast"), "A")
        self.assertEqual(choose(None, True, True, mode="connect"), "B")
        self.assertEqual(choose(None, False, True, mode="connect"), "A")
        self.assertEqual(bbq_scout.build_arg_parser().parse_args([]).mode, "auto")

    def test_sensor_questions_accept_not_sure_and_split_internal_from_ambient(self) -> None:
        self.assertEqual(bbq_scout.parse_sensor_count("5"), (5, True))
        self.assertEqual(bbq_scout.parse_sensor_count(""), (1, False))
        self.assertEqual(bbq_scout.parse_sensor_count("lots"), (1, False))
        self.assertEqual(bbq_scout.parse_sensor_count("99"), (1, False))
        self.assertEqual(bbq_scout.parse_ambient_answer("Y"), "yes")
        self.assertEqual(bbq_scout.parse_ambient_answer("no"), "no")
        self.assertEqual(bbq_scout.parse_ambient_answer(""), "not sure")
        self.assertEqual(
            bbq_scout.sensor_summary_note(6, True, "yes"),
            "Internal sensors: 5. Ambient sensor: yes.",
        )
        self.assertEqual(
            bbq_scout.sensor_summary_note(1, False, "not sure"),
            "Internal sensors: not sure. Ambient sensor: not sure.",
        )

    def test_temperatures_are_asked_per_sensor_with_back_and_edit(self) -> None:
        slots = bbq_scout.sensor_slots(1, True, "yes", "tip")
        self.assertEqual([role for role, _ in slots], ["tip", "ambient"])
        self.assertEqual(
            [role for role, _ in bbq_scout.sensor_slots(4, True, "no", "tip")],
            ["internal1", "internal2", "internal3", "internal4"],
        )

        def run(answers: list[str]) -> tuple[dict[str, float], str]:
            queue = iter(answers)
            return bbq_scout.ask_reference_temperatures(
                slots, ask=lambda _prompt: next(queue), say=lambda _line: None
            )

        # Internal, ambient, then Enter to keep.
        self.assertEqual(run(["72.5", "250", ""]), ({"tip": 72.5, "ambient": 250.0}, "F"))
        # A typo, then "b" to go back and fix the first sensor.
        self.assertEqual(run(["7", "b", "72", "250", ""]), ({"tip": 72.0, "ambient": 250.0}, "F"))
        # Edit sensor 2 from the summary. A unit letter sets the unit.
        self.assertEqual(run(["22 C", "12", "2", "121", ""]), ({"tip": 22.0, "ambient": 121.0}, "C"))
        # Enter skips a sensor. Words are refused and asked again.
        self.assertEqual(run(["hot", "72", "", ""]), ({"tip": 72.0}, "F"))

    def test_progress_line_and_plain_fallback(self) -> None:
        line = bbq_scout.progress_line("Record Bluetooth data", 4.0, 8.0, 0)
        self.assertIn("Record Bluetooth data", line)
        self.assertIn("█" * 10 + "░" * 10, line)
        self.assertIn(" 4s left", line)
        ascii_line = bbq_scout.progress_line("Scan", 2.0, 4.0, 1, unicode_ok=False, width=4)
        self.assertEqual(ascii_line, "/ Scan ##..  2s left")
        self.assertEqual(bbq_scout.progress_line("Read the probe", 3.4, None, 2)[2:], "Read the probe  3s")
        # Not a terminal (the test runner): no color codes, and the step still runs.
        self.assertEqual(bbq_scout.style("hello", bbq_scout.FLAME, False), "hello")

        async def slow() -> int:
            return 7

        import contextlib
        import io

        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            self.assertEqual(asyncio.run(bbq_scout.with_progress(slow(), "Read the probe")), 7)
        self.assertEqual(buffer.getvalue(), "Read the probe...\n")

    def test_battery_level_accepts_percent_or_bars_and_can_be_skipped(self) -> None:
        self.assertEqual(bbq_scout.parse_battery_level("80"), 80)
        self.assertEqual(bbq_scout.parse_battery_level("80%"), 80)
        self.assertEqual(bbq_scout.parse_battery_level("3/4"), 75)
        self.assertEqual(bbq_scout.parse_battery_level("4 of 4 bars"), 100)
        self.assertIsNone(bbq_scout.parse_battery_level(""))
        self.assertIsNone(bbq_scout.parse_battery_level("5/4"))
        self.assertIsNone(bbq_scout.parse_battery_level("full"))

    def test_claim_url_only_for_a_real_receipt_code(self) -> None:
        self.assertEqual(
            bbq_scout.build_claim_url("SCOUT-ABC234"),
            "https://braai.ai/contribute?claim=SCOUT-ABC234",
        )
        self.assertEqual(
            bbq_scout.build_claim_url("SCOUT-ABC234-K7M2P9QX4TWN8RZ3"),
            "https://braai.ai/contribute?claim=SCOUT-ABC234-K7M2P9QX4TWN8RZ3",
        )
        self.assertIsNone(bbq_scout.build_claim_url("SCOUT-ABC234-SHORT"))
        self.assertIsNone(bbq_scout.build_claim_url("SCOUT-abc"))
        self.assertIsNone(bbq_scout.build_claim_url("x&next=evil"))
        self.assertIsNone(bbq_scout.build_claim_url(""))

    def test_choices_work_with_arrow_keys_and_with_typed_numbers(self) -> None:
        options = [f"Option {n}" for n in range(1, 15)]
        # Pure key handling: arrows wrap, digits jump, Enter finishes.
        self.assertEqual(bbq_scout.menu_step(0, "down", 14), (1, "", False))
        self.assertEqual(bbq_scout.menu_step(0, "up", 14), (13, "", False))
        self.assertEqual(bbq_scout.menu_step(0, "1", 14), (0, "1", False))
        self.assertEqual(bbq_scout.menu_step(0, "2", 14, "1"), (11, "12", False))
        self.assertEqual(bbq_scout.menu_step(11, "9", 14, "12"), (8, "9", False))
        self.assertEqual(bbq_scout.menu_step(3, "enter", 14), (3, "", True))
        self.assertEqual(bbq_scout.menu_step(3, "", 14), (3, "", False))
        # A long list scrolls so the marker stays visible.
        self.assertEqual(bbq_scout.menu_window(0, 14), (0, 10))
        self.assertEqual(bbq_scout.menu_window(13, 14), (4, 14))
        lines = bbq_scout.menu_lines(options, 13, unicode_ok=False, fancy=False)
        self.assertIn(" > 14. Option 14", lines)
        self.assertNotIn("    1. Option 1", lines)

        keys = iter(["down", "down", "enter"])
        import io

        screen = io.StringIO()
        with mock.patch.object(sys, "stdout", new=screen):
            picked = bbq_scout.select_option(
                "Pick", options, read_key=lambda: next(keys), ask=lambda _p: self.fail("typed prompt used")
            )
        self.assertEqual(picked, 2)
        self.assertIn("OK Option 3", screen.getvalue())

        # No real terminal: numbered prompt. Enter takes the default.
        said: list[str] = []
        answers = iter(["99", "", ])
        with mock.patch.object(bbq_scout, "keys_available", return_value=False):
            picked = bbq_scout.select_option(
                "Pick", options[:3], default=1, ask=lambda _p: next(answers), say=said.append
            )
            self.assertEqual(picked, 1)
            self.assertIn("   2. Option 2", said)
            self.assertEqual(
                bbq_scout.select_option("Pick", options[:3], ask=lambda _p: "3", say=said.append), 2
            )

    def test_brand_and_model_are_selected_and_only_unknown_names_are_typed(self) -> None:
        def chooser(answers: list[str]):
            queue = iter(answers)

            def select(_title: str, options: list[str], default: int = 0) -> int:
                want = next(queue)
                return default if want == "<default>" else options.index(want)

            return select

        # A detected known brand is preselected. The model comes from the list.
        self.assertEqual(
            bbq_scout.choose_brand_and_model("govee", "(No Name)", select=chooser(["<default>", "H5191"])),
            ("Govee", "H5191"),
        )
        # A detected brand that is not in the list is the first option.
        self.assertEqual(
            bbq_scout.choose_brand_and_model("Acme", "Q1", select=chooser(["<default>", "<default>"])),
            ("Acme", "Q1"),
        )
        # Not in the lists: the person types both names.
        typed = iter(["Newbrand", "Model 9"])
        self.assertEqual(
            bbq_scout.choose_brand_and_model(
                "", "", select=chooser([bbq_scout.OTHER_BRAND, bbq_scout.OTHER_MODEL]),
                ask=lambda _p: next(typed),
            ),
            ("Newbrand", "Model 9"),
        )
        self.assertEqual(bbq_scout.battery_from_choice(0), None)
        self.assertEqual(bbq_scout.battery_from_choice(2), 75)
        self.assertEqual(bbq_scout.battery_from_choice(5, ask=lambda _p: "80%"), 80)
        for label in bbq_scout.SENSOR_COUNT_OPTIONS[1:]:
            self.assertEqual(bbq_scout.parse_sensor_count(label), (int(label), True))
        self.assertEqual(bbq_scout.parse_sensor_count(bbq_scout.SENSOR_COUNT_OPTIONS[0]), (1, False))
        self.assertEqual(
            [bbq_scout.parse_ambient_answer(o) for o in bbq_scout.AMBIENT_OPTIONS],
            ["not sure", "yes", "no"],
        )

    def test_recording_waits_until_the_data_stops_moving(self) -> None:
        def frame(hex_bytes: str) -> dict:
            return {"transport": "ble_mfg", "companyId": "1234", "rawHex": hex_bytes}

        # Byte 0 is a counter (noise). Byte 2 flickers by one count (not noise).
        still = [frame("01aa10"), frame("40aa11"), frame("90aa10")]
        noisy = bbq_scout.noisy_byte_positions(still)
        self.assertEqual(noisy, {"1234|6": {0}})

        def sig(hex_bytes: str) -> dict:
            return bbq_scout.window_signature([frame(hex_bytes)])

        falling = [sig("0150ff"), sig("0240c0"), sig("033080")]
        self.assertFalse(bbq_scout.is_settled(falling, noisy))
        self.assertFalse(bbq_scout.is_settled(falling[:2], noisy))
        steady = [sig("aa2010"), sig("bb2011"), sig("cc2010")]
        self.assertTrue(bbq_scout.is_settled(steady, noisy))
        self.assertFalse(bbq_scout.is_settled(steady, {}))  # The counter is not known as noise.
        self.assertFalse(bbq_scout.is_settled([{}, {}, {}], noisy))

        # One characteristic that arrives as notify, read, notify is one source,
        # and a steady battery frame must not make a moving probe look still.
        char = "7edda774-045e-4bbf-909b-45d1991a2876"
        battery = {"transport": "gatt_read", "sourceId": bbq_scout.MEATER_BATTERY_CHAR_UUID, "rawHex": "0a00"}
        moving = [
            bbq_scout.window_signature([{"transport": t, "sourceId": char, "rawHex": raw}, battery])
            for t, raw in (("gatt_notify", "10"), ("gatt_read", "30"), ("gatt_notify", "50"))
        ]
        self.assertEqual([len(m) for m in moving], [1, 1, 1])
        self.assertFalse(bbq_scout.is_settled(moving))
        self.assertFalse(bbq_scout.is_settled([sig("aa2010"), {"other|2": b"\x01"}, sig("aa2010")], noisy))

        windows = iter(["0150ff", "0240c0", "033080", "042010", "052011", "062010", "072010"])
        calls = []

        async def capture() -> list:
            calls.append(1)
            return [frame(next(windows))]

        settled, waited = asyncio.run(
            bbq_scout.wait_until_settled(capture, noisy, max_seconds=60, window_seconds=4)
        )
        self.assertTrue(settled)
        self.assertEqual(len(calls), 6)
        self.assertEqual(waited, 24)

        async def always_moving() -> list:
            calls.append(1)
            return [frame(f"00{len(calls) * 7 % 256:02x}00")]

        settled, waited = asyncio.run(
            bbq_scout.wait_until_settled(always_moving, noisy, max_seconds=20, window_seconds=4)
        )
        self.assertFalse(settled)
        self.assertEqual(waited, 20)

    def test_the_ending_says_plainly_if_the_capture_was_sent(self) -> None:
        sent = bbq_scout.upload_result_lines(
            {"ok": True, "receiptCode": "SCOUT-AB12CD", "claimCode": "SCOUT-AB12CD-K7M2P9QX4TWN8RZ3"},
            "/tmp/capture.json",
            fancy=False,
        )
        text = "\n".join(sent)
        self.assertIn("| SENT. The project has your capture.", text)
        self.assertIn("Do not upload the file.", text)
        self.assertIn("https://braai.ai/contribute?claim=SCOUT-AB12CD-K7M2P9QX4TWN8RZ3", text)
        self.assertIn("type this claim code: SCOUT-AB12CD-K7M2P9QX4TWN8RZ3", text)

        failed = "\n".join(
            bbq_scout.upload_result_lines({"ok": False, "error": "HTTP 500"}, "/tmp/capture.json", fancy=False)
        )
        self.assertIn("NOT SENT", failed)
        self.assertIn("Reason: HTTP 500", failed)
        self.assertIn("/tmp/capture.json", failed)
        self.assertNotIn("claim", failed)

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
