"""Exercise the local export verifier on disposable plists/ZIPs with simulated signing tools."""

import contextlib
import datetime as dt
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SCRIPT = Path(__file__).resolve().parents[2] / "ios-native/scripts/verify-app-store-export.py"
SPEC = importlib.util.spec_from_file_location("verify_export", SCRIPT)
check = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(check)
TEAM = "TEST123456"
APP_UUID = "11111111-2222-3333-4444-555555555555"
IDENTITY = {"CFBundleIdentifier": check.BUNDLE, "CFBundleShortVersionString": "1.0.0",
            "CFBundleVersion": "261"}


class ExportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        self.archive = base / "SideSeat.xcarchive"
        self.ipa = base / "SideSeat.ipa"
        self.app = self.archive / "Products/Applications/SideSeat.app"
        self.app.mkdir(parents=True)
        self.info = {
            **IDENTITY, "CFBundleExecutable": "SideSeat", "CFBundlePackageType": "APPL",
            "SideSeatEnvironment": "production", "SideSeatAPIBaseURL": check.API,
            "SideSeatCrashDSN": "https://sensitive-fixture@example.test/123",
            "ITSAppUsesNonExemptEncryption": False, "UIBackgroundModes": ["remote-notification"],
            "UIDeviceFamily": [1], "MinimumOSVersion": "17.0", "CFBundleSupportedPlatforms": ["iPhoneOS"],
        }
        self.metadata = {"SchemeName": "SideSeat-Production", "ApplicationProperties": {
            **IDENTITY, "ApplicationPath": "Applications/SideSeat.app"}}
        (self.app / "Info.plist").write_bytes(plistlib.dumps(self.info))
        (self.app / "PrivacyInfo.xcprivacy").touch()
        self.ent = {"application-identifier": TEAM + "." + check.BUNDLE, check.TEAM_KEY: TEAM,
                    check.DOMAINS: [check.DOMAIN], "get-task-allow": False, "aps-environment": "production"}
        now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
        self.profile = {"Platform": ["iOS"], "TeamIdentifier": [TEAM], "DeveloperCertificates": [b"leaf"],
                        "CreationDate": now - dt.timedelta(days=1), "ExpirationDate": now + dt.timedelta(days=1),
                        "Entitlements": {**self.ent, "beta-reports-active": True, check.DOMAINS: "*"}}
        self.mismatch = None
        self.fail_tool = None
        self.bad_zip = False

    def fake_run(self, label, *args):
        if label == self.fail_tool:
            raise OSError("sensitive-fixture")
        if label == "dwarfdump":
            arch = "dSYM" if ".dSYM/" in str(args[-1]) else "ipa" if "Payload/" in str(args[-1]) else "app"
            uuid = APP_UUID if self.mismatch != arch else APP_UUID.replace("1", "9")
            return f"UUID: {uuid} (arm64) {args[-1]}\n".encode()
        archive = ".xcarchive/" in str(args[-1])
        if label == "signing identity":
            self.assertIn("anchor apple generic", args[2])
            self.assertEqual("Apple Distribution:" in args[2], not archive)
        if label == "signed entitlements":
            prefix = next(arg for arg in args if str(arg).startswith("--extract-certificates="))
            Path(prefix.split("=", 1)[1] + "0").write_bytes(b"leaf")
            return plistlib.dumps({**self.ent, "aps-environment": "development"} if archive else self.ent)
        if label == "profile CMS":
            profile = dict(self.profile)
            if archive:
                profile["Entitlements"] = {**profile["Entitlements"], "aps-environment": "development"}
                profile["ProvisionedDevices"] = ["synthetic"]
            return plistlib.dumps(profile)
        return b""

    def invoke(self, good=False):
        (self.archive / "Info.plist").write_bytes(plistlib.dumps(self.metadata))
        with zipfile.ZipFile(self.ipa, "w") as archive:
            archive.writestr("Payload/SideSeat.app/Info.plist", plistlib.dumps(self.info, fmt=plistlib.FMT_BINARY))
            archive.writestr("Payload/SideSeat.app/PrivacyInfo.xcprivacy", b"fixture")
            if self.bad_zip:
                archive.writestr("Payload/SideSeat.app/../../other", b"fixture")
        argv = [str(SCRIPT), "--archive", str(self.archive), "--ipa", str(self.ipa),
                "--version", "1.0.0", "--build", "261"]
        out = io.StringIO()
        err = io.StringIO()
        with patch.object(sys, "argv", argv), patch.dict("os.environ", {"DEVELOPMENT_TEAM": TEAM}), \
                patch.object(check, "run", side_effect=self.fake_run), \
                contextlib.redirect_stderr(err), contextlib.redirect_stdout(out):
            status = check.main()
        for private in [TEAM, "sensitive-fixture", str(self.archive.parent)]:
            self.assertNotIn(private, out.getvalue() + err.getvalue())
        self.assertEqual(status, 0 if good else 1, err.getvalue())
        if not good:
            self.assertEqual(out.getvalue(), "")
            self.assertIn("failed", err.getvalue())
        else:
            return json.loads(out.getvalue())

    def test_production_export_with_resigned_archive(self):
        result = self.invoke(True)
        self.assertEqual(result["app_dsym_arm64_uuid"], APP_UUID)
        self.assertEqual(result["ipa_sha256"], hashlib.sha256(self.ipa.read_bytes()).hexdigest())
        self.assertEqual((result["archive_apns"], result["ipa_apns"]), ("development", "production"))

    def test_archive_scheme_and_build(self):
        self.metadata["SchemeName"] = "SideSeat-Preview"
        self.invoke()
        self.metadata["SchemeName"] = "SideSeat-Production"
        self.metadata["ApplicationProperties"]["CFBundleVersion"] = "260"
        self.invoke()

    def test_export_metadata(self):
        for key, value in [("CFBundleVersion", "260"), ("CFBundleIdentifier", "other"),
                           ("SideSeatEnvironment", "staging"), ("UIDeviceFamily", [1, 2]),
                           ("ITSAppUsesNonExemptEncryption", True), ("SideSeatAPIBaseURL", "http://localhost"),
                           ("SideSeatCrashDSN", ""), ("MinimumOSVersion", "18.0"),
                           ("CFBundleSupportedPlatforms", ["iPhoneSimulator"])]:
            with self.subTest(key=key), patch.dict(self.info, {key: value}):
                self.invoke()

    def test_wrong_uuids(self):
        for self.mismatch in ("app", "dSYM", "ipa"):
            self.invoke()

    def test_wrong_profile(self):
        for key, value in [("DeveloperCertificates", [b"other"]), ("ProvisionedDevices", ["test"]),
                           ("ProvisionsAllDevices", True), ("TeamIdentifier", ["OTHER"]),
                           ("ExpirationDate", dt.datetime(2001, 1, 1))]:
            with self.subTest(key=key), patch.dict(self.profile, {key: value}):
                self.invoke()

    def test_wrong_entitlements(self):
        for key, value in [("aps-environment", "development"), ("get-task-allow", True),
                           ("application-identifier", "other"), (check.DOMAINS, ["*"])]:
            with self.subTest(key=key), patch.dict(self.ent, {key: value}):
                self.invoke()
        with patch.dict(self.profile["Entitlements"], {"beta-reports-active": False}):
            self.invoke()

    def test_incomplete_signature_check_fails_without_emitting_tool_output(self):
        for self.fail_tool in ("code signature", "signing identity", "profile CMS", "expired signing certificate"):
            self.invoke()

    def test_unsafe_ipa_path(self):
        self.bad_zip = True
        self.invoke()


if __name__ == "__main__":
    unittest.main()
