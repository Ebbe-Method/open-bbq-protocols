"""Listen-only Bluetooth LE scan from the computer. Connects to nothing.

Writes one JSON object per advertisement that changed, in the same shape as
scout_serial.py, so the two files can be compared line for line.

macOS hides the real Bluetooth address. On macOS `address` is a per-computer identifier,
so match a device across listeners by its service identifiers and payload, not
by address. macOS asks for Bluetooth permission the first time this runs.

Usage: computer_scan.py <output.jsonl>
"""

import asyncio
import json
import sys
import time

from bleak import BleakScanner

REPEAT_SECONDS = 10


def short_uuid(uuid: str) -> str:
    """Write a 16-bit identifier the way the ESP32 scout does: 0x9151."""
    uuid = uuid.lower()
    if uuid.startswith("0000") and uuid.endswith("-0000-1000-8000-00805f9b34fb"):
        return "0x" + uuid[4:8].upper()
    return uuid.upper()


async def main() -> None:
    with open(sys.argv[1], "a", buffering=1) as out:
        seen: dict[str, tuple[str, float]] = {}

        def heard(device, adv) -> None:
            frame = {
                "address": device.address,
                "rssi": adv.rssi,
                "name": adv.local_name or "",
                "uuids": [short_uuid(u) for u in adv.service_uuids],
                "mfg": [{"id": f"0x{cid:04X}", "data": data.hex()} for cid, data in adv.manufacturer_data.items()],
                "svc": [{"uuid": short_uuid(u), "data": data.hex()} for u, data in adv.service_data.items()],
            }
            body = json.dumps([frame["uuids"], frame["mfg"], frame["svc"]])
            now = time.time()
            last = seen.get(device.address)
            if last and last[0] == body and now - last[1] < REPEAT_SECONDS:
                return
            seen[device.address] = (body, now)
            frame["ts"] = round(now, 3)
            out.write(json.dumps(frame, separators=(",", ":")) + "\n")

        async with BleakScanner(heard, scanning_mode="active"):
            await asyncio.Event().wait()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        # Ctrl+C is the normal way to stop this listener, so no traceback is shown.
        pass
