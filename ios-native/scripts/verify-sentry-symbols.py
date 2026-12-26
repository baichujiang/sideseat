#!/usr/bin/env python3
"""Check an approved Production export locally. Only --send-once submits a synthetic Sentry event."""

import argparse
import datetime as dt
import http.client
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import sys
import time
from urllib.parse import urlsplit
import uuid

spec = importlib.util.spec_from_file_location("verify_export", Path(__file__).with_name("verify-app-store-export.py"))
export = importlib.util.module_from_spec(spec)
spec.loader.exec_module(export)
require = export.require
PROBE = "SideSeatDsymProbe"
ENV = "release-verification"


def instruction(binary, symbols):
    """Select a real aligned instruction with a stable source line at the preceding address, too."""
    layout = export.run("Mach-O layout", "/usr/bin/otool", "-arch", "arm64", "-l", binary)
    segment = re.search(rb"segname __TEXT\s+vmaddr (0x\w+)\s+vmsize (0x\w+)", layout)
    section = re.search(rb"sectname __text\s+segname __TEXT\s+addr (0x\w+)\s+size (0x\w+)", layout)
    require(segment and section, "missing executable section")
    base, size = (int(field, 16) for field in segment.groups())
    start, length = (int(field, 16) for field in section.groups())
    require(base <= start < start + length <= base + size and start % 4 == 0, "invalid executable range")
    addresses = [hex(start + offset + step) for offset in range(0, min(length - 4, 65536), 256)
                 for step in (0, 4)]
    require(addresses, "empty executable range")
    lines = export.run("local symbolication", "/usr/bin/atos", "-arch", "arm64", "-o", symbols,
                       "-l", hex(base), *addresses).decode().splitlines()
    require(len(lines) == len(addresses), "unexpected local frames")
    for i in range(1, len(lines), 2):
        location = re.search(r"\(in SideSeat\) \(([A-Za-z0-9_+.-]+\.swift):([1-9]\d*)\)$", lines[i])
        if location and lines[i - 1] == lines[i]:
            return {"base": hex(base), "size": size, "address": addresses[i],
                    "filename": location[1], "line": int(location[2])}
    raise export.InvalidExport("no stable Swift frame")


def prepare(archive, ipa, record):
    saved = json.loads(record.read_text())
    pinned = os.environ.get("VERIFIED_IPA_SHA256", "")
    require(re.fullmatch(r"[a-f0-9]{64}", pinned) and saved["ipa_sha256"] == pinned, "approved IPA digest")
    checked = export.verify(archive, ipa, saved["version"], saved["build"])
    require(all(saved.get(k) == v for k, v in checked.items() if k != "utc"), "changed export")
    app = archive / "Products/Applications/SideSeat.app"
    dsn = urlsplit(plistlib.loads((app / "Info.plist").read_bytes())["SideSeatCrashDSN"])
    host = re.fullmatch(r"o([1-9]\d*)\.ingest\.(?:(?:us|de)\.)?sentry\.io", dsn.hostname or "")
    require(host and dsn.scheme == "https" and re.fullmatch(r"[0-9a-f]{32}", dsn.username or "")
            and dsn.netloc == dsn.username + "@" + dsn.hostname and not dsn.query and not dsn.fragment
            and re.fullmatch(r"/[1-9]\d*", dsn.path), "unsupported Sentry DSN")
    frame = instruction(app / "SideSeat", archive / "dSYMs/SideSeat.app.dSYM/Contents/Resources/DWARF/SideSeat")
    return checked, frame, dsn


def envelope(check, frame, event_id, dsn):
    # No function, filename, line, paths, request, device, breadcrumbs, user or IP.
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    event = {
        "event_id": event_id, "timestamp": now, "platform": "cocoa", "level": "info",
        "environment": ENV, "release": f'{export.BUNDLE}@{check["version"]}+{check["build"]}',
        "dist": check["build"], "fingerprint": ["sideseat-release-symbol-check"],
        "exception": {"values": [{"type": PROBE, "value": "Synthetic release verification",
            "mechanism": {"type": "generic", "handled": True},
            "stacktrace": {"frames": [{"instruction_addr": frame["address"], "in_app": True}]}}]},
        "debug_meta": {"images": [{"type": "macho", "arch": "arm64", "debug_id": check["app_dsym_arm64_uuid"],
            "code_file": "SideSeat", "image_addr": frame["base"], "image_vmaddr": frame["base"],
            "image_size": frame["size"]}]},
    }
    header = {"event_id": event_id, "sent_at": now, "dsn": dsn.geturl()}
    return b"".join(json.dumps(item, separators=(",", ":")).encode() + b"\n"
                    for item in (header, {"type": "event"}, event))


