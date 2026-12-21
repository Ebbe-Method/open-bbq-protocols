"""Summarize one bench session: what each listener heard, and where they agree.

Usage: report.py <session-dir>

For each device it prints the name, the service identifiers, how many different
payloads it sent, and which listeners heard it. A device whose payload changes
between markers (baseline, ice-bath, kettle-ramp) is a device that broadcasts its readings.
"""

import collections
import json
import os
import struct
import sys


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    rows = []
    with open(path) as lines:
        for line in lines:
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                pass  # the last line of a listener that was stopped mid-write
    return rows


def payload_key(row):
    """The identity of a device across listeners: what it sends, not its address.

    Addresses differ by listener (macOS hides them, phones rotate them), so a
    device is matched on its service identifiers and manufacturer id.
    """
    return (tuple(sorted(row["uuids"])), tuple(sorted(m["id"] for m in row["mfg"])),
            tuple(sorted(s["uuid"] for s in row["svc"])))


def summarize(rows):
    devices = collections.defaultdict(lambda: {"names": set(), "payloads": set(), "rssi": [], "n": 0})
    for row in rows:
        key = payload_key(row)
        if not any(key):
            continue  # nothing to identify it by
        d = devices[key]
        d["n"] += 1
        d["rssi"].append(row["rssi"])
        if row["name"]:
            d["names"].add(row["name"])
        d["payloads"].add(json.dumps([row["mfg"], row["svc"]], sort_keys=True))
    return devices


def most_informative(key, listeners):
    """The listener that saw the most different payloads from this device.

    The ranking uses the largest payload count, so the printed numbers must come
    from the same listener. A listener that heard one payload many times must not
    hide the changes that a second listener recorded.
    """
    heard = [name for name, devices in listeners.items() if key in devices]
    best = max(heard, key=lambda name: (len(listeners[name][key]["payloads"]), listeners[name][key]["n"]))
    return best, heard


def read_btsnoop(path):
    """Count what the phone's Bluetooth packet log holds. None if there is no log."""
    if not os.path.exists(path):
        return None
    with open(path, "rb") as log:
        data = log.read()
    if data[:8] != b"btsnoop\0":
        return None
    out = {"records": 0, "connections": 0, "writes": 0, "notifications": 0, "first": None, "last": None}
    at = 16
    while at + 24 <= len(data):
        _orig, included, flags, _drops, stamp = struct.unpack(">IIIIq", data[at:at + 24])
        packet = data[at + 24:at + 24 + included]
        at += 24 + included
        out["records"] += 1
        out["first"] = out["first"] or stamp
        out["last"] = stamp
        if not packet:
            continue
        if packet[0] == 4 and len(packet) > 3 and packet[1] == 0x3E and packet[3] in (0x01, 0x0A):
            out["connections"] += 1
        # ACL data on the attribute channel (4): count app writes and device notifications.
        if packet[0] == 2 and len(packet) > 9 and struct.unpack("<H", packet[7:9])[0] == 4:
            if packet[9] in (0x12, 0x52) and flags & 1 == 0:
                out["writes"] += 1
            if packet[9] == 0x1B and flags & 1 == 1:
                out["notifications"] += 1
    return out


def main():
    session = sys.argv[1].rstrip("/")
    print(f"Session: {os.path.basename(session)}")
    markers = os.path.join(session, "markers.tsv")
    if os.path.exists(markers):
        with open(markers) as marker_file:
            marker_lines = marker_file.read().splitlines()[1:]
        for line in marker_lines:
            print("  marker:", line.replace("\t", "  "))

    listeners = {"esp32": summarize(read_jsonl(os.path.join(session, "scout.jsonl"))),
                 "computer": summarize(read_jsonl(os.path.join(session, "computer.jsonl")))}
    for name, devices in listeners.items():
        print(f"\n{name}: {len(devices)} kinds of device" if devices else f"\n{name}: no data")

    keys = set().union(*[set(d) for d in listeners.values()])
    ranked = sorted(keys, key=lambda k: -max(len(d[k]["payloads"]) if k in d else 0 for d in listeners.values()))
    print("\nDevices, most payload changes first:")
    for key in ranked[:25]:
        best_name, heard = most_informative(key, listeners)
        best = listeners[best_name][key]
        names = ", ".join(sorted(set().union(*(listeners[n][key]["names"] for n in heard)))) or "(no name)"
        counts = ", ".join(f"{n}: {len(listeners[n][key]['payloads'])} in {listeners[n][key]['n']} lines" for n in heard)
        print(f"  {names}")
        print(f"    services {list(key[0]) or '-'}  maker ids {list(key[1]) or '-'}  service data {list(key[2]) or '-'}")
        print(f"    different payloads by listener: {counts}")
        print(f"    signal at {best_name}: {min(best['rssi'])} to {max(best['rssi'])} dBm")

    phone = read_btsnoop(os.path.join(session, "btsnoop_hci.log"))
    print("\nphone packet log:", end=" ")
    if phone is None:
        print("none")
    else:
        minutes = round((phone["last"] - phone["first"]) / 60e6)
        print(f"{phone['records']} packets over {minutes} minutes, {phone['connections']} connections, "
              f"{phone['writes']} writes from apps, {phone['notifications']} notifications from devices")
        print("  The log starts when the phone's Bluetooth was last turned on, not at session start.")
        print("  Open it in Wireshark to read the packets.")


if __name__ == "__main__":
    main()
