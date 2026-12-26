"""Synthetic files and network responses only. No signing or external services."""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

SCRIPT = Path(__file__).resolve().parents[2] / "ios-native/scripts/verify-sentry-symbols.py"
SPEC = importlib.util.spec_from_file_location("symbols", SCRIPT)
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)

HOST = "o123.ingest.de.sentry.io"
DSN = f'https://{"a" * 32}@{HOST}/456'
UUID = "11111111-2222-3333-4444-555555555555"
PROJECT = {"id": "456", "slug": "fixture", "organization": {"id": "123", "slug": "org"}}
FAKE_LAYOUT = b"""segname __TEXT
    vmaddr 0x100000000
    vmsize 0x1000000
    sectname __text
    segname __TEXT
    addr 0x100004000
    size 0x10"""
LOCATION = b"example() (in SideSeat) (LocalFile.swift:16)\n"


class SentryTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        home = Path(work.name)
        self.record = home / "verified.json"
        self.ipa = home / "package.ipa"
        self.ipa.write_bytes(b"fixture")
        self.info = home / "Products/Applications/SideSeat.app/Info.plist"
        self.info.parent.mkdir(parents=True)
        self.info.write_bytes(plistlib.dumps({"SideSeatCrashDSN": DSN}))
        self.pinned = hashlib.sha256(self.ipa.read_bytes()).hexdigest()
        self.check = {"version": "1.0.0", "build": "261", "app_dsym_arm64_uuid": UUID,
                      "ipa_sha256": self.pinned, "utc": "old"}
        self.record.write_text(json.dumps(self.check))
        self.argv = ["probe", "--archive", str(home), "--ipa", str(self.ipa), "--verified", str(self.record)]
        self.enter(patch.dict(os.environ, {"SENTRY_ORG": "org", "SENTRY_PROJECT": "fixture",
            "SENTRY_READ_TOKEN": "fake-secret", "VERIFIED_IPA_SHA256": self.pinned}, clear=True))
        self.connect = self.enter(patch.object(probe.http.client, "HTTPSConnection"))
        self.sleep = self.enter(patch.object(probe.time, "sleep"))
        self.enter(patch.object(probe.export, "verify", side_effect=lambda *args: {
            **self.check, "utc": "fresh", "ipa_sha256": hashlib.sha256(self.ipa.read_bytes()).hexdigest()}))
        self.tools = self.enter(patch.object(probe.export, "run",
            side_effect=lambda name, *_: FAKE_LAYOUT if name == "Mach-O layout" else LOCATION * 2))
        self.enter(patch.object(probe.uuid, "uuid4", return_value=probe.uuid.UUID(int=42)))
        self.event_id = probe.uuid.UUID(int=42).hex
        self.frame = {"function": "example()", "instructionAddr": "0x0000000100004004",
                      "filename": "/private/LocalFile.swift", "lineNo": 16}
        self.image = {"arch": "arm64", "debug_id": UUID, "type": "macho"}
        self.event = {"eventID": self.event_id, "projectID": "456", "dist": "261",
                      "tags": [{"key": "environment", "value": "release-verification"}],
                      "release": {"version": "app.sideseat.mobile@1.0.0+261"},
                      "entries": [{"type": "debugmeta", "data": {"images": [self.image]}},
                                  {"type": "exception", "data": {"values": [
                                      {"type": probe.PROBE, "stacktrace": {"frames": [self.frame]}}]}}]}

    def enter(self, manager):
        obj = manager.start()
        self.addCleanup(manager.stop)
        return obj

    def execute(self, *args, success=False):
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(sys, "argv", self.argv + list(args)), contextlib.redirect_stdout(stdout), \
                contextlib.redirect_stderr(stderr):
            code = probe.main()
        for value in (str(self.ipa.parent), "fake-secret", "LocalFile.swift", "a" * 32, HOST):
            self.assertNotIn(value, stdout.getvalue() + stderr.getvalue())
        self.assertEqual(code, 0 if success else 1, stderr.getvalue())
        return json.loads(stdout.getvalue()) if success else stderr.getvalue()

    def responses(self, *items):
        self.connect.return_value.getresponse.side_effect = [self.reply(item) for item in items]

    @staticmethod
    def reply(item):
        result = Mock(status=item if isinstance(item, int) else 200)
        result.read.return_value = json.dumps(item).encode()
        return result

    def test_default_is_offline(self):
        del os.environ["SENTRY_READ_TOKEN"]
        self.assertEqual(self.execute(success=True)["check"], "local-symbols-only")
        self.connect.assert_not_called()

    def test_send_once_and_recheck(self):
        self.responses(PROJECT, {"id": self.event_id}, 404, self.event, PROJECT, PROJECT, self.event)
        self.assertEqual(self.execute("--send-once", success=True)["check"], "sentry-synthetic-symbolicated")
        self.assertIn("check-only", self.execute("--send-once"))
        self.assertEqual(self.execute("--check-only", success=True)["event"], self.event_id)
        calls = self.connect.return_value.request.call_args_list
        self.assertEqual([call.args[0] for call in calls], ["GET", "POST", "GET", "GET", "GET", "GET", "GET"])
        self.assertEqual(self.connect.call_args_list[1].args[0], HOST)
        self.assertEqual(calls[1].args[1], "/api/456/envelope/")
        self.assertNotIn("Authorization", calls[1].kwargs["headers"])
        self.assertEqual(calls[0].kwargs["headers"]["Authorization"], "Bearer fake-secret")
        raw = calls[1].kwargs["body"]
        self.assertNotIn(b"fake-secret", raw)
        header, item, payload = map(json.loads, raw.splitlines())
        self.assertEqual(header["dsn"], DSN)
        self.assertEqual(item["type"], "event")
        self.assertEqual(payload["event_id"], self.event_id)
        self.assertEqual(payload["debug_meta"]["images"][0]["debug_id"], UUID)
        self.assertEqual(payload["exception"]["values"][0]["stacktrace"]["frames"],
                         [{"instruction_addr": "0x100004004", "in_app": True}])
        for private in ["example()", "LocalFile.swift", "filename", "lineNo", "user", "device", "ip_address",
                        "breadcrumbs", "request", "/private", "fake-secret", DSN]:
            self.assertNotIn(private, json.dumps(payload))
        self.sleep.assert_called_once_with(5)

    def test_changed_ipa_build_or_uuid(self):
        self.ipa.write_bytes(b"different package")
        self.execute("--send-once")
        self.ipa.write_bytes(b"fixture")
        for field in ("version", "build", "app_dsym_arm64_uuid", "ipa_sha256"):
            self.record.write_text(json.dumps({**self.check, field: "different"}))
            self.execute("--send-once")
        self.connect.assert_not_called()

    def test_project_and_organization_must_match_before_post(self):
        for wrong in [{**PROJECT, "id": "123"}, {**PROJECT, "organization": {"id": "987", "slug": "org"}},
                      {**PROJECT, "slug": "other"}]:
            self.responses(wrong)
            self.execute("--send-once")
        self.assertEqual(self.connect.return_value.request.call_count, 3)
        self.assertTrue(all(c.args[0] == "GET" for c in self.connect.return_value.request.call_args_list))

    def test_dsn_host_port_and_secret(self):
        for wrong in [HOST + ".invalid", HOST + ":42", "o123.ingest.unknown.sentry.io"]:
            self.info.write_bytes(plistlib.dumps({"SideSeatCrashDSN": DSN.replace(HOST, wrong)}))
            self.execute("--send-once")
        self.info.write_bytes(plistlib.dumps({"SideSeatCrashDSN": DSN.replace("@", ":fake-secret@")}))
        self.execute("--send-once")
        self.connect.assert_not_called()

    def test_timeout_after_reservation_cannot_resend(self):
        self.connect.return_value.getresponse.side_effect = [
            self.reply(PROJECT), TimeoutError("fake-secret"), self.reply(PROJECT)]
        self.execute("--send-once")
        self.assertIn("check-only", self.execute("--send-once"))
        self.assertEqual(self.connect.return_value.request.call_count, 3)

    def test_ingestion_redirect_never_retried(self):
        self.responses(PROJECT, 307, PROJECT)
        self.execute("--send-once")
        self.assertIn("check-only", self.execute("--send-once"))
        self.assertEqual(self.connect.return_value.request.call_count, 3)
        self.assertTrue(all(c.kwargs["timeout"] == 10 for c in self.connect.call_args_list))

    def test_readback_requires_same_event_uuid_address_and_source_line(self):
        self.responses(PROJECT, {"id": self.event_id}, *([404] * 8))
        self.assertIn("pending", self.execute("--send-once"))
        for obj, change in [(self.event, {"eventID": "0" * 32}), (self.event, {"projectID": "99"}),
                            (self.event, {"dist": "260"}), (self.event, {"release": "other"}),
                            (self.event, {"tags": [{"key": "environment", "value": "production"}]}),
                            (self.image, {"debug_id": str(probe.uuid.UUID(int=66))}),
                            (self.frame, {"instructionAddr": "0x200000000"}), (self.frame, {"function": None}),
                            (self.frame, {"lineNo": 17}), (self.frame, {"filename": "other.swift"})]:
            with patch.dict(obj, change):
                self.responses(PROJECT, self.event)
                self.execute("--check-only")

    def test_unstable_frame_or_non_executable_range(self):
        self.tools.side_effect = [FAKE_LAYOUT, LOCATION + b"<unknown>\n"]
        self.execute("--send-once")
        self.tools.side_effect = [FAKE_LAYOUT.replace(b"0x100004000", b"0x200000000")]
        self.execute("--send-once")
        self.connect.assert_not_called()


if __name__ == "__main__":
    unittest.main()
