import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { weeklyIntentCreateSchema, weeklyIntentPatchSchema } from "../../lib/validators/weekly-intent";

const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function (id, ...args) {
  if (id === "server-only") return fileURLToPath(new URL("./server-only-test-stub.cjs", import.meta.url));
  if (id === "next/server") return fileURLToPath(new URL("./next-server-after-test-stub.cjs", import.meta.url));
  return original.call(this, id, ...args);
};
const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
const local = url && ["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname.endsWith("_test");
const now = new Date("2031-02-13T10:00:00Z");
const earlier = new Date("2031-02-11T08:00:00Z");
const zone = "Europe/Berlin";
const invalid = { code: "WEEKLY_INTENT_WINDOW_INVALID" };
const windowAt = (hour: string) => ({
  startAt: "2031-02-13T" + hour + ":00:00.000Z",
  endAt: "2031-02-13T" + hour + ":45:00.000Z",
});

for (const kind of ["EXACT", "FLEXIBLE"]) {
  test("UC11.3 " + kind + " edits preserve elapsed availability without accepting backdated changes", {
    skip: !local,
  }, async t => {
    const { prisma } = await import("../../lib/db/prisma");
    const { createWeeklyIntent, patchWeeklyIntent } = await import("../../lib/v2/weekly-intents");
    const id = "qa_" + randomUUID();
    await prisma.user.create({ data: { id, username: id, hashedPassword: "unused" } });
    t.after(async () => { await prisma.user.deleteMany({ where: { id } }); });
    const slots = [windowAt("08"), windowAt("09"), windowAt("10"), windowAt("12")];
    const dates = { kind, startDate: "2031-02-12", endDate: "2031-02-14", period: "MORNING" };
    const input = weeklyIntentCreateSchema.parse({
      topic: "COFFEE", timeZone: zone,
      timeWindows: kind === "EXACT" ? slots : [], timePreference: kind === "EXACT" ? { kind } : dates,
    });
    await assert.rejects(createWeeklyIntent(id, input, now), invalid);
    const { intent } = await createWeeklyIntent(id, input, earlier);
    const edit = (values: object) => patchWeeklyIntent(id, intent.id, weeklyIntentPatchSchema.parse({
      action: "EDIT", expectedVersion: intent.version, ...values,
    }), now);
    if (kind === "EXACT") {
      await assert.rejects(edit({ timeWindows: [windowAt("07"), ...slots] }), invalid);
      await assert.rejects(edit({ timeWindows: slots.slice(0, 2) }), invalid);
      await assert.rejects(edit({ timeWindows: slots, timeZone: "America/New_York" }), invalid);
      const changed = [...slots.slice(0, 3), windowAt("13")];
      const result = await edit({ timeWindows: changed });
      assert.deepEqual(result.intent.timeWindows, changed);
      assert.equal(result.intent.expiresAt, changed.at(-1)!.endAt);
    } else {
      await assert.rejects(edit({ timePreference: { ...dates, startDate: "2031-02-11" } }), invalid);
      await assert.rejects(edit({ timePreference: { ...dates, endDate: "2031-02-12" } }), invalid);
      await assert.rejects(edit({ timePreference: dates, timeZone: "America/New_York" }), invalid);
      const changed = { ...dates, period: "AFTERNOON" };
      const result = await edit({ timePreference: changed });
      assert.deepEqual(result.intent.timePreference, changed);
      assert.equal(result.intent.expiresAt, "2031-02-14T22:59:59.999Z");
    }
  });
}
