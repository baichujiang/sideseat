import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { calendarEditRevision } from "../../lib/calendar/calendar-edit-revision";
import { loadCalendarEntryOccurrences, type CalendarEntryOccurrence } from "../../lib/calendar/load-calendar-entry-occurrences";
import type { CalendarEventInput } from "../../lib/validators/calendar";

const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.endsWith("_test") &&
  [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));
const safe = { skip: !isolated && "requires an isolated local test database" };

async function calendarServices() {
  const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
  const original = resolver._resolveFilename;
  resolver._resolveFilename = function (request, ...args) {
    return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : original.call(this, request, ...args);
  };
  try {
    return await Promise.all([
      import("../../lib/calendar/create-calendar-event"),
      import("../../lib/api/v1/calendar-event-service"),
    ]);
  } finally {
    resolver._resolveFilename = original;
  }
}

type Scope = "this" | "future" | "all";
const people = (entry: CalendarEntryOccurrence) => entry.companions.map(row => row.displayName).sort();

async function fixture(t: TestContext, autumn = false) {
  const [{ createCalendarEventForUser }, {
    updateCalendarEventForUser, deleteCalendarEventForUser, CalendarSeriesConflict, InvalidCalendarCompanionsError,
  }] = await calendarServices();
  const db = new PrismaClient();
  const prefix = "qa_series_" + randomUUID().slice(0, 8);
  const ids: string[] = [];
  t.after(async () => {
    try {
      await db.user.deleteMany({ where: { id: { in: ids }, username: { startsWith: prefix } } });
    } finally {
      await db.$disconnect();
    }
  });
  async function account(role: string) {
    const user = await db.user.create({
      data: { username: prefix + role, nickname: role, hashedPassword: "isolated" }, select: { id: true },
    });
    ids.push(user.id);
    return user.id;
  }
  const userId = await account("owner");
  const a = await account("Ada"), b = await account("Ben"), c = await account("Cam");
  await db.connection.createMany({ data: [a, b, c].map(userBId => ({ userAId: userId, userBId })) });
  const start = autumn ? "2027-10-25T08:00:00Z" : "2027-03-22T09:00:00Z";
  const repeatUntil = autumn ? "2027-11-22T22:59:00Z" : "2027-04-19T21:59:00Z";
  const end = (instant: string) => new Date(Date.parse(instant) + 3_600_000).toISOString();
  await db.$transaction(tx => createCalendarEventForUser({ id: userId }, {
    title: "Lessons", location: "A", repeat: "WEEKLY", repeatUntil, startAt: start, endAt: end(start), withUserIds: [a],
  }, tx));
  const rows = () => loadCalendarEntryOccurrences(db, {
    userId, windowStart: new Date("2027-03-01T00:00Z"), windowEnd: new Date("2027-12-01T00:00Z"),
  });
  const edit = (entry: CalendarEntryOccurrence, scope: Scope, changes: Partial<CalendarEventInput>) =>
    db.$transaction(tx => updateCalendarEventForUser(tx, {
      userId, eventId: entry.id, scope, editRevision: calendarEditRevision(entry.id, entry),
      values: {
        title: entry.title, location: entry.location ?? "", note: entry.note ?? "", categoryId: entry.categoryId,
        startAt: entry.startAt.toISOString(), endAt: entry.endAt.toISOString(),
        withUserIds: entry.companions.flatMap(person => person.userId ? [person.userId] : []),
        repeat: entry.repeatRule, repeatUntil: entry.repeatUntil?.toISOString(), ...changes,
      },
    }));
  const remove = (entry: CalendarEntryOccurrence, scope: Scope, legacy = false) =>
    db.$transaction(tx => deleteCalendarEventForUser(tx, {
      userId, eventId: entry.id, scope,
      editRevision: legacy ? undefined : calendarEditRevision(entry.id, entry),
    }));
  async function privateNotesOnly() {
    const peers = [a, b, c];
    assert.equal(await db.calendarEntry.count({ where: { userId: { in: peers } } }), 0);
    assert.equal(await db.notificationOutbox.count({ where: { recipientId: { in: ids } } }), 0);
    assert.equal(await db.message.count({ where: { connection: { userAId: userId } } }), 0);
    assert.equal(await db.timePollInvitation.count({ where: { userId: { in: ids } } }), 0);
    assert.equal(await db.invitation.count({ where: { receiverId: { in: ids } } }), 0);
  }
  return {
    db, rows, edit, remove, userId, a, b, c, end, repeatUntil, privateNotesOnly, CalendarSeriesConflict,
    InvalidCalendarCompanionsError,
  };
}

