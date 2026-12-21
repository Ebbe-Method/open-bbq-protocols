#!/bin/bash
# Probe bench: record one device with three listeners at the same time.
#
#   ESP32 scout   every Bluetooth advertisement, as a grill box would hear it
#   Computer      the same advertisements from a second radio
#   Android phone the vendor app's screen, plus every packet between the app
#                 and the device (the phone's Bluetooth HCI snoop log)
#
#   bench.sh start <device-slug>     start all listeners
#   bench.sh mark <label> [note]     stamp a moment: baseline, ice-bath, kettle-ramp, fan-on ...
#   bench.sh status                  show the session and which listeners run
#   bench.sh stop                    stop, pull the phone's Bluetooth log, write the manifest
#   bench.sh report [session-dir]    summarize a session (the newest one by default)
#
# Sessions are kept outside the repo, in $BENCH_HOME/sessions/. They hold raw
# captures and screen recordings, which do not belong in git.
set -euo pipefail

BENCH_HOME="${BENCH_HOME:-$HOME/probe-bench}"
BENCH_PY="${BENCH_PY:-python3}"
HERE="$(cd "$(dirname "$0")" && pwd)"
CURRENT="$BENCH_HOME/current"

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
session() { [ -L "$CURRENT" ] && readlink "$CURRENT" || { echo "No session is running." >&2; exit 1; }; }
alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

start() {
  local slug="${1:?give a device slug, for example govee-h5191}"
  mkdir -p "$BENCH_HOME"
  [ -L "$CURRENT" ] && { echo "A session is already running: $(readlink "$CURRENT")" >&2; exit 1; }
  # Seconds in the name, and a refusal to reuse a folder: a second start in the same
  # minute must not write over the markers of the first session or add to its captures.
  local dir="$BENCH_HOME/sessions/$(date +%Y-%m-%d-%H%M%S)-$slug"
  [ -e "$dir" ] && { echo "The session folder exists already: $dir. Wait one second and start again." >&2; exit 1; }
  mkdir -p "$dir"
  printf 'time\tlabel\tnote\n%s\tstart\t%s\n' "$(now)" "$slug" > "$dir/markers.tsv"

  local port="${BENCH_SCOUT_PORT:-$(ls /dev/cu.usbserial-* 2>/dev/null | head -1 || true)}"
  if [ -n "$port" ]; then
    nohup "$BENCH_PY" "$HERE/scout_serial.py" "$port" "$dir/scout.jsonl" > "$dir/scout.err" 2>&1 &
    echo $! > "$dir/scout.pid"
  else
    echo "ESP32 scout: no serial port found, skipped."
  fi

  # BENCH_COMPUTER_SCAN=0 skips this listener. Use it when the program that runs
  # bench.sh cannot have Bluetooth permission (see the README).
  if [ "${BENCH_COMPUTER_SCAN:-1}" = 1 ]; then
    nohup "$BENCH_PY" "$HERE/computer_scan.py" "$dir/computer.jsonl" > "$dir/computer.err" 2>&1 &
    echo $! > "$dir/computer.pid"
  else
    echo "Computer scan: skipped (BENCH_COMPUTER_SCAN=0)."
  fi

  if adb get-state >/dev/null 2>&1; then
    adb shell dumpsys bluetooth_manager | grep -q 'mSnoopLogSettingAtEnable = full' \
      || echo "Android: the Bluetooth HCI snoop log is not on. The packet log will be empty."
    if command -v scrcpy >/dev/null; then
      nohup scrcpy --window-title "Bench: $slug" --max-size 1280 --stay-awake \
        --record "$dir/screen.mkv" > "$dir/screen.err" 2>&1 &
      echo $! > "$dir/screen.pid"
    fi
    echo android > "$dir/android.flag"
  else
    echo "Android: no phone on adb, skipped."
  fi

  ln -s "$dir" "$CURRENT"
  echo "Session started: $dir"

  # A listener that stops at once leaves a session that looks complete but is not.
  sleep 3
  for name in scout computer screen; do
    if [ -f "$dir/$name.pid" ] && ! alive "$dir/$name.pid"; then
      echo "WARNING: the $name listener stopped at once. See $dir/$name.err"
      if [ "$name" = computer ]; then
        echo "  macOS stops a program that uses Bluetooth when the app that started it cannot"
        echo "  ask for Bluetooth permission. Run bench.sh from Terminal, which can ask."
        echo "  Or set BENCH_COMPUTER_SCAN=0 to skip this listener."
      fi
    fi
  done
}

