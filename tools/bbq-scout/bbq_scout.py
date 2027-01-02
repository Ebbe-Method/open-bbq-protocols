#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["bleak"]
# ///
"""Standalone BBQ probe capture helper (Python 3 + bleak).

Run on macOS, Windows, or Linux with zero repo clone required.
Captures passive BLE advertisements, full GATT service trees, and clean
kitchen temperature checkpoints, then scrubs all personal data locally.

MIT License — https://github.com/Ebbe-Method/open-bbq-protocols
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import copy
import datetime
import hashlib
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

SCHEMA_VERSION = "1.0"
DEFAULT_SCRUB_SALT = "open-bbq-protocols-v1"
DEFAULT_SUBMIT_URL = "https://api.braai.ai/functions/v1/probe-contribute"

BLE_DIS_SERVICE_UUID = "0000180a-0000-1000-8000-00805f9b34fb"
BLE_BATTERY_SERVICE_UUID = "0000180f-0000-1000-8000-00805f9b34fb"
BLE_DIS_MODEL_CHAR_UUID = "00002a24-0000-1000-8000-00805f9b34fb"
BLE_DIS_SERIAL_CHAR_UUID = "00002a25-0000-1000-8000-00805f9b34fb"
BLE_DIS_FIRMWARE_CHAR_UUID = "00002a26-0000-1000-8000-00805f9b34fb"
BLE_DIS_HARDWARE_CHAR_UUID = "00002a27-0000-1000-8000-00805f9b34fb"
BLE_DIS_MANUFACTURER_CHAR_UUID = "00002a29-0000-1000-8000-00805f9b34fb"
BLE_BATTERY_LEVEL_CHAR_UUID = "00002a19-0000-1000-8000-00805f9b34fb"
MEATER_BATTERY_CHAR_UUID = "2adb4877-68d8-4884-bd3c-d83853bf27b8"

BATTERY_ONLY_CHAR_UUIDS = frozenset((MEATER_BATTERY_CHAR_UUID, BLE_BATTERY_LEVEL_CHAR_UUID))
PROTOCOLS_EMBEDDING_BATTERY = frozenset(("thermopro_tp938", "govee_h5055", "combustion"))
COMPANY_IDS_EMBEDDING_BATTERY = frozenset(("ec88", "88ec", "0301", "09c7"))

KNOWN_BLE_PROFILES: tuple[dict[str, Any], ...] = (
    {
        "id": "chefiq",
        "brand": "Chef iQ",
        "models": ("CQ60", "CQ60-4C-HUB"),
        "protocolClass": "A",
        "defaultSensorRole": "tip",
        "promptExample": "72.5 or tip=72.5,ambient=74.0",
        "companyIds": ("05cd",),
        "serviceUuids": ("048a00ff-cd06-4d57-a048-ccd5cb9f8f43",),
        "characteristicUuids": ("048af000-cd06-4d57-a048-ccd5cb9f8f43",),
        "localNamePrefixes": ("CQ60", "CHEF iQ"),
    },
    {
        "id": "meater",
        "brand": "MEATER",
        "models": ("MEATER", "MEATER+", "MEATER 2 Plus", "MEATER Pro"),
        "protocolClass": "B",
        "defaultSensorRole": "tip",
        "promptExample": "72.5 or tip=72.5,ambient=74.0",
        "companyIds": (),
        "serviceUuids": (
            "a75cc7fc-c956-488f-ac2a-2dbc08b63a04",
            "c9e2746c-59f1-4e54-a0dd-e1e54555cf8b",
        ),
        "characteristicUuids": (
            "7edda774-045e-4bbf-909b-45d1991a2876",
            MEATER_BATTERY_CHAR_UUID,
        ),
        "localNamePrefixes": ("MEATER",),
    },
    {
        "id": "thermopro_tp938",
        "brand": "ThermoPro",
        "models": ("TP938", "TP920W"),
        "protocolClass": "B",
        "defaultSensorRole": "grill",
        "promptExample": "72.5 or grill=72.5",
        "companyIds": (),
        "serviceUuids": ("1086fff0-3343-4817-8bb2-b32206336ce8",),
        "characteristicUuids": (
            "1086fff1-3343-4817-8bb2-b32206336ce8",
            "1086fff2-3343-4817-8bb2-b32206336ce8",
        ),
        "localNamePrefixes": ("TP938", "TP920"),
    },
    {
        "id": "govee_h5055",
        "brand": "Govee",
        "models": ("H5055",),
        "protocolClass": "A",
        "defaultSensorRole": "probe1",
        "promptExample": "72.5 or probe1=72.5,probe2=74.0",
        "companyIds": ("ec88", "88ec", "0301"),
        "serviceUuids": ("00005550-0000-1000-8000-00805f9b34fb",),
        "characteristicUuids": (),
        "localNamePrefixes": ("Govee_H5055", "GVH5055"),
    },
    {
        "id": "inkbird_ibbq",
        "brand": "Inkbird",
        "models": ("IBT-2X", "IBT-4XS", "IBT-6XS"),
        "protocolClass": "B",
        "defaultSensorRole": "probe1",
        "promptExample": "72.5 or probe1=72.5,probe2=74.0",
        "companyIds": (),
        "serviceUuids": ("0000fff0-0000-1000-8000-00805f9b34fb",),
        "characteristicUuids": (
            "0000fff2-0000-1000-8000-00805f9b34fb",
            "0000fff4-0000-1000-8000-00805f9b34fb",
            "0000fff5-0000-1000-8000-00805f9b34fb",
        ),
        "localNamePrefixes": ("iBBQ", "xBBQ", "IBT-"),
    },
    {
        "id": "combustion",
        "brand": "Combustion Inc.",
        "models": ("Predictive Thermometer", "Predictive Thermometer Gen 2"),
        "protocolClass": "A",
        "defaultSensorRole": "tip",
        "promptExample": "72.5 or tip=72.5,ambient=74.0",
        "companyIds": ("09c7",),
        "serviceUuids": (),
        "characteristicUuids": (),
        "localNamePrefixes": ("Combustion",),
    },
)

# ASD-STE100 safety warnings and step instructions (active voice, imperative, <= 20 words).
SAFETY_WARNINGS: tuple[str, ...] = (
    "WARNING: Do not heat the metal tip above 195 F (90 C).",
    "WARNING: Do not put a probe with a wire plug into water.",
    "WARNING: Do not use smoke, oil, or food in this test.",
)

PRIVACY_NOTICE: tuple[str, ...] = (
    "This tool removes your device ID, serial number, email, and IP address before it saves the file.",
    "You do not need a GitHub account to send your file.",
)

BENCH_STAGES: tuple[dict[str, Any], ...] = (
    {
        "number": 1,
        "stage": "baseline",
        "title": "Room Temperature Test",
        "optional": False,
        "instructions": (
            "Put the clean probe on a dry kitchen counter.",
            "Wait 30 seconds until the probe temperature stops.",
            "Then select Record now.",
        ),
    },
    {
        "number": 2,
        "stage": "ice-bath",
        "title": "Ice Water Test",
        "optional": False,
        "instructions": (
            "Fill a glass with ice and cold water.",
            "Put the metal tip into the ice water.",
            "Keep any wire plug dry above the water.",
            "Then select Record now. The tool waits until the temperature stops.",
        ),
    },
    {
        "number": 3,
        "stage": "kettle-ramp",
        "title": "Hot Water Test",
        "optional": False,
        "instructions": (
            "WARNING: Do not heat the metal tip above 195 F (90 C).",
            "Fill a mug with hot tap water or warm kettle water (150 F to 185 F).",
            "Put the metal tip into the hot water.",
            "Then select Record now. The tool waits until the temperature stops.",
        ),
    },
    {
        "number": 4,
        "stage": "gradient",
        "title": "Split Sensor Test (Optional)",
        "optional": True,
        "instructions": (
            "Put only the metal tip into cool water.",
            "Keep the back handle in warm dry air.",
            "Select Record now, or select Skip.",
        ),
    },
    {
        "number": 5,
        "stage": "sentinel",
        "title": "Charger or Off Test (Optional)",
        "optional": True,
        "instructions": (
            "Remove the probe from water.",
            "Dry the probe with a clean towel.",
            "Put the probe into its charger, or unplug one wire sensor.",
            "Select Record now, or select Skip.",
        ),
    },
)

MAC_RE = re.compile(
    r"\b([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):"
    r"([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2}):([0-9A-Fa-f]{2})\b"
)
EXACT_MAC_RE = re.compile(r"^[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}$")
EXACT_ANON_SERIAL_RE = re.compile(r"^anon-[0-9a-f]{12}$")
COMPACT_HEX_MAC_RE = re.compile(r"^[0-9a-f]{12}$")
EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
IPV4_RE = re.compile(
    r"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b"
)
BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/-]+=*", re.IGNORECASE)
WIFI_SECRET_RE = re.compile(
    r'((?:ssid|psk|wifi_password|password|api[_-]?key)\s*[:=]\s*)(?:"[^"]*"|\'[^\']*\'|\S+)',
    re.IGNORECASE,
)


def utc_now_iso() -> str:
    return (
        datetime.datetime.now(datetime.timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.strip().lower()).strip("-")
    return slug or "probe"


def is_scrubbed_mac(mac: str) -> bool:
    trimmed = mac.strip()
    if not EXACT_MAC_RE.match(trimmed):
        return False
    first_octet = int(trimmed[:2], 16)
    return (first_octet & 0x02) != 0


def hash_mac_address(mac: str, salt: str = DEFAULT_SCRUB_SALT) -> str:
    """Deterministically hash a hardware MAC/ID into a locally-administered unicast MAC.

    Byte-for-byte parity with packages/protocols/src/scrubber.ts:
      digest = sha256(f"{salt}:mac:{mac.strip().upper()}")
      b0 = (digest[0] | 0x02) & 0xFE
    """
    normalized = mac.strip().upper()
    digest = hashlib.sha256(f"{salt}:mac:{normalized}".encode("utf-8")).digest()
    b0 = (digest[0] | 0x02) & 0xFE
    octets = (b0, digest[1], digest[2], digest[3], digest[4], digest[5])
    return ":".join(f"{b:02X}" for b in octets)


def hash_serial(serial: str, salt: str = DEFAULT_SCRUB_SALT) -> str:
    """Deterministically anonymize a device serial into `anon-<12 hex>`."""
    digest_hex = hashlib.sha256(f"{salt}:serial:{serial.strip()}".encode("utf-8")).hexdigest()[:12]
    return f"anon-{digest_hex}"


def scrub_combustion_serial(hex_str: str, salt: str = DEFAULT_SCRUB_SALT) -> str:
    """Anonymize Combustion Inc. 0x09C7 4-byte binary serial while keeping temp bytes."""
    lower = hex_str.lower()
    has_company_prefix = len(lower) >= 40 and lower.startswith("c709")
    serial_offset = 6 if has_company_prefix else 2
    min_chars = 40 if has_company_prefix else 36
    if len(lower) < min_chars:
        return lower
    product_type_hex = lower[serial_offset - 2 : serial_offset]
    if product_type_hex != "01":
        return lower
    orig_serial_hex = lower[serial_offset : serial_offset + 8]
    hashed_serial_hex = hashlib.sha256(
        f"{salt}:combustion-serial:{orig_serial_hex}".encode("utf-8")
    ).hexdigest()[:8]
    return lower[:serial_offset] + hashed_serial_hex + lower[serial_offset + 8 :]


def scrub_text(text: str, salt: str = DEFAULT_SCRUB_SALT) -> str:
    """Scrub MAC addresses, emails, IPv4 addresses, Bearer tokens, and Wi-Fi/API secrets."""
    out = MAC_RE.sub(lambda m: hash_mac_address(m.group(0), salt), text)
    out = EMAIL_RE.sub("[redacted-email]", out)
    out = IPV4_RE.sub("[redacted-ip]", out)
    out = BEARER_RE.sub("Bearer [redacted-token]", out)
    out = WIFI_SECRET_RE.sub(r"\1[redacted]", out)
    return out


def _is_dis_serial_uuid(uuid_str: str) -> bool:
    norm = uuid_str.strip().lower().removeprefix("0x")
    return norm == BLE_DIS_SERIAL_CHAR_UUID or norm == "2a25"


def _is_already_anon_serial_hex(hex_str: str) -> bool:
    lower = hex_str.strip().lower()
    if len(lower) != 34 or not re.fullmatch(r"[0-9a-f]{34}", lower):
        return False
    try:
        ascii_val = bytes.fromhex(lower).decode("ascii")
    except ValueError:
        return False
    return bool(EXACT_ANON_SERIAL_RE.match(ascii_val))


def _format_compact_hex_as_mac(compact_hex: str) -> str:
    upper = compact_hex.upper()
    return ":".join(upper[i : i + 2] for i in range(0, 12, 2))


def _scrub_embedded_mac_at_offset(hex_str: str, char_offset: int, salt: str) -> str:
    mac_slice = hex_str[char_offset : char_offset + 12]
    if not COMPACT_HEX_MAC_RE.match(mac_slice):
        return hex_str
    hashed_compact = hash_mac_address(_format_compact_hex_as_mac(mac_slice), salt).replace(":", "").lower()
    return hex_str[:char_offset] + hashed_compact + hex_str[char_offset + 12 :]


def scrub_sample(sample: dict[str, Any], salt: str = DEFAULT_SCRUB_SALT) -> dict[str, Any]:
    """Scrub a single Golden Capture Bundle sample with exact TypeScript scrubber parity."""
    cloned = copy.deepcopy(sample)
    frame = cloned.get("frame", {})
    orig_mac = str(frame.get("address", "00:00:00:00:00:00")).strip().upper()
    orig_compact = orig_mac.replace(":", "").lower()
    scrubbed_mac = hash_mac_address(orig_mac, salt)
    scrubbed_compact = scrubbed_mac.replace(":", "").lower()

    proto = str(frame.get("protocol", "")).lower()
    company_id = str(frame.get("companyId", "")).lower()
    local_name_lower = str(frame.get("localName", "")).lower()
    is_combustion = proto == "combustion" or company_id == "09c7"
    is_chefiq = proto in ("chefiq", "chef_iq", "cq60", "chefiq_cq60") or company_id == "05cd"
    is_inkbird_passive = frame.get("transport") == "ble_mfg" and (
        proto in ("inkbird_ibbq", "inkbird", "ibbq", "ibt-2x", "ibt-4xs", "ibt-6xs")
        or local_name_lower.startswith(("ibbq", "xbbq", "ibt-"))
    )

    def replace_embedded(hex_val: str | None, is_primary_raw: bool) -> str | None:
        if not hex_val:
            return None
        out = hex_val.lower()
        # Protocol-aware MAC anonymization (works even when frame.address is a macOS CoreBluetooth UUID)
        if is_chefiq and len(out) >= 16 and out.startswith("03"):
            out = _scrub_embedded_mac_at_offset(out, 4, salt)
        elif is_primary_raw and is_inkbird_passive and len(out) >= 24:
            out = _scrub_embedded_mac_at_offset(out, 4, salt)
        if COMPACT_HEX_MAC_RE.match(orig_compact) and orig_compact in out:
            out = out.replace(orig_compact, scrubbed_compact)
        if is_primary_raw and is_combustion:
            out = scrub_combustion_serial(out, salt)
        return out

    frame["address"] = scrubbed_mac
    if "rawHex" in frame and frame["rawHex"] is not None:
        frame["rawHex"] = replace_embedded(str(frame["rawHex"]), True)
    if "statusHex" in frame and frame["statusHex"] is not None:
        frame["statusHex"] = replace_embedded(str(frame["statusHex"]), False)
    if "localName" in frame and frame["localName"] is not None:
        frame["localName"] = scrub_text(str(frame["localName"]), salt)

    cloned["frame"] = frame
    if "description" in cloned and cloned["description"] is not None:
        cloned["description"] = scrub_text(str(cloned["description"]), salt)
    return cloned


def scrub_metadata(metadata: dict[str, Any], salt: str = DEFAULT_SCRUB_SALT) -> dict[str, Any]:
    cloned = copy.deepcopy(metadata)
    if "notes" in cloned and cloned["notes"] is not None:
        cloned["notes"] = scrub_text(str(cloned["notes"]), salt)
    return cloned


def scrub_gatt_tree(
    gatt_tree: dict[str, Any] | None, salt: str = DEFAULT_SCRUB_SALT
) -> dict[str, Any] | None:
    if gatt_tree is None:
        return None
    cloned = copy.deepcopy(gatt_tree)
    for svc in cloned.get("services", []):
        if "description" in svc and svc["description"] is not None:
            svc["description"] = scrub_text(str(svc["description"]), salt)
        for ch in svc.get("characteristics", []):
            if "description" in ch and ch["description"] is not None:
                ch["description"] = scrub_text(str(ch["description"]), salt)
            if (
                "sampleValueHex" in ch
                and ch["sampleValueHex"] is not None
                and _is_dis_serial_uuid(str(ch.get("uuid", "")))
                and not _is_already_anon_serial_hex(str(ch["sampleValueHex"]))
            ):
                anon_serial = hash_serial(str(ch["sampleValueHex"]), salt)
                ch["sampleValueHex"] = anon_serial.encode("utf-8").hex()
    return cloned


def scrub_bundle(bundle: dict[str, Any], salt: str = DEFAULT_SCRUB_SALT) -> dict[str, Any]:
    """Scrub a full probe-contribute / Golden Capture Bundle JSON object."""
    cloned = copy.deepcopy(bundle)
    if isinstance(cloned.get("metadata"), dict):
        cloned["metadata"] = scrub_metadata(cloned["metadata"], salt)
    if isinstance(cloned.get("samples"), list):
        cloned["samples"] = [scrub_sample(s, salt) for s in cloned["samples"]]
    if "gattTree" in cloned:
        cloned["gattTree"] = scrub_gatt_tree(cloned["gattTree"], salt)
    if isinstance(cloned.get("notes"), str):
        cloned["notes"] = scrub_text(cloned["notes"], salt)
    return cloned


def match_known_profile(
    local_name: str | None = None,
    company_ids: list[str] | tuple[str, ...] = (),
    service_uuids: list[str] | tuple[str, ...] = (),
    probe_hint: str | None = None,
) -> dict[str, Any] | None:
    """Match a discovered BLE device against KNOWN_BLE_PROFILES."""
    norm_name = (local_name or "").strip().lower()
    norm_cids = {c.strip().lower().removeprefix("0x").zfill(4) for c in company_ids}
    norm_svcs = {u.strip().lower() for u in service_uuids}

    for profile in KNOWN_BLE_PROFILES:
        if any(cid in norm_cids for cid in profile["companyIds"]):
            return profile
        if any(svc in norm_svcs for svc in profile["serviceUuids"]):
            return profile
        if norm_name and any(
            norm_name.startswith(prefix.lower()) for prefix in profile["localNamePrefixes"]
        ):
            return profile

    if probe_hint:
        hint = probe_hint.strip().lower()
        for profile in KNOWN_BLE_PROFILES:
            if (
                hint == profile["id"]
                or hint in profile["brand"].lower()
                or any(hint in m.lower() for m in profile["models"])
            ):
                if norm_name and hint in norm_name:
                    return profile
    return None


def default_sensor_role_for_profile(profile: dict[str, Any] | None) -> str:
    """Return the primary sensor role expected by the matched protocol decoder."""
    if profile and isinstance(profile.get("defaultSensorRole"), str):
        return str(profile["defaultSensorRole"])
    return "tip"


def parse_reference_temperatures(
    raw_input: str, default_role: str = "tip"
) -> tuple[dict[str, float], str]:
    """Parse plain user temperature entry into expected sensor map and unit.

    Accepts either a single number (e.g. '72.5' or '22.5 C') mapped to `default_role`
    or role=temp pairs (e.g. 'tip=72.5, ambient=74.0' or 'probe1=72.5, probe2=74.0').
    """
    cleaned = raw_input.strip()
    if not cleaned:
        return {}, "F"

    unit = "F"
    if re.search(r"\b[Cc]\b|°C$", cleaned):
        unit = "C"
    cleaned_no_unit = re.sub(r"°?[FfCc]\b", "", cleaned).strip()

    if "=" not in cleaned_no_unit:
        try:
            value = float(cleaned_no_unit)
            role_key = default_role.strip().lower() or "tip"
            return {role_key: round(value, 1)}, unit
        except ValueError:
            return {}, unit

    sensors: dict[str, float] = {}
    for part in cleaned_no_unit.split(","):
        item = part.strip()
        if not item or "=" not in item:
            continue
        role, val_str = item.split("=", 1)
        role_key = role.strip().lower()
        try:
            sensors[role_key] = round(float(val_str.strip()), 1)
        except ValueError:
            continue
    return sensors, unit


def is_battery_or_status_only_frame(frame: dict[str, Any]) -> bool:
    """Return True if a captured frame carries only battery/status telemetry (no sensor temps)."""
    source_id = str(frame.get("sourceId", "")).strip().lower()
    if source_id in BATTERY_ONLY_CHAR_UUIDS:
        return True
    protocol = str(frame.get("protocol", "")).strip().lower()
    company_id = str(frame.get("companyId", "")).strip().lower()
    raw_hex = str(frame.get("rawHex", "")).strip().lower()
    if (
        frame.get("transport") == "ble_mfg"
        and (protocol == "chefiq" or company_id == "05cd")
        and raw_hex.startswith("03")
    ):
        return True
    return False


def _frame_embeds_battery(frame: dict[str, Any]) -> bool:
    if frame.get("statusHex") or frame.get("battery") is not None:
        return True
    protocol = str(frame.get("protocol", "")).strip().lower()
    company_id = str(frame.get("companyId", "")).strip().lower()
    return protocol in PROTOCOLS_EMBEDDING_BATTERY or company_id in COMPANY_IDS_EMBEDDING_BATTERY


def _matching_companion_status_hex(
    telemetry_frame: dict[str, Any], status_frames: list[dict[str, Any]]
) -> tuple[str | None, int | None]:
    """Find a companion statusHex (MEATER battery char or Chef iQ 0x03 record) to merge."""
    protocol = str(telemetry_frame.get("protocol", "")).strip().lower()
    company_id = str(telemetry_frame.get("companyId", "")).strip().lower()

    for idx, sf in enumerate(status_frames):
        sf_source = str(sf.get("sourceId", "")).strip().lower()
        sf_raw = str(sf.get("rawHex", "")).strip().lower()
        if not sf_raw:
            continue
        if sf_source == MEATER_BATTERY_CHAR_UUID and (
            protocol in ("meater", "meater2")
            or str(telemetry_frame.get("sourceId", "")).strip().lower()
            == "7edda774-045e-4bbf-909b-45d1991a2876"
        ):
            return sf_raw, idx
        if (
            sf.get("transport") == "ble_mfg"
            and sf_raw.startswith("03")
            and (protocol == "chefiq" or company_id == "05cd")
        ):
            return sf_raw, idx
    return None, None


def build_stage_samples(
    frames: list[dict[str, Any]],
    *,
    stage: str,
    description: str,
    sensors_map: dict[str, float],
    unit: str = "F",
    battery_pct: int | None = None,
    timestamp: str | None = None,
) -> list[dict[str, Any]]:
    """Build stage samples, merging companion status frames and assigning valid expectations per frame."""
    now_iso = timestamp or utc_now_iso()
    telemetry_frames: list[dict[str, Any]] = []
    status_frames: list[dict[str, Any]] = []

    for frame in frames:
        if is_battery_or_status_only_frame(frame):
            status_frames.append(copy.deepcopy(frame))
        else:
            telemetry_frames.append(copy.deepcopy(frame))

    samples: list[dict[str, Any]] = []
    merged_status_indices: set[int] = set()

    for frame in telemetry_frames:
        companion_hex, merged_idx = _matching_companion_status_hex(frame, status_frames)
        if companion_hex and merged_idx is not None and not frame.get("statusHex"):
            frame["statusHex"] = companion_hex
            merged_status_indices.add(merged_idx)

        expected: dict[str, Any] = {}
        if sensors_map:
            expected["sensors"] = dict(sensors_map)
            if unit == "C":
                expected["unit"] = "C"
        if battery_pct is not None and _frame_embeds_battery(frame):
            expected["batteryPct"] = battery_pct

        samples.append(
            {
                "timestamp": now_iso,
                "stage": stage,
                "description": description,
                "frame": frame,
                "expected": expected,
            }
        )

    for idx, sf in enumerate(status_frames):
        if idx in merged_status_indices:
            continue
        expected_status: dict[str, Any] = {}
        if battery_pct is not None:
            expected_status["batteryPct"] = battery_pct
        samples.append(
            {
                "timestamp": now_iso,
                "stage": stage,
                "description": f"{description} (battery/status)",
                "frame": sf,
                "expected": expected_status,
            }
        )

    return samples


def build_capture_bundle(
    *,
    brand: str,
    model: str,
    protocol_class: str,
    sensor_count: int,
    single_slot_gatt: bool,
    samples: list[dict[str, Any]],
    gatt_tree: dict[str, Any] | None = None,
    protocol: str | None = None,
    fw_rev: str | None = None,
    hw_rev: str | None = None,
    notes: str = "",
    salt: str = DEFAULT_SCRUB_SALT,
) -> dict[str, Any]:
    """Build and privacy-scrub a Golden Capture Bundle / probe-contribute JSON document."""
    metadata: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "brand": brand.strip() or "Unknown",
        "model": model.strip() or "Unknown",
        "kind": "probe",
        "protocolClass": protocol_class if protocol_class in ("A", "B", "C") else "A",
        "sensorCount": max(1, int(sensor_count)),
        "singleSlotGatt": bool(single_slot_gatt),
        "provenance": "hardware-captured",
        "verificationStatus": "captured",
        "capturedAt": utc_now_iso(),
    }
    if protocol:
        metadata["protocol"] = protocol
    if fw_rev:
        metadata["fwRev"] = fw_rev
    if hw_rev:
        metadata["hwRev"] = hw_rev
    if notes.strip():
        metadata["notes"] = notes.strip()

    notes_markdown = notes.strip() or (
        f"# {metadata['brand']} {metadata['model']} Capture Notes\n\n"
        "- Clean kitchen bench test completed with bbq_scout.py.\n"
        "- Device IDs, serial numbers, and personal details removed locally.\n"
    )

    bundle = {
        "schemaVersion": SCHEMA_VERSION,
        "brand": metadata["brand"],
        "model": metadata["model"],
        "kind": metadata["kind"],
        "protocolClass": metadata["protocolClass"],
        "sensorCount": metadata["sensorCount"],
        "singleSlotGatt": metadata["singleSlotGatt"],
        "captureMethod": "bbq-scout",
        "metadata": metadata,
        "gattTree": gatt_tree,
        "samples": samples,
        "notes": notes_markdown,
        "honeypot": "",
    }
    return scrub_bundle(bundle, salt=salt)


def post_capture_bundle(submit_url: str, bundle: dict[str, Any], timeout: int = 20) -> dict[str, Any]:
    """POST a scrubbed capture bundle JSON to probe-contribute over HTTPS."""
    parsed = urllib.parse.urlparse(submit_url)
    is_local = parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1")
    if parsed.scheme != "https" and not is_local:
        raise ValueError("Use an https:// URL for upload.")

    body = json.dumps(bundle).encode("utf-8")
    req = urllib.request.Request(
        submit_url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "open-bbq-protocols-bbq-scout/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            data = json.loads(raw) if raw.strip() else {}
            return {
                "ok": 200 <= resp.status < 300,
                "status": resp.status,
                "receiptCode": data.get("receiptCode"),
                "claimCode": data.get("claimCode"),
                "githubIssueUrl": data.get("githubIssueUrl"),
            }
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            data = json.loads(raw)
            msg = data.get("error") or data.get("message") or f"HTTP {err.code}"
        except Exception:
            msg = f"HTTP {err.code}"
        return {"ok": False, "status": err.code, "error": msg}
    except urllib.error.URLError as err:
        return {"ok": False, "status": 0, "error": str(err.reason)}


def _import_bleak() -> tuple[Any, Any]:
    try:
        from bleak import BleakClient, BleakScanner  # type: ignore[import-not-found]
    except ImportError:
        print("Error: This tool needs the Python package 'bleak'.")
        print("Run: pip install bleak")
        print("Or run: uvx --with bleak python3 bbq_scout.py")
        sys.exit(1)
    return BleakClient, BleakScanner


# Company IDs of phones, watches, computers and earbuds. A probe never uses these.
NOT_A_PROBE_COMPANY_IDS: frozenset[str] = frozenset(
    {
        "004c",  # Apple
        "0006",  # Microsoft
        "0075",  # Samsung
        "00e0",  # Google
        "0087",  # Garmin
    }
)

CLAIM_URL_PREFIX = "https://braai.ai/contribute?claim="

DISTANCE_VERY_CLOSE_MIN_RSSI = -55
DISTANCE_NEARBY_MIN_RSSI = -75
WAKEUP_RSSI_JUMP_DB = 15
WAKEUP_RSSI_MIN_DBM = -60
WAKEUP_BEFORE_SCAN_SECONDS = 5.0
WAKEUP_AFTER_SCAN_SECONDS = 6.0

ACTION_SCAN_AGAIN = "Scan again"
ACTION_WAKEUP_SCAN = "Help me find my probe (wake-up scan)"
ACTION_HIDE_PHONES = "Hide phones, watches, and computers"
ACTION_SHOW_LIKELY_ONLY = "Show likely probes only"
ACTION_QUIT = "Quit"

WAKEUP_STEP1_PROMPT = (
    "Put the probe back in its charger, or turn it off. Press Enter to scan the room."
)
WAKEUP_STEP2_PROMPT = (
    "Take the probe out of its charger now, or turn it on. Hold it next to this computer. Press Enter."
)
NO_LIKELY_PROBE_LINES: tuple[str, ...] = (
    "No likely BBQ probe appeared.",
    "Take the probe out of its charger, or turn it on.",
    "Hold the probe next to this computer.",
    "Then select Scan again.",
)
WAKEUP_NO_RESULT_LINES: tuple[str, ...] = (
    "No new or closer device appeared.",
    "Check that the probe has battery power.",
    "Turn off Bluetooth on your phone.",
    "Then try again, or select a device from the list.",
)


def _device_rssi(item: dict[str, Any]) -> int:
    rssi = item.get("rssi")
    return int(rssi) if rssi is not None else -127


def _has_real_device_name(item: dict[str, Any]) -> bool:
    name = str(item.get("name") or "").strip()
    return bool(name) and name != "(No Name)"


def is_probably_not_a_probe(item: dict[str, Any]) -> bool:
    """True for a device that sends only phone, watch or computer company IDs."""
    if item.get("hintMatch") or item.get("profile"):
        return False
    cids = {c.lower() for c in (item.get("manufacturerData") or {}).keys()}
    return bool(cids) and cids <= NOT_A_PROBE_COMPANY_IDS


def is_low_signal_or_empty_unnamed(item: dict[str, Any]) -> bool:
    """True for an unnamed, non-profile device that is far away or carries no payload data."""
    if item.get("wakeUpNew") or item.get("hintMatch") or item.get("profile"):
        return False
    if is_probably_not_a_probe(item):
        return False
    if _has_real_device_name(item):
        return False
    has_payload = bool(item.get("manufacturerData") or item.get("serviceData"))
    return _device_rssi(item) < DISTANCE_NEARBY_MIN_RSSI or not has_payload


def is_likely_probe(item: dict[str, Any]) -> bool:
    """True when a device belongs in the clean default probe list."""
    if item.get("wakeUpNew") or item.get("hintMatch") or item.get("profile"):
        return True
    return not is_probably_not_a_probe(item) and not is_low_signal_or_empty_unnamed(item)


def distance_label(rssi: int | None) -> str:
    """Plain ASD-STE100 distance label for a Bluetooth signal strength."""
    value = -127 if rssi is None else int(rssi)
    if value >= DISTANCE_VERY_CLOSE_MIN_RSSI:
        return "Very close"
    if value >= DISTANCE_NEARBY_MIN_RSSI:
        return "Nearby"
    return "Far"


def device_sort_key(item: dict[str, Any]) -> tuple[int, int, int]:
    """Order the device list: wake-up [NEW], hint match, known probe, likely, weak unnamed, phones."""
    wake_rank = 0 if item.get("wakeUpNew") else 1
    if item.get("hintMatch"):
        rank = 0
    elif item.get("profile"):
        rank = 1
    elif is_probably_not_a_probe(item):
        rank = 4
    elif is_low_signal_or_empty_unnamed(item):
        rank = 3
    else:
        rank = 2
    return (wake_rank, rank, -_device_rssi(item))


def device_list_tag(item: dict[str, Any]) -> str:
    """Short label that tells the person what a device in the list is."""
    prefix = " [NEW]" if item.get("wakeUpNew") else ""
    if item.get("hintMatch"):
        return f"{prefix} [MATCH]"
    profile = item.get("profile")
    if profile:
        return f"{prefix} [{profile['brand']}]"
    if is_probably_not_a_probe(item):
        return f"{prefix} (phone, watch, or computer)"
    if prefix:
        return prefix
    return " (possible probe)"


def format_device_option(
    item: dict[str, Any], *, debug: bool = False, unicode_ok: bool = True
) -> str:
    """Format one device row for the Bluetooth picker menu."""
    name = str(item.get("name") or "(No Name)")
    tag = device_list_tag(item)
    rssi = _device_rssi(item)
    dist = distance_label(rssi)
    sep = " — " if unicode_ok else " - "
    base = f"{name}{tag}{sep}{dist}"
    if not debug:
        return base
    cids = ",".join(sorted((item.get("manufacturerData") or {}).keys())) or "-"
    return f"{base} (RSSI {rssi} dBm, CompanyID {cids})"


def format_probe_hint_label(probe_hint: str | None) -> str:
    """Return a clean display brand name for a --probe hint."""
    hint = (probe_hint or "").strip()
    if not hint:
        return "matching"
    lower = hint.lower()
    compact = re.sub(r"[^a-z0-9]+", "", lower)
    for profile in KNOWN_BLE_PROFILES:
        brand_lower = str(profile["brand"]).lower()
        if (
            lower == profile["id"]
            or lower == brand_lower
            or compact == re.sub(r"[^a-z0-9]+", "", brand_lower)
            or any(lower == m.lower() for m in profile["models"])
        ):
            return str(profile["brand"])
    for brand in PROBE_BRANDS:
        brand_lower = brand.lower()
        if lower == brand_lower or compact == re.sub(r"[^a-z0-9]+", "", brand_lower):
            return brand
    return hint


def hint_missed_lines(probe_hint: str) -> tuple[str, ...]:
    """ASD-STE100 help shown when zero devices match the requested --probe hint."""
    brand = format_probe_hint_label(probe_hint)
    return (
        f"No {brand} probe appeared.",
        "Take the probe out of its charger.",
        "Turn off Bluetooth on your phone.",
        "Then select Scan again.",
    )


def find_newly_awakened_devices(
    before: list[dict[str, Any]], after: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Find devices that appeared, gained a name, or moved much closer between two scans.

    Returns shallow copies tagged with ``wakeUpNew=True`` sorted with best matches first.
    Excludes ``is_probably_not_a_probe`` devices unless nothing else awakened.
    """
    before_by_addr: dict[str, dict[str, Any]] = {}
    for item in before:
        addr = str(item.get("address") or "").strip().lower()
        if not addr:
            continue
        existing = before_by_addr.get(addr)
        if existing is None:
            before_by_addr[addr] = item
        else:
            best_rssi = max(_device_rssi(existing), _device_rssi(item))
            best_name = item.get("name") if _has_real_device_name(item) else existing.get("name")
            before_by_addr[addr] = {**existing, "name": best_name, "rssi": best_rssi}

    candidates: list[dict[str, Any]] = []
    for item in after:
        addr = str(item.get("address") or "").strip().lower()
        prev = before_by_addr.get(addr) if addr else None
        is_new_addr = prev is None
        gained_name = (
            prev is not None
            and not _has_real_device_name(prev)
            and _has_real_device_name(item)
        )
        curr_rssi = _device_rssi(item)
        rssi_jumped = (
            prev is not None
            and (curr_rssi - _device_rssi(prev)) >= WAKEUP_RSSI_JUMP_DB
            and curr_rssi >= WAKEUP_RSSI_MIN_DBM
        )
        if is_new_addr or gained_name or rssi_jumped:
            candidates.append(item)

    probe_candidates = [d for d in candidates if not is_probably_not_a_probe(d)]
    chosen = probe_candidates if probe_candidates else candidates
    awakened = [{**d, "wakeUpNew": True} for d in chosen]
    awakened.sort(key=device_sort_key)
    return awakened