for (const scope of ["future", "all"] as const) {
  for (const changeStart of [false, true]) {
    test("UC07.9 " + scope + " honors the selected independent " + (changeStart ? "start and end" : "end only"), safe, async t => {
      const { db, rows, edit, userId, b, privateNotesOnly } = await fixture(t);
      const [, second, third] = await rows();
      const original = "2027-03-29T10:00:00.000Z";
      await edit(second, "this", { startAt: original, endAt: "2027-03-29T11:30:00Z", withUserIds: [b] });
      await edit(third, "this", { startAt: "2027-04-05T13:00:00Z", endAt: "2027-04-05T15:00:00Z" });
      const receipt = await db.calendarRecurrenceReminderReceipt.create({ data: {
        userId, recurrenceMasterId: second.seriesMasterId!, originalStartAt: second.startAt,
        sentAt: new Date("2027-03-29T09:45:00Z"),
      } });
      const startAt = changeStart ? "2027-03-29T11:00:00.000Z" : original;
      const endAt = "2027-03-29T12:45:00.000Z";
      await edit((await rows())[1], scope, { startAt, endAt });
      const result = await rows();
      assert.deepEqual(result.map(people), [["Ada"], ["Ben"], ["Ada"], ["Ada"], ["Ada"]]);
      assert.equal(result[1].startAt.toISOString(), startAt);
      assert.equal(result[1].endAt.toISOString(), endAt);
      assert.equal(result[2].startAt.toISOString(), "2027-04-05T13:00:00.000Z");
      assert.equal(result[2].endAt.toISOString(), "2027-04-05T15:00:00.000Z");
      const claim = await db.calendarRecurrenceReminderReceipt.findUnique({ where: { id: receipt.id } });
      if (changeStart) assert.equal(claim, null);
      else assert.equal(claim?.recurrenceMasterId, result[1].seriesMasterId);
      await privateNotesOnly();
    });
  }

  test("UC07.9 " + scope + " applies an explicit companion edit to the selected exception only where intended", safe, async t => {
    const { rows, edit, remove, b, c, end, privateNotesOnly } = await fixture(t);
    const [, second, third, fourth] = await rows();
    const moved = "2027-04-03T11:00:00.000Z";
    await edit(second, "this", {
      title: "Lab", location: "B", note: "Keep me", withUserIds: [b], startAt: moved, endAt: end(moved),
    });
    await edit(third, "this", { title: "Other", location: "C", withUserIds: [b] });
    await remove(fourth, "this");
    const selected = (await rows())[1];
    assert.equal(selected.startAt.toISOString(), moved);
    await edit(selected, scope, { withUserIds: [c], title: "Revised" });
    const result = await rows();
    assert.deepEqual(result.map(row => [row.startAt.toISOString(), people(row), row.title, row.location, row.note]), [
      ["2027-03-22T09:00:00.000Z", [scope === "all" ? "Cam" : "Ada"], scope === "all" ? "Revised" : "Lessons", "A", null],
      [moved, ["Cam"], "Revised", "B", "Keep me"],
      ["2027-04-05T08:00:00.000Z", ["Ben"], "Other", "C", null],
      ["2027-04-19T08:00:00.000Z", ["Cam"], "Revised", "A", null],
    ]);
    await privateNotesOnly();
  });

  test("UC07.9 cancelled occurrence cannot become a stale " + scope + " delete handle", safe, async t => {
    const { rows, remove } = await fixture(t);
    const original = await rows();
    await remove(original[1], "this");
    assert.ok(await remove(original[1], "this", true));
    assert.equal(await remove(original[1], scope, true), null);
    assert.deepEqual((await rows()).map(row => row.id), original.filter((_, i) => i !== 1).map(row => row.id));
  });
}

