#!/usr/bin/env python3
"""Check an Xcode Production archive and its unsubmitted App Store export on macOS."""

import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
import zipfile

BUNDLE = "app.sideseat.mobile"
DOMAIN = "applinks:www.sideseat.de"
API = "https://api.sideseat.de"
DOMAINS = "com.apple.developer.associated-domains"
TEAM_KEY = "com.apple.developer.team-identifier"


class InvalidExport(Exception):
    pass


def require(condition, label):
    if not condition:
        raise InvalidExport(label)


def run(label, *args):
    # Tool diagnostics can contain paths, Team IDs, certificate identities or DSNs.
    result = subprocess.run(args, capture_output=True, timeout=120, stdin=subprocess.DEVNULL)
    require(result.returncode == 0, label)
    return result.stdout


def unpack(ipa, destination):
    # Only materialize the app. Preserve Unix permissions without following links.
    with zipfile.ZipFile(ipa) as archive:
        for entry in archive.infolist():
            parts = entry.filename.split("/")
            if parts[0] != "Payload" or entry.filename == "Payload/":
                continue
            require(len(parts) >= 2 and parts[1] == "SideSeat.app" and
                    all(p not in ("", ".", "..") for p in parts[:-1]), "unexpected IPA path")
            mode = entry.external_attr >> 16
            require(not stat.S_ISLNK(mode), "unexpected IPA symlink")
            if entry.is_dir():
                continue
            target = destination.joinpath(*parts)
            require(not target.exists(), "duplicate IPA entry")
            target.parent.mkdir(parents=True, exist_ok=True)
            archive.extract(entry, destination)
            if mode & 0o777:
                target.chmod(mode & 0o777)
    return destination / "Payload/SideSeat.app"


def uuid(binary):
    data = run("dwarfdump", "/usr/bin/dwarfdump", "--uuid", binary)
    match = re.fullmatch(rb"UUID: ([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}) \(arm64\) .+", data.strip())
    require(match, "expected one arm64 UUID")
    return match[1].decode("ascii").upper()


def check_app(app, expected):
    info = plistlib.loads((app / "Info.plist").read_bytes())
    for key, value in {
        **expected, "CFBundleExecutable": "SideSeat", "CFBundlePackageType": "APPL",
        "SideSeatEnvironment": "production", "SideSeatAPIBaseURL": API,
        "UIDeviceFamily": [1], "MinimumOSVersion": "17.0", "CFBundleSupportedPlatforms": ["iPhoneOS"],
    }.items():
        require(info.get(key) == value, key)
    require(info.get("ITSAppUsesNonExemptEncryption") is False, "encryption declaration")
    require("remote-notification" in info.get("UIBackgroundModes", []), "background notifications")
    require((app / "PrivacyInfo.xcprivacy").is_file(), "privacy manifest")
    dsn = urlsplit(info.get("SideSeatCrashDSN", ""))
    require(dsn.scheme == "https" and dsn.username and dsn.hostname and
            "." in dsn.hostname and not dsn.hostname.endswith(".invalid") and
            dsn.path.strip("/").isdigit(), "Sentry configuration")
    return dsn


