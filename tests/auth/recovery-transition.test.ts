import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { recoveryReminder, recoveryWindow } from "../../lib/auth/recovery-transition";

const start = new Date("2026-03-15T12:00:00.000Z");
const end = new Date("2026-04-14T12:00:00.000Z");
const old = {
  createdAt: new Date(+start - 1), isGuest: false, recoveryEmail: null, recoveryEmailVerifiedAt: null,
};
const fake = (query: () => Promise<unknown>) => ({ $queryRaw: query }) as unknown as PrismaClient;

test("A fixed 30-day UTC window has inclusive start and exclusive end even across DST", async () => {
  const lookup = async () => start;
  assert.equal((await recoveryWindow(lookup, old.createdAt, {})).phase, "scheduled");
  assert.deepEqual(await recoveryWindow(lookup, start, {}), { start, end, phase: "active" });
  assert.equal((await recoveryWindow(lookup, new Date(+end - 1), {})).phase, "active");
  assert.equal((await recoveryWindow(lookup, end, {})).phase, "ended");
});

test("Explicit start needs no metadata permission and disabled or invalid settings do not read it", async () => {
  let queries = 0;
  const lookup = async () => { queries++; throw new Error("metadata is restricted"); };
  assert.deepEqual(await recoveryWindow(lookup, start, { start: "2026-03-15T12:00:00Z", days: "1" }), {
    phase: "active", start, end: new Date(+start + 86_400_000),
  });
  for (const value of ["2026-02-31T12:00:00Z", "2026-03-15", "2026-03-15T12:00:00+00:00"]) {
    assert.equal((await recoveryWindow(lookup, start, { start: value })).phase, "invalid");
  }
  for (const days of ["-1", "00", "1.5", "366", "not-a-number"]) {
    assert.equal((await recoveryWindow(lookup, start, { days })).phase, "invalid");
  }
  assert.equal((await recoveryWindow(lookup, start, { days: "0" })).phase, "disabled");
  assert.equal(queries, 0);
  assert.equal((await recoveryWindow(lookup, start, {})).phase, "unavailable");
  assert.equal((await recoveryWindow(async () => null, start, {})).phase, "unavailable");
});

test("Only earlier non-guests without a recovery binding are reminded. Restricted or stalled metadata fails quietly", async t => {
  const keys = ["RECOVERY_TRANSITION_START_AT", "RECOVERY_TRANSITION_DAYS"];
  for (const key of keys) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => { if (previous == null) delete process.env[key]; else process.env[key] = previous; });
  }
  let queries = 0;
  const db = fake(async () => { queries++; return [{ finished_at: start }]; });
  for (const variant of [{ isGuest: true }, { recoveryEmail: "x@example.invalid" }, { recoveryEmailVerifiedAt: start }]) {
    assert.equal(await recoveryReminder(db, { ...old, ...variant }, start), null);
  }
  assert.equal(queries, 0);
  assert.equal(await recoveryReminder(db, { ...old, createdAt: start }, start), null);
  assert.equal(await recoveryReminder(db, old, start), end.toISOString());
  assert.equal(await recoveryReminder(db, old, end), null);
  assert.equal(queries, 1);
  const denied = fake(async () => { queries++; throw new Error("permission denied"); });
  assert.equal(await recoveryReminder(denied, old, start), null);
  assert.equal(await recoveryReminder(denied, old, start), null);
  assert.equal(queries, 2);
  const stalled = fake(() => new Promise(() => {}));
  assert.equal(await recoveryReminder(stalled, old, start), null);
  process.env.RECOVERY_TRANSITION_START_AT = start.toISOString();
  assert.equal(await recoveryReminder(denied, old, start), end.toISOString());
  assert.equal(queries, 2);
});