test("UC07.9 name-only notes survive a single edit, series rename and future split across the autumn clock change", safe, async t => {
  const { db, rows, edit, privateNotesOnly } = await fixture(t, true);
  const [first] = await rows();
  await db.calendarEntryCompanion.create({ data: { calendarEntryId: first.seriesMasterId!, displayName: "Local guest" } });
  const names = ["Ada", "Local guest"];
  await edit((await rows())[1], "this", { location: "Breakout" });
  assert.deepEqual((await rows()).map(people), Array(5).fill(names));
  await edit((await rows())[0], "all", { title: "New workshop" });
  assert.deepEqual((await rows()).map(people), Array(5).fill(names));
  await edit((await rows())[1], "future", { title: "December prep" });
  const result = await rows();
  assert.deepEqual(result.map(people), Array(5).fill(names));
  assert.deepEqual(result.map(entry => entry.startAt.getUTCHours()), [8, 9, 9, 9, 9]);
  assert.deepEqual(result.map(entry => entry.location), ["A", "Breakout", "A", "A", "A"]);
  await privateNotesOnly();
});

test("UC07.9 extending after a future delete still excludes an individually cancelled day", safe, async t => {
  const { rows, remove, edit, repeatUntil } = await fixture(t);
  const original = await rows();
  await remove(original[3], "this");
  await remove(original[2], "future");
  const shortened = await rows();
  assert.deepEqual(shortened.map(row => row.id), original.slice(0, 2).map(row => row.id));
  await edit(shortened[0], "all", { repeatUntil });
  assert.deepEqual((await rows()).map(row => row.id), original.filter((_, i) => i !== 3).map(row => row.id));
});

test("UC07.9 clearing linked contacts preserves a name-only note on just one exception", safe, async t => {
  const { db, rows, edit, privateNotesOnly } = await fixture(t);
  const [first, second] = await rows();
  await edit(second, "this", { location: "Annex" });
  const override = await db.calendarEntry.findFirstOrThrow({ where: {
    recurrenceMasterId: first.seriesMasterId!, recurrenceOriginalStartAt: second.startAt,
  } });
  await db.calendarEntryCompanion.create({ data: { calendarEntryId: override.id, displayName: "Local guest" } });
  await edit(first, "all", { withUserIds: [] });
  assert.deepEqual((await rows()).map(people), [[], ["Local guest"], [], [], []]);
  await privateNotesOnly();
});

for (const autumn of [false, true]) {
  test("UC07.9 whole series moves by Berlin calendar days across " + (autumn ? "autumn" : "spring") + " DST", safe, async t => {
    const { rows, edit, end, privateNotesOnly } = await fixture(t, autumn);
    // Monday at 10:00 after the transition -> Friday at 10:00 before it.
    // Three civil days can be 71 or 73 elapsed hours, never a new 09:00/11:00.
    const target = autumn ? "2027-10-29T08:00:00.000Z" : "2027-03-26T09:00:00.000Z";
    await edit((await rows())[1], "all", { startAt: target, endAt: end(target) });
    const result = await rows();
    assert.deepEqual(result.map(row => row.startAt.toISOString()), autumn ? [
      "2027-10-22T08:00:00.000Z", target, "2027-11-05T09:00:00.000Z", "2027-11-12T09:00:00.000Z", "2027-11-19T09:00:00.000Z",
    ] : [
      "2027-03-19T09:00:00.000Z", target, "2027-04-02T08:00:00.000Z", "2027-04-09T08:00:00.000Z", "2027-04-16T08:00:00.000Z",
    ]);
    assert.ok(result.every(row => +row.endAt - +row.startAt === 3_600_000));
    assert.deepEqual(result.map(people), Array(5).fill(["Ada"]));
    await privateNotesOnly();
  });

  test("UC07.9 an inferred anchor in the Berlin " + (autumn ? "fold" : "gap") + " cannot be silently shifted", safe, async t => {
    const { rows, edit, end, CalendarSeriesConflict } = await fixture(t, autumn);
    const original = await rows();
    const target = autumn ? "2027-11-07T01:30:00.000Z" : "2027-04-04T00:30:00.000Z";
    await assert.rejects(edit(original[1], "all", { startAt: target, endAt: end(target) }), CalendarSeriesConflict);
    assert.deepEqual((await rows()).map(row => row.startAt), original.map(row => row.startAt));
  });
}