def request(host, path, body=None, polling=False):
    # HTTPSConnection uses TLS verification, does not follow redirects or retry POSTs.
    if body is None:
        require(host == "sentry.io", "unexpected API destination")
        token = os.environ.get("SENTRY_READ_TOKEN", "")
        require(token and not any(c.isspace() for c in token), "SENTRY_READ_TOKEN")
        headers = {"Authorization": "Bearer " + token}
    else:
        headers = {"Content-Type": "application/x-sentry-envelope"}
    conn = http.client.HTTPSConnection(host, timeout=10)
    try:
        conn.request("GET" if body is None else "POST", path, body=body, headers=headers)
        response = conn.getresponse()
        if response.status == 404 and polling:
            return None
        require(response.status == 200, "Sentry request rejected")
        raw = response.read(2_000_001)
        require(len(raw) <= 2_000_000, "oversized Sentry response")
        return json.loads(raw)
    finally:
        conn.close()


def verify_event(event, check, frame, event_id, project_id):
    release = event["release"]
    release = release.get("version") if isinstance(release, dict) else release
    require(event["eventID"] == event_id and str(event["projectID"]) == project_id
            and release == f'{export.BUNDLE}@{check["version"]}+{check["build"]}'
            and event["dist"] == check["build"] and not event.get("errors"), "unexpected event or release")
    require(any(tag.get("key") == "environment" and tag.get("value") == ENV for tag in event["tags"]),
            "unexpected event environment")
    entries = {entry["type"]: entry["data"] for entry in event["entries"]}
    images = entries["debugmeta"]["images"]
    require(len(images) == 1 and images[0]["type"] == "macho" and images[0]["arch"] == "arm64"
            and uuid.UUID(images[0]["debug_id"]) == uuid.UUID(check["app_dsym_arm64_uuid"]), "unexpected image")
    values = entries["exception"]["values"]
    require(len(values) == 1 and values[0]["type"] == PROBE, "unexpected event type")
    for result in values[0]["stacktrace"]["frames"]:
        if (result.get("function") and result["function"] not in ("?", "<unknown>") and not result.get("errors")
                and int(result.get("instructionAddr") or "0", 16) == int(frame["address"], 16)
                and Path(result.get("filename") or "").name == frame["filename"]
                and result.get("lineNo") == frame["line"]):
            return
    raise export.InvalidExport("missing matching symbol and source line")


def online(check, frame, dsn, receipt, send):
    org, project = (os.environ.get(k, "") for k in ("SENTRY_ORG", "SENTRY_PROJECT"))
    require(all(re.fullmatch("[a-z0-9_-]+", v) for v in (org, project)), "Sentry project configuration")
    root = f"/api/0/projects/{org}/{project}/"
    target = request("sentry.io", root)
    project_id = dsn.path[1:]
    require(str(target["id"]) == project_id and target["slug"] == project
            and target["organization"]["slug"] == org
            and str(target["organization"]["id"]) == dsn.hostname.split(".")[0][1:], "Sentry project mismatch")
    # Reserve the one event ID before POST. An ambiguous timeout never causes an automatic resend.
    if send:
        event_id = uuid.uuid4().hex
        with receipt.open("x") as stream:
            json.dump({"event": event_id, "ipa_sha256": check["ipa_sha256"]}, stream)
            stream.flush()
            os.fsync(stream.fileno())
        ack = request(dsn.hostname, f"/api/{project_id}/envelope/", envelope(check, frame, event_id, dsn))
        require(ack.get("id") == event_id, "unexpected ingestion receipt")
    else:
        saved = json.loads(receipt.read_text())
        event_id = saved["event"]
        require(re.fullmatch("[0-9a-f]{32}", event_id) and saved["ipa_sha256"] == check["ipa_sha256"],
                "unexpected probe receipt")
    for attempt in range(8):
        if attempt:
            time.sleep(5)
        event = request("sentry.io", root + f"events/{event_id}/", polling=True)
        if event is not None:
            verify_event(event, check, frame, event_id, project_id)
            return event_id
    raise export.InvalidExport("event pending, use --check-only")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("archive", "ipa", "verified"):
        parser.add_argument("--" + key, type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--send-once", action="store_true")
    mode.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    try:
        check, frame, dsn = prepare(args.archive, args.ipa, args.verified)
        result = {k: check[k] for k in ("version", "build", "ipa_sha256", "app_dsym_arm64_uuid")}
        result["check"] = "local-symbols-only"
        if args.send_once or args.check_only:
            receipt = args.verified.with_name("sentry-" + check["ipa_sha256"] + ".json")
            result["event"] = online(check, frame, dsn, receipt, args.send_once)
            result["check"] = "sentry-synthetic-symbolicated"
        result["utc"] = dt.datetime.now(dt.timezone.utc).isoformat()
        print(json.dumps(result, sort_keys=True))
    except export.InvalidExport as exc:
        print(f"Symbol verification failed ({exc}).", file=sys.stderr)
        return 1
    except FileExistsError:
        print("Existing probe record. Use --check-only.", file=sys.stderr)
        return 1
    except Exception:
        print("Symbol verification failed. Check artifacts, tools and Sentry access.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
