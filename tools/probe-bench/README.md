# Probe bench

Record what a Bluetooth thermometer sends, from up to three listeners at the same time. Use the recording to find out how an unknown device works, before a decoder exists.

| Listener | What it records | What you need |
|---|---|---|
| ESP32 scout | Each advertisement, as a Grill Box hears it | A spare ESP32 on USB |
| Computer | The same advertisements from a second radio | Bluetooth on the computer |
| Android phone | The vendor app's screen, and each packet between the app and the device | An Android phone on USB |

You do not need all three. One listener gives a useful recording. Two listeners that agree give a recording you can trust.

The probe bench is for exploration. It does not make a Golden Capture Bundle. When you know how the device works, make the bundle with `bbq-capture` or `bbq_scout.py`. See [`docs/testing-bench.md`](../../docs/testing-bench.md).

## What each listener can see

A Class A device broadcasts its readings. It needs no connection. The ESP32 and the computer can read it.

A Class B or Class C device sends readings only after the vendor app connects. It needs the Android phone. The phone records the packets before encryption. An ESP32 cannot follow a connection between two other devices.

A fan controller receives commands over a connection. It always needs the Android phone.

## Setup

Do these steps one time.

1. Install the Python packages: `pip install bleak pyserial`
2. ESP32 scout: flash a spare board with `esphome run firmware/ble-scout/ble-scout.yaml --device <serial-port>`. Do not flash a Grill Box that is in use. The scout firmware has no Wi-Fi and no over-the-air update.
3. Android phone: install `adb` and `scrcpy` on the computer. On the phone, turn on Developer options, USB debugging and the Bluetooth HCI snoop log. Then turn Bluetooth off and on.

Settings, as environment variables:

| Variable | Default | Use |
|---|---|---|
| `BENCH_HOME` | `~/probe-bench` | The folder that holds the sessions |
| `BENCH_PY` | `python3` | The Python that has `bleak` and `pyserial` |
| `BENCH_SCOUT_PORT` | The first `/dev/cu.usbserial-*` port | The serial port of the ESP32 scout |
| `BENCH_COMPUTER_SCAN` | `1` | Set to `0` to skip the computer listener |

On macOS, run `bench.sh` from Terminal. macOS asks for Bluetooth permission the first time. macOS stops a program that cannot ask for this permission. Some editors and agent apps cannot ask. If you must run from one of them, set `BENCH_COMPUTER_SCAN=0`.

`bench.sh` is tested on macOS only. On Linux, set `BENCH_SCOUT_PORT`. Windows needs a port of `bench.sh`. The three Python files work on each system.

## Record one device

Put the device near the listeners. Move other thermometers away, or turn them off. Follow the return-safe rules in [`docs/testing-bench.md`](../../docs/testing-bench.md).

```bash
./bench.sh start govee-h5191
./bench.sh mark baseline
```

Change one thing, wait 30 seconds, then mark it. Use the stage names from the testing bench guide: `baseline`, `ice-bath`, `kettle-ramp`, `gradient`, `oven`, `unlit-grill-rf`. Write the reference thermometer reading in the note.

```bash
./bench.sh mark ice-bath "reference thermometer reads 0.4 C"
./bench.sh mark kettle-ramp "reference thermometer reads 71.2 C"
./bench.sh stop
./bench.sh report
```

For a fan controller, mark each command you send in the vendor app: `fan-on`, `fan-off`, `target-250`.

`stop` takes about 3 minutes when a phone is attached, because it pulls the phone's Bluetooth log.

## What a session holds

Sessions are saved in `$BENCH_HOME/sessions/<date>-<time>-<device>/`.

| File | Contents |
|---|---|
| `markers.tsv` | The time of each marker, in UTC |
| `scout.jsonl` | One line for each advertisement the ESP32 heard |
| `computer.jsonl` | One line for each advertisement the computer heard |
| `btsnoop_hci.log` | The phone's Bluetooth packet log. Open it in Wireshark |
| `screen.mkv` | The phone's screen |
| `manifest.json` | The markers and the size of each file |

Each line in the `.jsonl` files has the same shape:

```json
{"address":"02:11:22:33:44:55","rssi":-50,"name":"","uuids":["0x9151"],"mfg":[{"id":"0x4433","data":"5541000201c8390400c8ffffffff07d0ffffffff"}],"svc":[],"ts":1797782071.5}
```

## Read the report

`report` lists the devices by the number of different payloads each one sent. A thermometer that broadcasts its readings is near the top, because its payload changes when the temperature changes. Then:

1. Find the bytes that change between the `baseline`, `ice-bath` and `kettle-ramp` markers.
2. Compare those bytes with the reference thermometer readings in your notes.
3. If the payload does not change with temperature, the device sends readings over a connection. Read `btsnoop_hci.log`.

## Privacy

A session is raw data. Do not commit a session, and do not attach one to an issue.

- The session files hold the real Bluetooth address of each device in range, which includes devices that are not yours.
- The phone's Bluetooth log holds each packet the phone sent or received while the log was on.
- The screen recording can show your account name in the vendor app.

`stop` pulls a bug report from the phone to get the Bluetooth log. The bug report holds personal data. `stop` keeps only the Bluetooth log and deletes the rest.

To share a capture, make a Golden Capture Bundle. `bbq-capture` and `bbq_scout.py` replace each address before they write a file.

## Limits

- The phone's Bluetooth log starts when Bluetooth was last turned on. It is not cut to the session. Use the marker times to find the session in it.
- macOS hides the real Bluetooth address of each device. Match a device between listeners by its service identifiers and payload.
- The ESP32 scout prints a device again only when its payload changes, or after 10 seconds. It is not a count of each packet.

## Ideas for contributors

- A converter from a session to a Golden Capture Bundle.
- A parser for `btsnoop_hci.log` in `packages/capture-cli`.
- A window that shows the listeners side by side while a session runs.
- A port of `bench.sh` to Python, so it runs on Windows.