mark() {
  local dir; dir="$(session)"
  printf '%s\t%s\t%s\n' "$(now)" "${1:?give a label}" "${2:-}" >> "$dir/markers.tsv"
  echo "Marked: $1"
}

status() {
  local dir; dir="$(session)"
  echo "Session: $dir"
  for name in scout computer screen; do
    if alive "$dir/$name.pid"; then echo "  $name: running"; else echo "  $name: not running"; fi
  done
  for file in scout.jsonl computer.jsonl; do
    [ -f "$dir/$file" ] && echo "  $file: $(wc -l < "$dir/$file" | tr -d ' ') lines"
  done
  tail -n +2 "$dir/markers.tsv" | sed 's/^/  marker: /'
}

stop() {
  local dir; dir="$(session)"
  printf '%s\tstop\t\n' "$(now)" >> "$dir/markers.tsv"
  for name in scout computer screen; do
    # TERM, not INT: a background job started by a script ignores INT. scrcpy closes
    # the video file correctly on TERM.
    if alive "$dir/$name.pid"; then kill -TERM "$(cat "$dir/$name.pid")" 2>/dev/null || true; fi
  done
  sleep 3
  for name in scout computer screen; do
    if alive "$dir/$name.pid"; then echo "WARNING: the $name listener did not stop (process $(cat "$dir/$name.pid"))." >&2; fi
  done
  rm -f "$dir"/*.pid

  if [ -f "$dir/android.flag" ] && adb get-state >/dev/null 2>&1; then
    echo "Pulling the phone's Bluetooth log. This takes about 3 minutes."
    local tmp; tmp="$(mktemp -d)"
    if adb bugreport "$tmp/report.zip" >/dev/null 2>&1 \
       && unzip -o -q -j "$tmp/report.zip" 'FS/data/log/bt/btsnoop_hci.log*' -d "$dir"; then
      echo "Saved the Bluetooth packet log."
    else
      echo "Could not pull the Bluetooth packet log." >&2
    fi
    # The report holds personal data from the phone. Only the Bluetooth log is kept.
    rm -rf "$tmp"
    rm -f "$dir/android.flag"
  fi

  "$BENCH_PY" - "$dir" <<'PY'
import json, os, sys
d = sys.argv[1]
count = lambda f: sum(1 for _ in open(os.path.join(d, f))) if os.path.exists(os.path.join(d, f)) else None
size = lambda f: os.path.getsize(os.path.join(d, f)) if os.path.exists(os.path.join(d, f)) else None
markers = [l.rstrip("\n").split("\t") for l in open(os.path.join(d, "markers.tsv"))][1:]
json.dump({
    "session": os.path.basename(d),
    "markers": [{"time": m[0], "label": m[1], "note": m[2] if len(m) > 2 else ""} for m in markers],
    "scout_lines": count("scout.jsonl"),
    "computer_lines": count("computer.jsonl"),
    "android_btsnoop_bytes": size("btsnoop_hci.log"),
    "screen_recording_bytes": size("screen.mkv"),
}, open(os.path.join(d, "manifest.json"), "w"), indent=2)
print(open(os.path.join(d, "manifest.json")).read())
PY
  rm "$CURRENT"
  echo "Session saved: $dir"
}

case "${1:-}" in
  start) shift; start "$@" ;;
  mark) shift; mark "$@" ;;
  status) status ;;
  stop) stop ;;
  report) shift; "$BENCH_PY" "$HERE/report.py" "${1:-$(ls -d "$BENCH_HOME"/sessions/*/ | tail -1)}" ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
