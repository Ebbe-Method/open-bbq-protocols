"""Unit tests for report.py. Run: python3 -m unittest discover -s tools/probe-bench -p "test_*.py"."""

import json
import os
import struct
import tempfile
import unittest

import report


def row(address, payload, uuids=("0x9151",), name=""):
    return {"address": address, "rssi": -50, "name": name, "uuids": list(uuids),
            "mfg": [{"id": "0x4433", "data": payload}], "svc": [], "ts": 1.0}


def btsnoop(packets):
    """Build a btsnoop file from (flags, bytes) pairs."""
    out = b"btsnoop\0" + struct.pack(">II", 1, 1002)
    for stamp, (flags, packet) in enumerate(packets, start=1):
        out += struct.pack(">IIIIq", len(packet), len(packet), flags, 0, stamp * 1_000_000) + packet
    return out


class ReportTest(unittest.TestCase):
    def test_same_device_is_matched_across_addresses(self):
        # macOS hides the real address, so two listeners report different addresses.
        devices = report.summarize([row("02:11:22:33:44:55", "aa"), row("5B1C-UUID", "bb")])
        self.assertEqual(len(devices), 1)
        only = next(iter(devices.values()))
        self.assertEqual(only["n"], 2)
        self.assertEqual(len(only["payloads"]), 2)

    def test_repeated_payload_counts_once(self):
        devices = report.summarize([row("02:11:22:33:44:55", "aa")] * 5)
        self.assertEqual(len(next(iter(devices.values()))["payloads"]), 1)

    def test_row_with_nothing_to_identify_it_is_skipped(self):
        empty = {"address": "x", "rssi": -80, "name": "", "uuids": [], "mfg": [], "svc": [], "ts": 1.0}
        self.assertEqual(len(report.summarize([empty])), 0)

    def test_most_informative_listener_is_chosen_by_payload_count_not_line_count(self):
        # The scout saw 3 different payloads. The computer saw one payload 10 times.
        scout = report.summarize([row("a", "aa"), row("a", "bb"), row("a", "cc")])
        computer = report.summarize([row("b", "aa")] * 10)
        key = next(iter(scout))
        best, heard = report.most_informative(key, {"esp32": scout, "computer": computer})
        self.assertEqual(best, "esp32")
        self.assertEqual(heard, ["esp32", "computer"])

    def test_most_informative_listener_when_only_one_heard_the_device(self):
        scout = report.summarize([row("a", "aa")])
        key = next(iter(scout))
        self.assertEqual(report.most_informative(key, {"esp32": scout, "computer": {}}), ("esp32", ["esp32"]))

    def test_read_jsonl_skips_a_line_cut_short(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "scout.jsonl")
            with open(path, "w") as out:
                out.write(json.dumps(row("a", "aa")) + "\n" + '{"address":"b","rs')
            self.assertEqual(len(report.read_jsonl(path)), 1)
            self.assertEqual(report.read_jsonl(os.path.join(folder, "missing.jsonl")), [])

    def test_read_btsnoop_counts_connections_writes_and_notifications(self):
        connection = bytes([4, 0x3E, 19, 0x01]) + bytes(18)
        acl = lambda opcode: bytes([2, 0x40, 0x00, 7, 0, 3, 0, 4, 0, opcode, 0x10, 0x00])
        packets = [(1, connection), (0, acl(0x52)), (0, acl(0x12)), (1, acl(0x1B)), (0, bytes([1, 3, 0x0C, 0]))]
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "btsnoop_hci.log")
            with open(path, "wb") as out:
                out.write(btsnoop(packets))
            got = report.read_btsnoop(path)
        self.assertEqual((got["records"], got["connections"], got["writes"], got["notifications"]), (5, 1, 2, 1))

    def test_read_btsnoop_rejects_a_file_that_is_not_a_log(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "btsnoop_hci.log")
            with open(path, "wb") as out:
                out.write(b"not a log")
            self.assertIsNone(report.read_btsnoop(path))


if __name__ == "__main__":
    unittest.main()
