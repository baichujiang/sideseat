import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { describe, it } from "node:test";

const resolver = "ios-native/scripts/resolve-physical-iphone-udid.sh";
const preferred = "00008110-001A69110CC1401E";
const other = "00008140-0000000000000001";
const simulator = "386193D3-AB27-41F4-8B13-4DB3ACEE3907";
const both = `== Devices ==
Mac (AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE)
Test iPad (26.0) (00008120-0000000000000001)
iPhone (4) (26.0.1) (${other})
备用机 (26.6.1) (${preferred})

== Simulators ==
iPhone 14 Plus Simulator (26.5) (${simulator})`;

function runResolver(devices: string, requested = "") {
  return spawnSync("/bin/sh", [resolve(resolver)], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: process.env.PATH, DEVICE_UDID: requested, XCTRACE_DEVICES_OUTPUT: devices },
  });
}

describe("physical iPhone destination resolver", () => {
  it("finds the renamed default by its hardware ID even when another iPhone is listed first", () => {
    const result = runResolver(both);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout === preferred + "\n");
  });

  it("honors an explicitly selected connected device", () => {
    const result = runResolver(both, other);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), other);
  });

  for (const [label, devices] of [
    ["no devices", ""],
    ["only the other iPhone", `== Devices ==\niPhone (26.5) (${other})`],
    ["disconnected default", `== Devices ==\niPhone (26.5) (${other})\n== Devices Disconnected ==\niPhone (4) (26.5) (${preferred})`],
    ["offline default", `== Devices ==\n== Devices Offline ==\niPhone (4) (26.5) (${preferred})`],
    ["unavailable default", `== Devices ==\niPhone (4) (unavailable) (26.5) (${preferred})`],
    ["ID in the display name", `== Devices ==\niPhone (${preferred}) (26.5) (${other})`],
    ["simulator section", `== Devices ==\n== Simulators ==\niPhone (26.5) (${preferred})`],
  ]) {
    it(`requires the default phone to be connected with ${label}`, () => {
      const result = runResolver(devices);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /connect the default iPhone 14 Plus/);
      assert.ok(!result.stderr.includes(preferred));
    });
  }

  it("refuses an unavailable explicit device or Simulator even with a connected default", () => {
    for (const requested of ["00008110-0000000000000002", simulator]) {
      const result = runResolver(both, requested);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /connect the explicitly selected physical iPhone/);
      assert.ok(!result.stderr.includes(requested));
    }
  });

  it("rejects disconnected overrides before any build, capture or phone QA", () => {
    // Only the resolver's prerequisites are available in this disposable tree.
    // Even a broken caller cannot reach Xcode, real hardware or credentials.
    const root = mkdtempSync(resolve(tmpdir(), "sideseat-device-"));
    try {
      for (const tool of ["/usr/bin/dirname", "/usr/bin/awk", "/bin/cat", "/bin/mkdir"]) {
        symlinkSync(tool, resolve(root, basename(tool)));
      }
      const scripts = [
        "ios-native/scripts/verify-device-build.sh",
        "ios-native/scripts/capture-visual-qa.sh",
        "ios-native/phone-qa/native-time-poll99/run.sh",
      ];
      for (const script of [resolver, ...scripts]) {
        mkdirSync(dirname(resolve(root, script)), { recursive: true });
        symlinkSync(resolve(script), resolve(root, script));
      }
      for (const script of scripts) {
        const capture = script.endsWith("capture-visual-qa.sh");
        const result = spawnSync(capture ? "/bin/bash" : "/bin/sh",
          [resolve(root, script), ...(capture ? ["--device", other] : [])], {
            cwd: root,
            encoding: "utf8",
            env: {
              NODE_ENV: "test",
              PATH: root,
              DEVICE_UDID: capture ? "" : other,
              XCTRACE_DEVICES_OUTPUT: `== Devices ==\niPhone (4) (26.5) (${preferred})`,
              SIDESEAT_TIME_POLL_QA: "1",
              SIDESEAT_TIME_POLL_QA_API: "http://127.0.0.1",
              SIDESEAT_TIME_POLL_QA_ACCOUNTS: "/dev/null",
            },
          });
        assert.equal(result.status, 1, script);
        assert.equal(result.stdout, "", script);
        assert.match(result.stderr, /connect the explicitly selected physical iPhone/, script);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