def _merge_wakeup_results(
    after: list[dict[str, Any]], awakened: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    awakened_addrs = {
        str(d.get("address") or "").strip().lower()
        for d in awakened
        if str(d.get("address") or "").strip()
    }
    merged = list(awakened)
    for item in after:
        addr = str(item.get("address") or "").strip().lower()
        if addr and addr in awakened_addrs:
            continue
        merged.append({k: v for k, v in item.items() if k != "wakeUpNew"})
    merged.sort(key=device_sort_key)
    return merged


def build_picker_view(
    devices: list[dict[str, Any]],
    *,
    view_mode: str = "default",
    probe_hint: str | None = None,
    unicode_ok: bool = True,
) -> dict[str, Any]:
    """Compute the visible devices and menu actions for the Bluetooth picker."""
    ordered = sorted(devices, key=device_sort_key)
    wakeup_devices = [d for d in ordered if d.get("wakeUpNew")]
    match_devices = [d for d in ordered if d.get("hintMatch")]
    likely_devices = [d for d in ordered if is_likely_probe(d)]
    hint_missed = bool(probe_hint and not match_devices)

    if view_mode == "default":
        if wakeup_devices:
            mode = "wakeup"
        elif probe_hint and match_devices:
            mode = "matches"
        else:
            mode = "likely"
    else:
        mode = view_mode

    if mode == "wakeup":
        shown = wakeup_devices
        debug = False
    elif mode == "matches":
        shown = match_devices
        debug = False
    elif mode == "likely":
        shown = likely_devices
        debug = False
    else:
        mode = "all"
        shown = ordered
        debug = True

    shown_ids = {id(d) for d in shown}
    hidden = [d for d in ordered if id(d) not in shown_ids]
    hidden_count = len(hidden)

    options = [format_device_option(d, debug=debug, unicode_ok=unicode_ok) for d in shown]
    actions: list[str] = []
    expand_target: str | None = None

    options.append(ACTION_SCAN_AGAIN)
    actions.append("rescan")
    options.append(ACTION_WAKEUP_SCAN)
    actions.append("wakeup")

    if mode in ("wakeup", "matches") and hidden_count > 0:
        options.append(f"Show other nearby devices ({hidden_count} hidden)")
        actions.append("expand")
        extra_likely = any(id(d) not in shown_ids for d in likely_devices)
        expand_target = "likely" if extra_likely else "all"
    elif mode == "likely" and hidden_count > 0:
        has_phones = any(is_probably_not_a_probe(d) for d in hidden)
        if has_phones:
            options.append(f"Show phones, watches, and computers ({hidden_count} hidden)")
        else:
            options.append(f"Show other nearby devices ({hidden_count} hidden)")
        actions.append("expand")
        expand_target = "all"
    elif mode == "all":
        can_collapse = (
            len(likely_devices) < len(ordered)
            or (bool(probe_hint) and bool(match_devices) and len(match_devices) < len(ordered))
            or (bool(wakeup_devices) and len(wakeup_devices) < len(ordered))
        )
        if can_collapse:
            has_phones = any(is_probably_not_a_probe(d) for d in ordered)
            options.append(ACTION_HIDE_PHONES if has_phones else ACTION_SHOW_LIKELY_ONLY)
            actions.append("collapse")

    if not ordered:
        options.append(ACTION_QUIT)
        actions.append("quit")

    return {
        "mode": mode,
        "shown": shown,
        "hiddenCount": hidden_count,
        "options": options,
        "actions": actions,
        "expandTarget": expand_target,
        "debug": debug,
        "hintMissed": hint_missed,
    }


def choose_protocol_class(
    profile: dict[str, Any] | None,
    gatt_connected: bool,
    has_broadcast_payload: bool,
    mode: str = "auto",
) -> str:
    """Pick how to record a probe.

    A known profile decides. An unknown probe that already broadcasts data is
    recorded from its broadcasts ("A"), because a probe often stops its
    broadcasts while a computer holds a connection to it. `mode` overrides this.
    """
    if mode == "broadcast":
        return "A"
    if mode == "connect":
        return "B" if gatt_connected else "A"
    if profile and profile.get("protocolClass") in ("A", "B", "C"):
        return str(profile["protocolClass"])
    if has_broadcast_payload:
        return "A"
    return "B" if gatt_connected else "A"


def _parse_one_temperature(raw: str) -> tuple[float | None, str | None]:
    """Parse one typed temperature. Returns (value, unit or None)."""
    text = (raw or "").strip()
    unit = None
    match = re.fullmatch(r"(-?\d+(?:\.\d+)?)\s*°?\s*([FfCc])?", text)
    if not match:
        return None, None
    if match.group(2):
        unit = match.group(2).upper()
    return round(float(match.group(1)), 1), unit


def sensor_slots(internal_count: int, count_known: bool, ambient: str, default_role: str) -> list[tuple[str, str]]:
    """Return (role key, label) for each temperature the tool asks for, in order.

    Internal sensors come first. The ambient sensor is always its own question.
    """
    slots: list[tuple[str, str]] = []
    if internal_count <= 1:
        slots.append((default_role or "tip", "Internal sensor (in the food)"))
    else:
        for index in range(1, internal_count + 1):
            slots.append((f"internal{index}", f"Internal sensor {index} of {internal_count}"))
    if ambient in ("yes", "not sure"):
        slots.append(("ambient", "Ambient sensor (grill air)"))
    return slots


def ask_reference_temperatures(
    slots: list[tuple[str, str]],
    ask: Any = input,
    say: Any = print,
) -> tuple[dict[str, float], str]:
    """Ask for one temperature per sensor, then let the person check and edit.

    Enter skips a sensor. "b" goes back one sensor. After the last sensor the
    tool shows all values: Enter keeps them, a sensor number edits that one.
    """
    values: dict[str, float] = {}
    unit = "F"

    def ask_one(index: int) -> str:
        role, label = slots[index]
        raw = str(ask(f"  {label}: ")).strip()
        nonlocal unit
        if raw.lower() == "b":
            return "back"
        if not raw:
            values.pop(role, None)
            return "next"
        value, typed_unit = _parse_one_temperature(raw)
        if value is None:
            say("  Type a number, for example 72.5. Press Enter to skip.")
            return "again"
        values[role] = value
        if typed_unit:
            unit = typed_unit
        return "next"

    say("Type the temperature that your probe app shows for each sensor.")
    say("Press Enter to skip a sensor. Type b to go back.")
    index = 0
    while index < len(slots):
        outcome = ask_one(index)
        if outcome == "back":
            index = max(0, index - 1)
        elif outcome == "next":
            index += 1

    while True:
        summary = ", ".join(
            f"{number}. {label}: {values[role] if role in values else 'skipped'}"
            for number, (role, label) in enumerate(slots, start=1)
        )
        say(f"  You typed: {summary}")
        choice = str(ask("  Press Enter to keep these. Type a sensor number to change it: ")).strip()
        if not choice:
            break
        if choice.isdigit() and 1 <= int(choice) <= len(slots):
            while ask_one(int(choice) - 1) == "again":
                pass
        else:
            say("  Type a number from the list, or press Enter.")
    return dict(values), unit


def parse_battery_level(raw: str) -> int | None:
    """Turn what a probe app shows into a percent, or None when skipped.

    Accepts a percent ("80", "80%") or bars ("3/4", "3 of 4"), because some
    apps show only bars.
    """
    text = (raw or "").strip().lower().replace("%", "")
    if not text:
        return None
    bars = re.fullmatch(r"(\d+)\s*(?:/|of)\s*(\d+)(?:\s*bars?)?", text)
    if bars:
        filled, total = int(bars.group(1)), int(bars.group(2))
        if total < 1 or filled > total:
            return None
        return round(100 * filled / total)
    if text.isdigit() and 0 <= int(text) <= 100:
        return int(text)
    return None


def parse_sensor_count(raw: str) -> tuple[int, bool]:
    """Return (internal sensor count, whether the person knew it).

    An empty or unclear answer means "not sure". The count is then 1, and the
    capture notes say that it is a guess, so a reviewer checks it in the data.
    """
    text = (raw or "").strip()
    if text.isdigit() and 1 <= int(text) <= 15:
        return int(text), True
    return 1, False


def parse_ambient_answer(raw: str) -> str:
    """Return "yes", "no" or "not sure" for the ambient sensor question."""
    text = (raw or "").strip().lower()
    if text in ("y", "yes"):
        return "yes"
    if text in ("n", "no"):
        return "no"
    return "not sure"


def sensor_summary_note(sensor_count: int, count_known: bool, ambient: str) -> str:
    """One line for the capture notes that separates internal and ambient sensors."""
    internal = sensor_count - 1 if ambient == "yes" else sensor_count
    internal_text = str(internal) if count_known else "not sure"
    return f"Internal sensors: {internal_text}. Ambient sensor: {ambient}."


def build_claim_url(claim_code: str) -> str | None:
    """Link that adds an uploaded capture to the person's Braai account.

    A claim code is the receipt code plus a private key that the server gives
    only to the sender. The receipt code alone can be public, so it is not
    proof of who sent a capture.
    """
    if not re.fullmatch(r"SCOUT-[A-Z0-9]{6}(-[A-Z0-9]{16})?", claim_code or ""):
        return None
    return f"{CLAIM_URL_PREFIX}{claim_code}"


# ---------------------------------------------------------------------------
# Terminal polish: color and a live progress line. Plain text when the output
# is not a terminal, when NO_COLOR is set, or when the terminal cannot show it.
# ---------------------------------------------------------------------------

SPINNER_FRAMES = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
SPINNER_FRAMES_ASCII = ("|", "/", "-", "\\")
FLAME = "38;5;208"
GREEN = "32"
RED = "31"
DIM = "2"
BOLD = "1"


def terminal_is_fancy(stream: Any = None) -> bool:
    """True when the tool can draw color and a live line on this output."""
    import os

    stream = stream or sys.stdout
    if os.environ.get("NO_COLOR") or os.environ.get("TERM") == "dumb":
        return False
    try:
        if not stream.isatty():
            return False
    except Exception:
        return False
    if os.name == "nt":
        os.system("")  # Turns on ANSI escape codes in the Windows console.
    return True


def terminal_supports_unicode(stream: Any = None) -> bool:
    stream = stream or sys.stdout
    try:
        "".join(SPINNER_FRAMES + ("█", "░", "✓", "—")).encode(
            getattr(stream, "encoding", None) or "ascii"
        )
        return True
    except (UnicodeError, LookupError):
        return False


def style(text: str, code: str, fancy: bool | None = None) -> str:
    """Wrap text in an ANSI color code when the terminal can show it."""
    if fancy is None:
        fancy = terminal_is_fancy()
    return f"\x1b[{code}m{text}\x1b[0m" if fancy else text


def progress_line(
    label: str,
    elapsed: float,
    total: float | None,
    tick: int,
    unicode_ok: bool = True,
    width: int = 20,
) -> str:
    """One frame of the live line: spinner, label, and a bar or a timer."""
    frames = SPINNER_FRAMES if unicode_ok else SPINNER_FRAMES_ASCII
    spinner = frames[tick % len(frames)]
    if total and total > 0:
        done = min(1.0, max(0.0, elapsed / total))
        filled = int(round(done * width))
        full, empty = ("█", "░") if unicode_ok else ("#", ".")
        left = max(0, int(round(total - elapsed)))
        return f"{spinner} {label} {full * filled}{empty * (width - filled)} {left:2d}s left"
    return f"{spinner} {label} {int(elapsed):2d}s"


async def with_progress(awaitable: Any, label: str, total: float | None = None) -> Any:
    """Await a slow step and show that the tool is alive while it runs."""
    import time

    if not terminal_is_fancy():
        print(f"{label}...")
        return await awaitable

    unicode_ok = terminal_supports_unicode()
    started = time.monotonic()
    task = asyncio.ensure_future(awaitable)
    tick = 0
    try:
        while not task.done():
            line = progress_line(label, time.monotonic() - started, total, tick, unicode_ok)
            sys.stdout.write("\r\x1b[2K" + style(line, FLAME, True))
            sys.stdout.flush()
            tick += 1
            await asyncio.wait({task}, timeout=0.1)
    finally:
        sys.stdout.write("\r\x1b[2K")
        sys.stdout.flush()
    result = task.result()
    mark = "✓" if unicode_ok else "OK"
    took = time.monotonic() - started
    print(style(f"{mark} {label}", GREEN, True) + style(f" ({took:.0f}s)", DIM, True))
    return result


# ---------------------------------------------------------------------------
# Choices: the person selects an answer from a list and does not type it.
# With a real terminal the arrow keys move a marker. Without one (a pipe, an
# AI agent, NO_COLOR) the tool prints numbers and reads one line.
# ---------------------------------------------------------------------------

PROBE_BRANDS: dict[str, tuple[str, ...]] = {
    "Chef iQ": ("iQ Sense (1 probe)", "iQ Sense (2 probes)", "iQ Sense (3 probes)", "iQ Sense (4 probes with hub)"),
    "ChefsTemp": ("ProTemp S1", "ProTemp Plus", "ProTemp 2 Plus", "Quad XPro", "Breezo Fan"),
    "Combustion Inc.": ("Predictive Thermometer", "Giant Grill Gauge"),
    "FireBoard": ("FireBoard 2", "FireBoard 2 Drive", "FireBoard 2 Pro", "FireBoard Pulse", "FireBoard Spark"),
    "Govee": ("H5191", "H5192", "GoveeLife Wireless Meat Thermometer (4 probes)", "H5055", "H5181", "H5182", "H5183", "H5184", "H5185", "H5198"),
    "Inkbird": ("INT-11P-B", "INT-11S-B", "INT-11I-B", "INT-11C-B", "INT-12-BW", "INT-12E-BW", "INT-14-BW", "INT-14S-BW", "INT-21-B", "INT-31-BW", "INT-33-BW", "IBT-2X", "IBT-4XS", "IBT-6XS", "IBBQ-4BW", "IBBQ-4T", "ISC-027BW Fan Controller"),
    "Maverick": ("ET-735", "Stake"),
    "MEATER": ("MEATER (Original)", "MEATER+", "MEATER SE", "MEATER Block", "MEATER 2 Plus", "MEATER Pro", "MEATER Pro Duo", "MEATER Pro XL"),
    "The MeatStick": ("MeatStick (Original)", "MeatStick X", "MeatStick Mini", "MeatStick Mini X", "MeatStick 4X", "MeatStick Chef X", "MeatStick V", "Blow Fan"),
    "ThermoMaven": ("G1", "G2", "G4", "P1", "P2", "P2 Lite", "P4"),
    "ThermoPro": ("TempSpike TP960", "TempSpike Twin TP962", "TempSpike Plus TP970", "TempSpike Plus Twin TP972", "TempSpike Pro TP980", "TP938 Grill Gauge", "TP920", "TP25", "TP930"),
    "ThermoWorks": ("RFX Meat", "Signals", "Smoke", "Smoke X2", "Smoke X4", "BlueDOT"),
    "Typhur": ("Sync One", "Sync One Pro", "Sync Dual", "Sync Dual Pro", "Sync Quad", "Sync Gold Dual", "Sync Gold Quad"),
    "Tappecue": ("AirProbe3", "Touch", "Mini", "Cruise Control"),
    "Weber": ("iGrill Mini", "iGrill 2", "iGrill 3", "Weber Connect Smart Grilling Hub"),
}
OTHER_BRAND = "Other brand (type the name)"
OTHER_MODEL = "Other model (type the name)"
MENU_HEIGHT = 10


def menu_step(cursor: int, key: str, count: int, digits: str = "") -> tuple[int, str, bool]:
    """Apply one key to a menu. Returns (cursor, typed digits, done)."""
    if key == "enter":
        return cursor, "", True
    if key == "up":
        return (cursor - 1) % count, "", False
    if key == "down":
        return (cursor + 1) % count, "", False
    if key.isdigit():
        for candidate in (digits + key, key):
            if candidate.isdigit() and 1 <= int(candidate) <= count:
                return int(candidate) - 1, candidate, False
    return cursor, digits, False


def menu_window(cursor: int, count: int, height: int = MENU_HEIGHT) -> tuple[int, int]:
    """First and last+1 option to draw, so the marker stays on screen."""
    if count <= height:
        return 0, count
    top = min(max(0, cursor - height // 2), count - height)
    return top, top + height


def menu_lines(options: list[str], cursor: int, unicode_ok: bool = True, fancy: bool = True) -> list[str]:
    top, bottom = menu_window(cursor, len(options))
    marker = "›" if unicode_ok else ">"
    lines = []
    for index in range(top, bottom):
        text = f"{index + 1:2d}. {options[index]}"
        if index == cursor:
            lines.append(style(f" {marker} {text}", f"{BOLD};{FLAME}", fancy))
        else:
            lines.append(f"   {text}")
    more = len(options) - bottom
    hint = "Arrow keys or a number, then Enter."
    if len(options) > MENU_HEIGHT:
        hint += f" {more} more below." if more > 0 else " End of list."
    lines.append(style(f"   {hint}", DIM, fancy))
    return lines


def _decode_key(char: str) -> str:
    if char == "\x03":
        raise KeyboardInterrupt
    if char in ("\r", "\n"):
        return "enter"
    if char in ("k", "K"):
        return "up"
    if char in ("j", "J"):
        return "down"
    return char if char.isdigit() else ""


@contextlib.contextmanager
def key_reader() -> Any:
    """Yield a function that reads one key: 'up', 'down', 'enter', a digit, or ''.

    The terminal stays in single-key mode for the whole menu and nothing is
    flushed, so keys that arrive together (a pasted "12" and Enter) all count.
    """
    import os

    if os.name == "nt":
        import msvcrt  # type: ignore[import-not-found]

        def read_windows() -> str:
            char = msvcrt.getwch()
            if char in ("\x00", "\xe0"):
                return {"H": "up", "P": "down"}.get(msvcrt.getwch(), "")
            return _decode_key(char)

        yield read_windows
        return

    import select
    import termios

    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    mode = termios.tcgetattr(fd)
    mode[3] &= ~(termios.ICANON | termios.ECHO)
    mode[6][termios.VMIN] = 1
    mode[6][termios.VTIME] = 0

    def read_posix() -> str:
        char = os.read(fd, 1).decode("utf-8", "ignore")
        if char == "\x1b":
            tail = ""
            while len(tail) < 2 and select.select([fd], [], [], 0.05)[0]:
                tail += os.read(fd, 1).decode("utf-8", "ignore")
            return {"[A": "up", "[B": "down", "OA": "up", "OB": "down"}.get(tail, "")
        return _decode_key(char)

    termios.tcsetattr(fd, termios.TCSANOW, mode)
    try:
        yield read_posix
    finally:
        termios.tcsetattr(fd, termios.TCSANOW, saved)


def keys_available() -> bool:
    """True when the tool can read single key presses from a real terminal."""
    try:
        return bool(sys.stdin.isatty()) and terminal_is_fancy()
    except Exception:
        return False


def select_option(
    title: str,
    options: list[str],
    default: int = 0,
    ask: Any = input,
    say: Any = print,
    read_key: Any = None,
) -> int:
    """Let the person select one option. Returns its index.

    `read_key` forces the arrow-key menu (tests pass a fake). Without it the
    tool uses arrow keys on a real terminal and a numbered prompt elsewhere.
    """
    default = min(max(default, 0), len(options) - 1)
    if read_key is not None or keys_available():
        try:
            if read_key is not None:
                return _select_with_keys(title, options, default, read_key)
            with key_reader() as reader:
                return _select_with_keys(title, options, default, reader)
        except KeyboardInterrupt:
            raise
        except Exception:
            pass  # A terminal that cannot do this still gets the numbered prompt.

    say(title)
    for number, option in enumerate(options, start=1):
        say(f"  {number:2d}. {option}")
    while True:
        raw = str(ask(f"Type a number, or press Enter for {default + 1}: ")).strip()
        if not raw:
            return default
        if raw.isdigit() and 1 <= int(raw) <= len(options):
            return int(raw) - 1
        say("Type a number from the list.")


def _select_with_keys(title: str, options: list[str], default: int, read_key: Any) -> int:
    unicode_ok = terminal_supports_unicode()
    out = sys.stdout
    out.write(style(title, BOLD, True) + "\n")
    cursor, digits, drawn = default, "", 0
    while True:
        lines = menu_lines(options, cursor, unicode_ok)
        if drawn:
            out.write(f"\x1b[{drawn}A")
        for line in lines:
            out.write("\r\x1b[2K" + line + "\n")
        out.flush()
        drawn = len(lines)
        cursor, digits, done = menu_step(cursor, read_key(), len(options), digits)
        if done:
            break
    # Replace the list with one line that shows the answer.
    out.write(f"\x1b[{drawn}A\x1b[J")
    mark = "✓" if unicode_ok else "OK"
    out.write(style(f" {mark} {options[cursor]}", GREEN, True) + "\n")
    out.flush()
    return cursor


def choose_brand_and_model(
    default_brand: str,
    default_model: str,
    select: Any = select_option,
    ask: Any = input,
) -> tuple[str, str]:
    """Select the brand, then the model. Typing is only for a name not in the lists."""
    brands = sorted(PROBE_BRANDS, key=str.lower)
    known = {name.lower(): name for name in brands}
    guess = known.get((default_brand or "").strip().lower())
    brand_options = list(brands)
    if default_brand and not guess:
        brand_options.insert(0, f"{default_brand} (found on the probe)")
    brand_options.append(OTHER_BRAND)
    start = brand_options.index(guess) if guess else 0
    picked = brand_options[select("What brand is the probe?", brand_options, start)]
    if picked == OTHER_BRAND:
        brand = str(ask("Type the brand name from the box: ")).strip() or default_brand or "Unknown"
    elif picked.endswith(" (found on the probe)"):
        brand = default_brand
    else:
        brand = picked

    model_options = list(PROBE_BRANDS.get(brand, ()))
    found = f"{default_model} (found on the probe)"
    if default_model and default_model not in model_options and default_model != "(No Name)":
        model_options.insert(0, found)
    model_options.append(OTHER_MODEL)
    start = model_options.index(default_model) if default_model in model_options else 0
    picked = model_options[select("What model is it?", model_options, start)]
    if picked == OTHER_MODEL:
        model = str(ask("Type the model name from the box: ")).strip() or default_model or "Unknown"
    elif picked == found:
        model = default_model
    else:
        model = picked
    return brand, model


SENSOR_COUNT_OPTIONS = ["I am not sure", "1", "2", "3", "4", "5", "6", "7", "8"]
AMBIENT_OPTIONS = ["I am not sure", "Yes", "No"]
BATTERY_OPTIONS = [
    "Skip",
    "4 of 4 bars (full)",
    "3 of 4 bars",
    "2 of 4 bars",
    "1 of 4 bars",
    "The app shows a percent (type it)",
]


def battery_from_choice(index: int, ask: Any = input) -> int | None:
    if index == 0:
        return None
    if index == len(BATTERY_OPTIONS) - 1:
        return parse_battery_level(str(ask("Type the percent, for example 80: ")))
    return parse_battery_level(BATTERY_OPTIONS[index].split(" bars")[0].replace(" of ", "/"))


def upload_result_lines(result: dict[str, Any], out_path: str, fancy: bool | None = None) -> list[str]:
    """What the person reads after an upload: one clear box, then the next step."""
    if not result.get("ok"):
        return [
            result_box(["NOT SENT. The upload did not work."], RED, fancy),
            f"Reason: {result.get('error', 'unknown error')}",
            "Upload this file at https://braai.ai/contribute:",
            f"  {out_path}",
        ]
    receipt = str(result.get("receiptCode") or "SAVED")
    claim_code = str(result.get("claimCode") or receipt)
    lines = [
        result_box(
            [
                "SENT. The project has your capture.",
                f"Receipt code: {receipt}",
                "You are done. Do not upload the file.",
            ],
            GREEN,
            fancy,
        )
    ]
    claim_url = build_claim_url(claim_code)
    if claim_url:
        lines += [
            "Optional: add this capture to your Braai account. Do one of these:",
            f"  - Open this link: {claim_url}",
            f"  - Or go to braai.ai/contribute and type this claim code: {claim_code}",
            "Keep the claim code private. It proves that the capture is yours.",
        ]
    if result.get("githubIssueUrl"):
        lines.append(f"Issue link: {result['githubIssueUrl']}")
    return lines


def result_box(lines: list[str], code: str, fancy: bool | None = None) -> str:
    """A box around the final result, so the person sees at once if it worked."""
    if fancy is None:
        fancy = terminal_is_fancy()
    width = max(len(line) for line in lines)
    if fancy and terminal_supports_unicode():
        top, side, bottom = f"╭{'─' * (width + 2)}╮", "│", f"╰{'─' * (width + 2)}╯"
    else:
        top, side, bottom = f"+{'-' * (width + 2)}+", "|", f"+{'-' * (width + 2)}+"
    body = [f"{side} {line.ljust(width)} {side}" for line in lines]
    return "\n".join(style(row, f"{BOLD};{code}", fancy) for row in [top, *body, bottom])


# ---------------------------------------------------------------------------
# Settle check: before a recording, watch the raw data until it stops moving.
# The tool cannot read the temperature of an unknown probe, but it can see
# that the bytes still change. Bytes that also change on a still probe
# (counters, noise) are learned in the room temperature step and ignored.
# ---------------------------------------------------------------------------

SETTLE_WINDOW_SECONDS = 4.0
SETTLE_WINDOWS = 3
SETTLE_TOLERANCE = 2
SETTLE_MAX_SECONDS = 120.0


def frame_key(frame: dict[str, Any]) -> str:
    raw = str(frame.get("rawHex") or "")
    source = frame.get("companyId") or frame.get("sourceId") or frame.get("serviceUuid") or ""
    # No transport in the key: one characteristic can arrive as a notify in one
    # window and as a read in the next, and it is still the same data source.
    return f"{source}|{len(raw)}"


def _frame_bytes(frame: dict[str, Any]) -> bytes:
    try:
        return bytes.fromhex(str(frame.get("rawHex") or ""))
    except ValueError:
        return b""


def noisy_byte_positions(
    frames: list[dict[str, Any]], tolerance: int = SETTLE_TOLERANCE
) -> dict[str, set[int]]:
    """Byte positions that jump around while the probe temperature is still.

    A byte that only flickers by `tolerance` or less is not noise: it can be
    the last digit of the temperature, and the settle check needs it.
    """
    low: dict[str, list[int]] = {}
    high: dict[str, list[int]] = {}
    for frame in frames:
        key, data = frame_key(frame), _frame_bytes(frame)
        if key not in low:
            low[key], high[key] = list(data), list(data)
            continue
        for i, value in enumerate(data[: len(low[key])]):
            low[key][i] = min(low[key][i], value)
            high[key][i] = max(high[key][i], value)
    return {
        key: {i for i, (a, b) in enumerate(zip(low[key], high[key])) if b - a > tolerance}
        for key in low
    }


def window_signature(frames: list[dict[str, Any]]) -> dict[str, bytes]:
    """The last payload of each data source in one watch window."""
    return {
        frame_key(frame): _frame_bytes(frame)
        for frame in frames
        if frame.get("rawHex") and not is_battery_or_status_only_frame(frame)
    }


def is_settled(
    history: list[dict[str, bytes]],
    noisy: dict[str, set[int]] | None = None,
    windows: int = SETTLE_WINDOWS,
    tolerance: int = SETTLE_TOLERANCE,
) -> bool:
    """True when the last windows show the same data, apart from noise.

    A byte that moves by `tolerance` or less across the windows counts as
    still: that is the last digit of a sensor that flickers.
    """
    if len(history) < windows:
        return False
    recent = history[-windows:]
    keys = set().union(*recent)
    if not keys:
        return False
    # A source that is missing from a window is unknown there, not still.
    if any(key not in signature for signature in recent for key in keys):
        return False
    for key in keys:
        skip = (noisy or {}).get(key, set())
        payloads = [signature[key] for signature in recent]
        for position in range(min(len(p) for p in payloads)):
            if position in skip:
                continue
            values = [p[position] for p in payloads]
            if max(values) - min(values) > tolerance:
                return False
    return True


async def wait_until_settled(
    capture_window: Any,
    noisy: dict[str, set[int]] | None = None,
    max_seconds: float = SETTLE_MAX_SECONDS,
    window_seconds: float = SETTLE_WINDOW_SECONDS,
) -> tuple[bool, float]:
    """Watch the data until it stops moving. Returns (settled, seconds waited)."""
    history: list[dict[str, bytes]] = []
    waited = 0.0
    while waited < max_seconds:
        frames = await capture_window()
        waited += window_seconds
        signature = window_signature(frames)
        if signature:
            history.append(signature)
        if is_settled(history, noisy):
            return True, waited
    return False, waited


async def scan_ble_devices(
    scan_seconds: float,
    probe_hint: str | None = None,
    label: str = "Scan nearby Bluetooth devices",
) -> list[dict[str, Any]]:
    _, BleakScanner = _import_bleak()
    print("")
    discovered = await with_progress(
        BleakScanner.discover(timeout=scan_seconds, return_adv=True),
        label,
        total=scan_seconds,
    )

    results: list[dict[str, Any]] = []
    for _key, (device, adv) in discovered.items():
        mfg_map: dict[str, str] = {}
        for cid_int, raw_bytes in (adv.manufacturer_data or {}).items():
            cid_hex = f"{cid_int:04x}"
            mfg_map[cid_hex] = bytes(raw_bytes).hex()

        svc_data_map: dict[str, str] = {}
        for svc_uuid, raw_bytes in (adv.service_data or {}).items():
            svc_data_map[svc_uuid.lower()] = bytes(raw_bytes).hex()

        svc_uuids = [u.lower() for u in (adv.service_uuids or [])]
        local_name = adv.local_name or device.name or ""
        profile = match_known_profile(
            local_name=local_name,
            company_ids=list(mfg_map.keys()),
            service_uuids=svc_uuids,
            probe_hint=probe_hint,
        )
        hint_match = bool(
            probe_hint
            and (
                probe_hint.lower() in local_name.lower()
                or (profile and probe_hint.lower() in profile["brand"].lower())
                or (profile and probe_hint.lower() == profile["id"])
            )
        )
        results.append(
            {
                "device": device,
                "address": str(device.address),
                "name": local_name or "(No Name)",
                "rssi": adv.rssi if adv.rssi is not None else -127,
                "manufacturerData": mfg_map,
                "serviceData": svc_data_map,
                "serviceUuids": svc_uuids,
                "profile": profile,
                "hintMatch": hint_match,
            }
        )

    results.sort(key=device_sort_key)
    return results


async def inspect_gatt_tree(
    device: Any, salt: str
) -> tuple[dict[str, Any] | None, dict[str, Any], Any | None]:
    """Connect to GATT, dump gatt-tree.json, read DIS (0x180A) and Battery (0x180F)."""
    BleakClient, _ = _import_bleak()
    dis_info: dict[str, Any] = {}
    client = BleakClient(device, timeout=12.0)
    try:
        await client.connect()
    except Exception:
        return None, dis_info, None

    services_out: list[dict[str, Any]] = []
    for service in client.services:
        svc_uuid = service.uuid.lower()
        chars_out: list[dict[str, Any]] = []
        for char in service.characteristics:
            ch_uuid = char.uuid.lower()
            props = sorted(str(p).lower() for p in char.properties)
            ch_entry: dict[str, Any] = {
                "uuid": ch_uuid,
                "properties": props,
            }
            if char.description:
                ch_entry["description"] = str(char.description)

            if "read" in props:
                try:
                    raw = bytes(await client.read_gatt_char(char.uuid))
                    if _is_dis_serial_uuid(ch_uuid):
                        anon = hash_serial(raw.hex(), salt)
                        ch_entry["sampleValueHex"] = anon.encode("utf-8").hex()
                    else:
                        ch_entry["sampleValueHex"] = raw.hex()
                        if ch_uuid == BLE_DIS_MODEL_CHAR_UUID:
                            dis_info["model"] = raw.decode("utf-8", errors="ignore").strip("\x00 ")
                        elif ch_uuid == BLE_DIS_FIRMWARE_CHAR_UUID:
                            dis_info["fwRev"] = raw.decode("utf-8", errors="ignore").strip("\x00 ")
                        elif ch_uuid == BLE_DIS_HARDWARE_CHAR_UUID:
                            dis_info["hwRev"] = raw.decode("utf-8", errors="ignore").strip("\x00 ")
                        elif ch_uuid == BLE_DIS_MANUFACTURER_CHAR_UUID:
                            dis_info["brand"] = raw.decode("utf-8", errors="ignore").strip("\x00 ")
                        elif ch_uuid == BLE_BATTERY_LEVEL_CHAR_UUID and len(raw) >= 1:
                            dis_info["batteryPct"] = int(raw[0])
                except Exception:
                    pass
            chars_out.append(ch_entry)

        svc_entry: dict[str, Any] = {
            "uuid": svc_uuid,
            "characteristics": chars_out,
        }
        if service.description:
            svc_entry["description"] = str(service.description)
        services_out.append(svc_entry)

    gatt_tree = {"schemaVersion": SCHEMA_VERSION, "services": services_out}
    return gatt_tree, dis_info, client


async def capture_stage_frames(
    *,
    selected: dict[str, Any],
    client: Any | None,
    gatt_tree: dict[str, Any] | None,
    protocol_id: str | None,
    protocol_class: str = "B",
    duration_seconds: float = 8.0,
) -> list[dict[str, Any]]:
    """Capture notify/read GATT frames for Class B/C probes, or passive BLE ads for Class A probes."""
    captured: list[dict[str, Any]] = []
    address = selected["address"]
    local_name = None if selected["name"] == "(No Name)" else selected["name"]

    use_gatt = (
        protocol_class != "A"
        and client is not None
        and client.is_connected
        and gatt_tree is not None
    )

    if use_gatt:
        subscribed: list[str] = []
        readable_chars: list[tuple[str, str]] = []
        notified_chars: set[str] = set()

        for svc in gatt_tree.get("services", []):
            svc_uuid = svc["uuid"]
            if svc_uuid == BLE_DIS_SERVICE_UUID:
                continue
            for ch in svc.get("characteristics", []):
                ch_uuid = ch["uuid"]
                props = ch.get("properties", [])
                if "notify" in props or "indicate" in props:
                    def _make_handler(s_uuid: str, c_uuid: str) -> Any:
                        def _cb(_sender: Any, data: bytearray) -> None:
                            notified_chars.add(c_uuid)
                            frame: dict[str, Any] = {
                                "address": address,
                                "transport": "gatt_notify",
                                "serviceUuid": s_uuid,
                                "sourceId": c_uuid,
                                "rawHex": bytes(data).hex(),
                            }
                            if protocol_id:
                                frame["protocol"] = protocol_id
                            if local_name:
                                frame["localName"] = local_name
                            captured.append(frame)

                        return _cb

                    try:
                        await client.start_notify(ch_uuid, _make_handler(svc_uuid, ch_uuid))
                        subscribed.append(ch_uuid)
                    except Exception:
                        pass
                if "read" in props and not _is_dis_serial_uuid(ch_uuid):
                    readable_chars.append((svc_uuid, ch_uuid))

        await asyncio.sleep(duration_seconds)

        for ch_uuid in subscribed:
            try:
                await client.stop_notify(ch_uuid)
            except Exception:
                pass

        for svc_uuid, ch_uuid in readable_chars:
            if ch_uuid in notified_chars:
                continue
            try:
                raw = bytes(await client.read_gatt_char(ch_uuid))
                if raw:
                    frame = {
                        "address": address,
                        "transport": "gatt_read",
                        "serviceUuid": svc_uuid,
                        "sourceId": ch_uuid,
                        "rawHex": raw.hex(),
                    }
                    if protocol_id:
                        frame["protocol"] = protocol_id
                    if local_name:
                        frame["localName"] = local_name
                    captured.append(frame)
            except Exception:
                pass

        if any(not is_battery_or_status_only_frame(f) for f in captured):
            return captured

    # Passive BLE advertisement capture for Class A probes (and GATT devices that yielded no telemetry)
    _, BleakScanner = _import_bleak()
    target_addr = address.lower()

    def _on_adv(device: Any, adv: Any) -> None:
        if str(device.address).lower() != target_addr:
            return
        for cid_int, raw_bytes in (adv.manufacturer_data or {}).items():
            frame: dict[str, Any] = {
                "address": str(device.address),
                "transport": "ble_mfg",
                "companyId": f"{cid_int:04x}",
                "rawHex": bytes(raw_bytes).hex(),
            }
            if adv.rssi is not None:
                frame["rssi"] = int(adv.rssi)
            if protocol_id:
                frame["protocol"] = protocol_id
            if adv.local_name or local_name:
                frame["localName"] = adv.local_name or local_name
            captured.append(frame)
        for svc_uuid, raw_bytes in (adv.service_data or {}).items():
            frame = {
                "address": str(device.address),
                "transport": "ble_service_data",
                "serviceUuid": svc_uuid.lower(),
                "rawHex": bytes(raw_bytes).hex(),
            }
            if adv.rssi is not None:
                frame["rssi"] = int(adv.rssi)
            if protocol_id:
                frame["protocol"] = protocol_id
            if adv.local_name or local_name:
                frame["localName"] = adv.local_name or local_name
            captured.append(frame)

    scanner = BleakScanner(detection_callback=_on_adv)
    await scanner.start()
    try:
        await asyncio.sleep(duration_seconds)
    finally:
        await scanner.stop()
    return captured


def _deduplicate_frames(frames: list[dict[str, Any]], limit: int = 3) -> list[dict[str, Any]]:
    seen: set[tuple[str, str, str]] = set()
    kept: list[dict[str, Any]] = []
    for frame in frames:
        key = (
            str(frame.get("transport", "")),
            str(frame.get("sourceId", frame.get("companyId", ""))),
            str(frame.get("rawHex", "")),
        )
        if key in seen:
            continue
        seen.add(key)
        kept.append(frame)
        if len(kept) >= limit:
            break
    return kept


async def pick_ble_device(
    initial_devices: list[dict[str, Any]],
    *,
    scan_seconds: float = 10.0,
    probe_hint: str | None = None,
    scanner: Any = scan_ble_devices,
    select: Any = select_option,
    ask: Any = input,
    say: Any = print,
    unicode_ok: bool | None = None,
) -> dict[str, Any] | None:
    """Let the person pick a Bluetooth probe, rescan, expand hidden devices, or run a wake-up diff scan."""
    devices = list(initial_devices)
    view_mode = "default"
    use_unicode = terminal_supports_unicode() if unicode_ok is None else unicode_ok
    announced_wakeup = False
    just_printed_wakeup_miss = False

    while True:
        view = build_picker_view(
            devices,
            view_mode=view_mode,
            probe_hint=probe_hint,
            unicode_ok=use_unicode,
        )
        shown = view["shown"]
        say("")
        if not devices:
            say("No Bluetooth devices appeared. Check Bluetooth power and try again.")
        elif view["mode"] == "wakeup" and not announced_wakeup:
            count = len(shown)
            if count == 1:
                say("The wake-up scan found 1 new or closer device. It appears at the top.")
            else:
                say(f"The wake-up scan found {count} new or closer devices. They appear at the top.")
            announced_wakeup = True
        elif view["mode"] == "all":
            say("All nearby Bluetooth devices appear below.")
            say("A probe next to this computer shows an RSSI number near -30.")
        elif just_printed_wakeup_miss:
            pass
        elif view["hintMissed"] and view_mode == "default":
            for line in hint_missed_lines(probe_hint or ""):
                say(line)
        elif not shown:
            for line in NO_LIKELY_PROBE_LINES:
                say(line)
        else:
            say("Your probe is near the top of this list.")
        just_printed_wakeup_miss = False

        choice = select("Which one is your probe?", view["options"])
        if choice < len(shown):
            return shown[choice]

        action = view["actions"][choice - len(shown)]
        if action == "rescan":
            devices = await scanner(scan_seconds, probe_hint)
            view_mode = "default"
            announced_wakeup = False
        elif action == "expand":
            view_mode = view["expandTarget"] or "all"
        elif action == "collapse":
            view_mode = "default"
        elif action == "wakeup":
            say("")
            ask(f"{WAKEUP_STEP1_PROMPT} ")
            before = await scanner(
                WAKEUP_BEFORE_SCAN_SECONDS,
                probe_hint,
                "Scan the room (step 1 of 2)",
            )
            say("")
            ask(f"{WAKEUP_STEP2_PROMPT} ")
            after = await scanner(
                WAKEUP_AFTER_SCAN_SECONDS,
                probe_hint,
                "Scan for your probe (step 2 of 2)",
            )
            awakened = find_newly_awakened_devices(before, after)
            if awakened:
                devices = _merge_wakeup_results(after, awakened)
                view_mode = "default"
                announced_wakeup = False
            else:
                say("")
                for line in WAKEUP_NO_RESULT_LINES:
                    say(line)
                devices = list(after)
                view_mode = "default"
                announced_wakeup = False
                just_printed_wakeup_miss = True
        elif action == "quit":
            return None


async def run_interactive(args: argparse.Namespace) -> int:
    print("\n" + style("=== Open BBQ Protocols — Probe Capture Helper ===", f"{BOLD};{FLAME}"))
    for warning in SAFETY_WARNINGS:
        print(warning)
    print("")
    for line in PRIVACY_NOTICE:
        print(line)
    print("\nTurn on your probe and keep it near this computer.")
    print("Wake the probe the way its manual says. Example: press the power button one time.")
    print("Do not pair the probe in the Bluetooth settings of this computer.")
    print("Close the probe phone app before you start.")
    input("Press Enter to start the Bluetooth scan: ")

    devices = await scan_ble_devices(args.scan_seconds, args.probe)
    if not devices:
        print("No Bluetooth devices appeared. Check Bluetooth power and try again.")
        return 1

    selected = await pick_ble_device(
        devices,
        scan_seconds=args.scan_seconds,
        probe_hint=args.probe,
    )
    if selected is None:
        return 1

    profile = selected["profile"]
    print("\nThe tool now reads the probe. You do nothing. Wait about 20 seconds.")
    gatt_tree, dis_info, client = await with_progress(
        inspect_gatt_tree(selected["device"], args.salt),
        "Read the probe",
    )

    if gatt_tree is not None:
        print(f"The probe connected. Found {len(gatt_tree['services'])} Bluetooth service(s).")
    else:
        print("Direct connection did not open. Use passive broadcast mode.")

    default_brand = dis_info.get("brand") or (profile["brand"] if profile else (args.probe or ""))
    default_model = dis_info.get("model") or (profile["models"][0] if profile else selected["name"])
    print("")
    brand, model = choose_brand_and_model(default_brand, default_model)
    print("\nInternal sensors measure the food. An ambient sensor measures the grill air.")
    sensor_count, sensor_count_known = parse_sensor_count(
        SENSOR_COUNT_OPTIONS[
            select_option("How many internal sensors does one probe have?", SENSOR_COUNT_OPTIONS)
        ]
    )
    ambient_answer = parse_ambient_answer(
        AMBIENT_OPTIONS[
            select_option("Does the probe also measure the grill air temperature?", AMBIENT_OPTIONS)
        ]
    )
    if ambient_answer == "yes":
        sensor_count += 1

    has_broadcast_payload = bool(selected["manufacturerData"] or selected["serviceData"])
    protocol_class = choose_protocol_class(
        profile,
        gatt_connected=gatt_tree is not None,
        has_broadcast_payload=has_broadcast_payload,
        mode=args.mode,
    )
    if protocol_class == "A":
        print("Record the data that the probe broadcasts.")
    else:
        print("Record the data over the Bluetooth connection.")

    # Ask for the battery level one time only, not in each step.
    print("\nThe tool asks for the battery level one time.")
    stated_battery_pct = battery_from_choice(
        select_option("What battery level does the probe app show?", BATTERY_OPTIONS)
    )

    if protocol_class == "A" and client is not None and client.is_connected:
        # Disconnect GATT so Class A probes resume broadcasting passive BLE advertisements
        try:
            await client.disconnect()
        except Exception:
            pass
        client = None

    protocol_id = profile["id"] if profile else None
    default_role = default_sensor_role_for_profile(profile)
    prompt_example = (
        str(profile["promptExample"])
        if profile and profile.get("promptExample")
        else f"72.5 or {default_role}=72.5,ambient=74.0"
    )
    samples: list[dict[str, Any]] = []
    noisy_positions: dict[str, set[int]] = {}

    def record(seconds: float) -> Any:
        return capture_stage_frames(
            selected=selected,
            client=client,
            gatt_tree=gatt_tree,
            protocol_id=protocol_id,
            protocol_class=protocol_class,
            duration_seconds=seconds,
        )

    try:
        for stage_info in BENCH_STAGES:
            print("\n" + style(f"--- Step {stage_info['number']}: {stage_info['title']} ---", f"{BOLD};{FLAME}"))
            for line in stage_info["instructions"]:
                print(f"  {line}")

            stage_options = ["Record now", "Skip this step"]
            if select_option("Are you ready?", stage_options) == 1:
                print("Skipped this step.")
                continue

            if stage_info["stage"] != "baseline" and not args.no_settle_wait:
                # The person can select Record too soon. Watch the data and
                # start the recording only when it stops moving.
                settled, waited = await with_progress(
                    wait_until_settled(lambda: record(SETTLE_WINDOW_SECONDS), noisy_positions),
                    "Wait until the temperature stops",
                )
                if not settled:
                    print(f"The data still moved after {waited:.0f} seconds. The tool records now.")

            frames = await with_progress(record(8.0), "Record Bluetooth data", total=8.0)
            if stage_info["stage"] == "baseline":
                noisy_positions = noisy_byte_positions(frames)
            unique_frames = _deduplicate_frames(frames, limit=4)

            if not unique_frames and stage_info["stage"] == "baseline":
                # Only fall back to the initial scan advertisement for the room-temp baseline stage
                for cid, raw_hex in selected["manufacturerData"].items():
                    fallback_frame: dict[str, Any] = {
                        "address": selected["address"],
                        "transport": "ble_mfg",
                        "companyId": cid,
                        "rawHex": raw_hex,
                        "rssi": selected["rssi"],
                    }
                    if protocol_id:
                        fallback_frame["protocol"] = protocol_id
                    unique_frames.append(fallback_frame)
                    break

            if not unique_frames:
                print("No data arrived in this step.")
                continue

            if profile and profile.get("promptExample"):
                # A known probe has its own sensor names. Keep its one-line entry.
                temp_input = input(
                    f"Type the temperature your probe app shows (example: {prompt_example}): "
                ).strip()
                sensors_map, unit = parse_reference_temperatures(temp_input, default_role=default_role)
            else:
                internal_count = sensor_count - 1 if ambient_answer == "yes" else sensor_count
                sensors_map, unit = ask_reference_temperatures(
                    sensor_slots(internal_count, sensor_count_known, ambient_answer, default_role)
                )
            battery_pct = stated_battery_pct if stated_battery_pct is not None else dis_info.get("batteryPct")

            stage_samples = build_stage_samples(
                unique_frames,
                stage=stage_info["stage"],
                description=stage_info["title"],
                sensors_map=sensors_map,
                unit=unit,
                battery_pct=battery_pct,
            )
            samples.extend(stage_samples)
            print(f"Saved {len(stage_samples)} data sample(s) for {stage_info['title']}.")
    finally:
        if client is not None and client.is_connected:
            try:
                await client.disconnect()
            except Exception:
                pass

    user_notes = input("\nType optional notes, or press Enter: ").strip()
    user_notes = " ".join(
        part
        for part in (
            user_notes,
            sensor_summary_note(sensor_count, sensor_count_known, ambient_answer),
        )
        if part
    )
    bundle = build_capture_bundle(
        brand=brand,
        model=model,
        protocol_class=protocol_class,
        sensor_count=sensor_count,
        single_slot_gatt=(protocol_class in ("B", "C")),
        samples=samples,
        gatt_tree=gatt_tree,
        protocol=protocol_id,
        fw_rev=dis_info.get("fwRev"),
        hw_rev=dis_info.get("hwRev"),
        notes=user_notes,
        salt=args.salt,
    )

    out_path = (
        Path(args.out)
        if args.out
        else Path(f"bbq-probe-capture-{slugify(brand)}-{slugify(model)}.json")
    )
    out_path.write_text(json.dumps(bundle, indent=2) + "\n", encoding="utf-8")
    out_path = out_path.resolve()
    print("\nSaved scrubbed file:")
    print(f"  {out_path}")
    print("Privacy check complete. Real device IDs and personal text do not appear in this file.")

    submit_url = args.submit_url or DEFAULT_SUBMIT_URL
    print(f"\nThe tool can send this file to the project now ({submit_url}).")
    send_options = ["Yes, send it now", "No, keep the file on this computer only"]
    if select_option("Send the scrubbed file?", send_options) == 0:
        print("Send scrubbed file...")
        result = post_capture_bundle(submit_url, bundle)
        for line in upload_result_lines(result, str(out_path)):
            print(line)
    else:
        print(result_box(["NOT SENT. The project does not have your capture."], RED))
        print("Upload this file at https://braai.ai/contribute when you are ready:")
        print(f"  {out_path}")

    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bbq_scout.py",
        description="Capture clean BBQ probe Bluetooth data and remove personal details.",
    )
    parser.add_argument("--probe", help="Brand or model hint to highlight (example: meater)")
    parser.add_argument("--out", help="Output JSON file path")
    parser.add_argument(
        "--submit-url",
        default=DEFAULT_SUBMIT_URL,
        help=f"Upload endpoint URL (default: {DEFAULT_SUBMIT_URL})",
    )
    parser.add_argument(
        "--scan-seconds",
        type=float,
        default=10.0,
        help="Bluetooth scan length in seconds (default: 10)",
    )
    parser.add_argument(
        "--mode",
        choices=("auto", "broadcast", "connect"),
        default="auto",
        help="How to record: auto, broadcast (listen only), or connect (default: auto)",
    )
    parser.add_argument(
        "--no-settle-wait",
        action="store_true",
        help="Record at once and do not wait until the data stops moving",
    )
    parser.add_argument(
        "--salt",
        default=DEFAULT_SCRUB_SALT,
        help="Privacy hash salt (default: open-bbq-protocols-v1)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    try:
        return asyncio.run(run_interactive(args))
    except KeyboardInterrupt:
        print("\nYou stopped the tool.")
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
