"""Read BLE_SCOUT_V1 lines from a spare ESP32 that runs ble-scout.yaml.

Writes one JSON object per line: the scout's own fields plus `ts`, the computer's
clock in seconds since 1970. Opening the port restarts the ESP32, so the first
second holds boot text, which this script skips.

Usage: scout_serial.py <serial-port> <output.jsonl>
"""

import json
import re
import sys
import time

import serial

MARK = "BLE_SCOUT_V1 "
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def main() -> None:
    port, out_path = sys.argv[1], sys.argv[2]
    with serial.Serial(port, 115200, timeout=1) as link, open(out_path, "a", buffering=1) as out:
        while True:
            raw = link.readline()
            if not raw:
                continue
            line = ANSI.sub("", raw.decode("utf-8", errors="replace"))
            at = line.find(MARK)
            if at < 0:
                continue
            try:
                frame = json.loads(line[at + len(MARK):].strip())
            except json.JSONDecodeError:
                continue  # a line cut short by the serial buffer
            frame["ts"] = round(time.time(), 3)
            out.write(json.dumps(frame, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        # Ctrl+C is the normal way to stop this listener, so no traceback is shown.
        pass