def check_signature(app, temp, team, distribution):
    requirement = (f'anchor apple generic and identifier "{BUNDLE}" '
                   f'and certificate leaf[subject.OU] = "{team}"')
    if distribution:
        requirement += (' and (certificate leaf[subject.CN] = "Apple Distribution:"* '
                        'or certificate leaf[subject.CN] = "iPhone Distribution:"*)')
    run("code signature", "/usr/bin/codesign", "--verify", "--strict", "--deep", app)
    run("signing identity", "/usr/bin/codesign", "--verify", "-R=" + requirement, app)
    prefix = temp / ("export-cert" if distribution else "archive-cert")
    ent = plistlib.loads(run("signed entitlements", "/usr/bin/codesign", "--display",
                             f"--extract-certificates={prefix}", "--entitlements", "-", "--xml", app))
    profile = plistlib.loads(run("profile CMS", "/usr/bin/security", "cms", "-D", "-i",
                                 app / "embedded.mobileprovision"))
    leaf = Path(str(prefix) + "0")
    require(leaf.read_bytes() in profile.get("DeveloperCertificates", []), "profile signing certificate")
    run("expired signing certificate", "/usr/bin/openssl", "x509", "-inform", "DER", "-in", leaf,
        "-noout", "-checkend", "0")
    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    require(profile["CreationDate"] <= now < profile["ExpirationDate"], "profile validity")
    require("iOS" in profile["Platform"] and profile["TeamIdentifier"] == [team], "profile platform/team")
    allowed = profile["Entitlements"]
    app_id = f"{team}.{BUNDLE}"
    require(ent.get("application-identifier") == allowed.get("application-identifier") == app_id and
            ent.get(TEAM_KEY) == allowed.get(TEAM_KEY) == team, "application identifier")
    require(ent.get(DOMAINS) == [DOMAIN] and allowed.get(DOMAINS) in ("*", ["*"], [DOMAIN]),
            "universal links")
    push = ent.get("aps-environment")
    require(push in ("development", "production") and allowed.get("aps-environment") == push,
            "APNs profile mismatch")
    if distribution:
        require(push == "production", "production APNs")
        require(ent.get("get-task-allow") is False and allowed.get("get-task-allow") is False,
                "debugging entitlement")
        require("ProvisionedDevices" not in profile and not profile.get("ProvisionsAllDevices") and
                allowed.get("beta-reports-active") is True, "App Store distribution profile")
    return push


def verify(archive, ipa, version, build):
    team = os.environ.get("DEVELOPMENT_TEAM", "").strip()
    require(re.fullmatch(r"[A-Z0-9]{10}", team), "expected DEVELOPMENT_TEAM")
    require(re.fullmatch(r"\d+\.\d+\.\d+", version) and re.fullmatch(r"[1-9]\d*", build),
            "expected version/build")
    expected = {"CFBundleIdentifier": BUNDLE, "CFBundleShortVersionString": version, "CFBundleVersion": build}
    metadata = plistlib.loads((archive / "Info.plist").read_bytes())
    require(metadata.get("SchemeName") == "SideSeat-Production", "archive scheme")
    props = metadata["ApplicationProperties"]
    require(props.get("ApplicationPath") == "Applications/SideSeat.app" and
            all(props.get(k) == v for k, v in expected.items()), "archive identity")
    app = archive / "Products/Applications/SideSeat.app"
    symbols = archive / "dSYMs/SideSeat.app.dSYM/Contents/Resources/DWARF/SideSeat"
    with tempfile.TemporaryDirectory(prefix="sideseat-export-") as work:
        root = Path(work)
        exported = unpack(ipa, root)
        require(check_app(app, expected) == check_app(exported, expected), "Sentry configuration mismatch")
        archive_push = check_signature(app, root, team, False)
        check_signature(exported, root, team, True)
        app_uuid = uuid(app / "SideSeat")
        require(uuid(symbols) == app_uuid == uuid(exported / "SideSeat"), "archive/dSYM/IPA UUID mismatch")
    digest = hashlib.sha256()
    with ipa.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return {"check": "local-export", "utc": dt.datetime.now(dt.timezone.utc).isoformat(),
            "version": version, "build": build, "bundle": BUNDLE, "api": API, "domain": DOMAIN,
            "app_dsym_arm64_uuid": app_uuid, "ipa_sha256": digest.hexdigest(),
            "archive_apns": archive_push, "ipa_apns": "production", "ipa_profile": "App Store"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--ipa", required=True, type=Path)
    parser.add_argument("--version", required=True)
    parser.add_argument("--build", required=True)
    args = parser.parse_args()
    try:
        evidence = verify(args.archive.resolve(), args.ipa.resolve(), args.version, args.build)
    except InvalidExport as error:
        print(f"Export verification failed ({error}).", file=sys.stderr)
        return 1
    except Exception:
        print("Export verification failed (invalid artifact or unavailable tool).", file=sys.stderr)
        return 1
    print(json.dumps(evidence, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