test("UC07.9 an explicitly selected autumn fold instant on the first date stays exact", safe, async t => {
  const { rows, edit, end } = await fixture(t, true);
  for (const target of ["2027-10-31T00:30:19.825Z", "2027-10-31T01:30:19.825Z"]) {
    await edit((await rows())[0], "all", { startAt: target, endAt: end(target) });
    const [first] = await rows();
    assert.equal(first.startAt.toISOString(), target);
    assert.equal(first.endAt.toISOString(), end(target));
  }
});

test("UC07.9 moving a selected exception onto another generated date cannot duplicate it", safe, async t => {
  const { rows, edit, end, CalendarSeriesConflict, b } = await fixture(t);
  const moved = "2027-03-29T10:00:00.000Z";
  await edit((await rows())[1], "this", { startAt: moved, endAt: end(moved), withUserIds: [b] });
  const before = await rows();
  const next = "2027-04-05T11:00:00.000Z";
  await assert.rejects(edit(before[1], "all", { startAt: next, endAt: end(next) }), CalendarSeriesConflict);
  assert.deepEqual((await rows()).map(row => [row.startAt, people(row)]), before.map(row => [row.startAt, people(row)]));
});

for (const scope of ["this", "future", "all"] as const) {
  test("UC07.9 " + scope + " delete rejects an obsolete companion snapshot and accepts a fresh one", safe, async t => {
    const { rows, edit, remove, b, CalendarSeriesConflict, privateNotesOnly } = await fixture(t);
    const original = await rows();
    await edit(original[1], "this", { withUserIds: [b] });
    await assert.rejects(remove(original[1], scope), (error: unknown) =>
      error instanceof CalendarSeriesConflict && error.stale);
    const current = await rows();
    assert.deepEqual(current.map(people), [["Ada"], ["Ben"], ["Ada"], ["Ada"], ["Ada"]]);
    assert.ok(await remove(current[1], scope));
    const expected = scope === "all" ? [] : scope === "future" ? [current[0]] : current.filter((_, i) => i !== 1);
    assert.deepEqual((await rows()).map(row => row.id), expected.map(row => row.id));
    await privateNotesOnly();
  });
}

for (const kind of ["one-off", "series"] as const) {
  test("UC07.9 " + kind + " fresh edits preserve an ended connection, allow removal but not re-adding", safe, async t => {
    const {
      db, userId, a, rows, edit, remove, privateNotesOnly, CalendarSeriesConflict, InvalidCalendarCompanionsError,
    } = await fixture(t);
    const [first] = await rows();
    const id = first.seriesMasterId!;
    if (kind === "one-off") {
      await db.calendarEntry.update({ where: { id }, data: {
        isRecurrenceMaster: false, recurrenceGroupId: null, repeatRule: "NONE", repeatUntil: null,
      } });
    }
    await db.calendarEntryCompanion.create({ data: { calendarEntryId: id, displayName: "Local guest" } });
    await db.connection.updateMany({ where: { userAId: userId, userBId: a }, data: { status: "ENDED" } });
    const [before] = await rows();
    await edit(before, "all", { title: "Just renamed" });
    const [renamed] = await rows();
    assert.equal(renamed.title, "Just renamed");
    assert.deepEqual(people(renamed), ["Ada", "Local guest"]);
    await assert.rejects(remove(before, "all"), (error: unknown) =>
      error instanceof CalendarSeriesConflict && error.stale);
    await edit(renamed, "this", { location: "B" });
    assert.deepEqual(people((await rows())[0]), ["Ada", "Local guest"]);
    await edit((await rows())[0], "all", { withUserIds: [] });
    const cleared = await rows();
    assert.deepEqual(cleared.map(people), Array(kind === "series" ? 5 : 1).fill(["Local guest"]));
    await assert.rejects(edit(cleared[0], "this", { withUserIds: [a] }), InvalidCalendarCompanionsError);
    assert.deepEqual((await rows()).map(people), cleared.map(people));
    await privateNotesOnly();
  });
}
