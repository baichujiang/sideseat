import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function exportOptions(name: string): Record<string, unknown> {
  const plist = new URL(`../../ios-native/ExportOptions-${name}.plist`, import.meta.url);
  // Python's standard plist parser works on both Linux CI and the release Mac.
  return JSON.parse(execFileSync("python3", [
    "-I", "-c",
    "import json, plistlib, sys; json.dump(plistlib.loads(sys.stdin.buffer.read()), sys.stdout)",
  ], { input: readFileSync(plist), encoding: "utf8" }));
}

test("local IPA validation preserves TestFlight signing and build settings without uploading", () => {
  const upload = exportOptions("TestFlight");
  const local = exportOptions("LocalValidation");
  assert.equal(upload.destination, "upload");
  assert.deepEqual(local, { ...upload, destination: "export" });
  assert.equal(local.method, "app-store-connect");
  assert.equal(local.manageAppVersionAndBuildNumber, false);
  assert.equal(local.signingStyle, "automatic");
  assert.equal(local.uploadSymbols, true);
  assert.equal(local.stripSwiftSymbols, true);
  assert.match(String(local.teamID), /^[A-Z0-9]{10}$/);
});
