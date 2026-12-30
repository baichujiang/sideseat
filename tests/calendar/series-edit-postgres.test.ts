import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { PrismaClient } from "@prisma/client";
import { calendarOccurrenceId } from "../../lib/calendar/calendar-occurrence-id";
import { loadCalendarEntryOccurrences } from "../../lib/calendar/load-calendar-entry-occurrences";
import { calendarEditRevision } from "../../lib/calendar/calendar-edit-revision";
import { calendarEventSchema, type CalendarEventInput } from "../../lib/validators/calendar";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function (request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
    : original.call(this, request, ...args);
};
const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
const isolated = url && ["localhost", "127.0.0.1"].includes(url.hostname) &&
  url.pathname.endsWith("_test") && [...url.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k));

test("calendar edits respect original dates, independent fields, cancellations and reminders", {
  skip: !isolated && "requires an isolated local test database",
}, async t => {
  const { CalendarSeriesConflict, updateCalendarEventForUser, deleteCalendarEventForUser } =
    await import("../../lib/api/v1/calendar-event-service");
  const db = new PrismaClient();
  const { id: userId } = await db.user.create({
    data: { username: "test_series_" + randomUUID().slice(0, 8), hashedPassword: "isolated" },
  });
  t.after(async () => {
    await db.user.delete({ where: { id: userId } });
    await db.$disconnect();
  });
  const start = (week: number, hour = 11) => new Date(Date.UTC(2027, 0, 4 + 7 * (week - 1), hour));
  const until = start(4, 17);
  const event = await db.calendarEntry.create({ data: {
    userId, title: "Training", location: "A", isRecurrenceMaster: true, repeatRule: "WEEKLY",
    repeatUntil: until, startAt: start(1), endAt: start(1, 12), recurrenceGroupId: randomUUID(),
  } });
  const edit = (week: number, scope: "this" | "all" | "future", changes: Partial<CalendarEventInput> = {},
    editRevision?: string) =>
    db.$transaction(tx => updateCalendarEventForUser(tx, {
      userId, eventId: calendarOccurrenceId(event.id, start(week)), scope, editRevision,
      values: { title: "Training", location: "A", repeat: "WEEKLY", repeatUntil: until.toISOString(),
        startAt: start(week).toISOString(), endAt: start(week, 12).toISOString(), withUserIds: [], ...changes },
    }));
  const rows = async () => (await loadCalendarEntryOccurrences(db, {
    userId, windowStart: start(1, 0), windowEnd: start(5),
  })).sort((a, b) => +a.startAt - +b.startAt).map(row => [row.title, row.location, row.startAt.toISOString()]);
  await db.$transaction(tx => deleteCalendarEventForUser(tx, {
    userId, eventId: calendarOccurrenceId(event.id, start(2)), scope: "this",
  }));
  const moved = { startAt: start(3, 13).toISOString(), endAt: start(3, 14).toISOString() };
  await edit(3, "this", { location: "B", ...moved });
  await edit(4, "this", { title: "Independent" });
  const receipt = await db.calendarRecurrenceReminderReceipt.create({
    data: { userId, recurrenceMasterId: event.id, originalStartAt: start(4) },
  });
  const assertSeries = async (title: string) => assert.deepEqual(await rows(), [
    [title, "A", start(1).toISOString()], [title, "B", start(3, 13).toISOString()],
    ["Independent", "A", start(4).toISOString()],
  ]);
  await t.test("a stale single-event edit cannot undo a cancellation", async () => {
    assert.equal(await edit(2, "this", { title: "Stale edit" }), null);
    await assertSeries("Training");
  });
  await t.test("rename from the unmodified first week does not resurrect week two", async () => {
    await edit(1, "all", { title: "New" });
    await assertSeries("New");
  });
  await t.test("rename from the shifted week never changes the anchor or promotes its venue", async () => {
    await edit(3, "all", { title: "Retitled", location: "B", ...moved });
    await assertSeries("Retitled");
  });
  await t.test("R7: a stale ordinary edit from the calendar or search cannot move a series", async () => {
    const { loadHomeSchedulePayload } = await import("../../lib/home/load-home-schedule-payload");
    const { searchCalendarEntriesForUser } = await import("../../lib/api/v1/calendar-search-service");
    async function readRevision() {
      const { studyEntries } = await loadHomeSchedulePayload({
        prisma: db, userId, windowStart: start(3, 0), windowEnd: start(3, 23),
      });
      const [hit] = await searchCalendarEntriesForUser(db, { userId, query: "Retitled", now: start(3, 13) });
      assert.equal(hit.id, calendarOccurrenceId(event.id, start(3)));
      assert.match(hit.editRevision, /^[a-f0-9]{64}$/);
      assert.equal(studyEntries[0].editRevision, hit.editRevision);
      return hit.editRevision;
    }
    const old = await readRevision();
    const changes = { title: "Retitled", location: "B", ...moved };
    const otherDevice = { ...changes, startAt: start(3, 14).toISOString(), endAt: start(3, 15).toISOString() };
    await edit(3, "this", otherDevice, old);
    const fresh = await readRevision();
    assert.notEqual(fresh, old);
    const stale = (issue: unknown) => issue instanceof CalendarSeriesConflict && issue.stale && !issue.review;
    for (const scope of ["all", "future", "this"] as const) {
      await assert.rejects(edit(3, scope, { ...changes, title: "Stale" }, old), stale);
    }
    await assert.rejects(edit(3, "all", { ...changes, title: "Legacy draft" }), stale);
    assert.deepEqual(await rows(), [
      ["Retitled", "A", start(1).toISOString()], ["Retitled", "B", start(3, 14).toISOString()],
      ["Independent", "A", start(4).toISOString()],
    ]);
    // A changed non-time field also invalidates the displayed baseline.
    await edit(3, "this", { ...otherDevice, location: "C" }, fresh);
    await assert.rejects(edit(3, "all", { ...otherDevice, title: "Stale venue" }, fresh), stale);
    // The competing editor can also have returned the override to its
    // original hour. A legacy draft at 13:00 must not move the group then.
    await edit(3, "this", { title: "Retitled", location: "B" }, await readRevision());
    await assert.rejects(edit(3, "future", changes), stale);
    await edit(3, "this", changes, await readRevision());
    await edit(3, "all", changes, await readRevision());
    await assertSeries("Retitled");
  });
  await t.test("unmappable changes roll back the entire request", async () => {
    await assert.rejects(edit(1, "all", { repeat: "NONE", repeatUntil: "" }), CalendarSeriesConflict);
    await assertSeries("Retitled");
  });
  await t.test("legacy materialized rows keep missing days, a private location and receipt", async () => {
    const recurrenceGroupId = randomUUID();
    const [anchor] = await Promise.all([1, 3, 4].map(week =>
      db.calendarEntry.create({ data: {
        userId, title: "Old class", location: week === 3 ? "Lab" : "Hall",
        repeatRule: "WEEKLY", repeatUntil: until, startAt: start(week, 8), endAt: start(week, 9),
        recurrenceGroupId, reminder15mSentAt: week === 4 ? start(4, 7) : null,
      } })));
    await db.$transaction(tx => updateCalendarEventForUser(tx, {
      userId, eventId: anchor.id, scope: "all",
      values: { title: "Renamed class", location: "Hall", repeat: "WEEKLY", repeatUntil: until.toISOString(),
        startAt: start(1, 8).toISOString(), endAt: start(1, 9).toISOString(), withUserIds: [] },
    }));
    const filter = { recurrenceMasterId: anchor.id };
    assert.deepEqual((await db.calendarEntry.findMany({ where: filter })).map(r => [r.title, r.location]),
      [["Renamed class", "Lab"]]);
    assert.equal(await db.calendarRecurrenceCancellation.count({ where: filter }), 1);
    assert.equal(await db.calendarRecurrenceReminderReceipt.count({ where: filter }), 1);
    await db.calendarEntry.delete({ where: { id: anchor.id } });
  });

  await t.test("ambiguous legacy timestamps prevent a destructive delete", async () => {
    const recurrenceGroupId = randomUUID();
    const [anchor] = await Promise.all([1, 2].map(week =>
      db.calendarEntry.create({ data: {
        userId, title: "Legacy group", repeatRule: "WEEKLY", repeatUntil: until,
        startAt: start(week, 8 + week), endAt: start(week, 9 + week), recurrenceGroupId,
      } })));
    await assert.rejects(db.$transaction(tx => deleteCalendarEventForUser(tx, {
      userId, eventId: anchor.id, scope: "future",
    })), CalendarSeriesConflict);
    assert.equal(await db.calendarEntry.count({ where: { recurrenceGroupId } }), 2);
    await db.calendarEntry.deleteMany({ where: { recurrenceGroupId } });
  });

  await t.test("future scope transfers independent changes and sent reminders", async () => {
    const tail = await edit(3, "future", { title: "Tail", location: "B", ...moved });
    assert.ok(tail && tail.id !== event.id);
    assert.deepEqual(await rows(), [
      ["Retitled", "A", start(1).toISOString()], ["Tail", "B", start(3, 13).toISOString()],
      ["Independent", "A", start(4).toISOString()],
    ]);
    const transferred = await db.calendarRecurrenceReminderReceipt.findUniqueOrThrow({ where: { id: receipt.id } });
    assert.equal(transferred.recurrenceMasterId, tail.id);
  });

  for (const scope of ["all", "future"] as const) {
    await t.test(scope + " review binds the snapshot; confirmed detach keeps one-offs and suppresses cancelled dates", async () => {
      const firstWeek = scope === "all" ? 6 : 12;
      const cut = firstWeek + (scope === "future" ? 1 : 0);
      // The future split crosses the March 2027 DST change in Berlin.
      const firstHourUTC = scope === "future" ? 12 : 11;
      const old = await db.calendarEntry.create({ data: {
        userId, title: "Course", location: "Hall", isRecurrenceMaster: true, repeatRule: "WEEKLY",
        repeatUntil: start(cut + 2, 17), startAt: start(firstWeek, firstHourUTC), endAt: start(firstWeek, firstHourUTC + 1),
        recurrenceGroupId: randomUUID(),
      } });
      await db.calendarRecurrenceCancellation.create({ data: {
        recurrenceMasterId: old.id, userId, originalStartAt: start(cut + 1),
      } });
      const special = await db.calendarEntry.create({ data: {
        userId, title: "Lab", location: "C", note: "Keep me", recurrenceMasterId: old.id,
        recurrenceOriginalStartAt: start(cut + 2), startAt: start(cut + 2, 13), endAt: start(cut + 2, 14),
        companions: { create: [{ displayName: "Local guest" }] },
      } });
      const originalStartAt = start(cut + 2);
      const sentAt = start(cut + 2, 12);
      await db.calendarRecurrenceReminderReceipt.create({ data: {
        recurrenceMasterId: old.id, userId, originalStartAt, sentAt,
      } });
      const values: CalendarEventInput = {
        title: "Course", location: "Hall", startAt: start(cut).toISOString(), endAt: start(cut, 12).toISOString(),
        repeat: scope === "all" ? "NONE" : "WEEKLY",
        repeatUntil: scope === "all" ? "" : start(cut, 18).toISOString(), withUserIds: [],
      };
      const save = (revision?: string) => db.$transaction(tx => updateCalendarEventForUser(tx, {
        userId, scope, eventId: calendarOccurrenceId(old.id, start(cut)), values,
        exceptions: revision ? { mode: "detach", revision } : { mode: "review" },
      }));
      async function review() {
        try {
          await save();
          assert.fail("the review should not write");
        } catch (issue) {
          assert.ok(issue instanceof CalendarSeriesConflict && issue.review);
          assert.deepEqual(issue.review.separate, [originalStartAt.toISOString().slice(0, 10)]);
          assert.deepEqual(issue.review.cancelled, [start(cut + 1).toISOString().slice(0, 10)]);
          assert.match(issue.review.revision, /^[a-f0-9]{64}$/);
          return issue.review.revision;
        }
      }
      const stale = await review();
      await db.calendarEntry.update({ where: { id: special.id }, data: { note: "Newer edit" } });
      await assert.rejects(save(stale), issue =>
        issue instanceof CalendarSeriesConflict && issue.stale && !issue.review);
      assert.equal((await db.calendarEntry.findUniqueOrThrow({ where: { id: special.id } })).recurrenceMasterId, old.id);
      const result = await save(await review());
      assert.ok(result);
      const detached = await db.calendarEntry.findUniqueOrThrow({
        where: { id: special.id }, include: { companions: true },
      });
      assert.equal(detached.recurrenceMasterId, null);
      assert.equal(detached.recurrenceOriginalStartAt, null);
      assert.equal(detached.repeatRule, "NONE");
      assert.deepEqual(detached.startAt, start(cut + 2, 13));
      assert.equal(detached.title, "Lab");
      assert.equal(detached.note, "Newer edit");
      assert.equal(detached.location, "C");
      assert.equal(detached.companions[0].displayName, "Local guest");
      assert.deepEqual(detached.reminder15mSentAt, sentAt);
      await db.$transaction(tx => updateCalendarEventForUser(tx, {
        userId, scope: "this", eventId: special.id, values: {
          title: "Updated lab", location: "C", note: "Newer edit", withUserIds: [],
          startAt: detached.startAt.toISOString(), endAt: detached.endAt.toISOString(), repeat: "NONE",
        },
      }));
      assert.deepEqual((await db.calendarEntry.findUniqueOrThrow({ where: { id: special.id } })).reminder15mSentAt, sentAt);
      assert.equal(await db.calendarRecurrenceCancellation.count({ where: { recurrenceMasterId: result.id } }), 2);
      // Expanding the previously shortened rule (or restarting the stopped one)
      // at a new time must produce neither a cancelled nor a duplicate date.
      await db.$transaction(tx => updateCalendarEventForUser(tx, {
        userId, scope: "all", eventId: result.id, values: {
          ...values, startAt: start(cut, 10).toISOString(), endAt: start(cut).toISOString(),
          repeat: "WEEKLY", repeatUntil: start(cut + 2, 17).toISOString(),
        },
      }));
      const after = await loadCalendarEntryOccurrences(db, {
        userId, windowStart: start(firstWeek, 0), windowEnd: start(cut + 3, 0),
      });
      assert.deepEqual(after.sort((a, b) => +a.startAt - +b.startAt).map(row => row.startAt), [
        ...(scope === "future" ? [start(firstWeek, firstHourUTC)] : []), start(cut, 10), start(cut + 2, 13),
      ]);
    });
  }
});

async function reminderFixture(t: TestContext) {
  const { default: webpush } = await import("web-push");
  const provider = t.mock.method(webpush, "sendNotification", async () => {});
  const { runCalendarReminderCron } = await import("../../lib/push/calendar-reminder-cron");
  const db = new PrismaClient();
  const globalDb = globalThis as { prisma?: unknown };
  const old = globalDb.prisma;
  const ids = [randomUUID(), randomUUID()];
  const [userId, peerID] = ids;
  t.after(async () => {
    globalDb.prisma = old;
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  await db.user.createMany({
    data: ids.map(id => ({ id, username: "test_move_" + id.slice(0, 8), hashedPassword: "isolated" })),
  });
  // Restrict both the owner scan and expiry sweep to these fixtures. Neither
  // account has subscriptions and the transport is stubbed as a second guard.
  const owner = { userId: { in: ids } };
  // The loader reads both lists in parallel. Interleave a real transaction
  // only once both old results are in memory, before the loader returns them.
  let pendingEdit: (() => Promise<void>) | undefined;
  const beforeFirstClaim = (edit: () => Promise<void>) => { pendingEdit = edit; };
  const captured = new Set<"overrides" | "cancellations">();
  async function afterRead(kind: "overrides" | "cancellations") {
    if (!pendingEdit) return;
    captured.add(kind);
    if (captured.size !== 2) return;
    const edit = pendingEdit;
    pendingEdit = undefined;
    await edit();
  }
  globalDb.prisma = db.$extends({ query: {
    calendarEntry: { async findMany({ args, query }) {
      const rows = await query({ ...args, where: { AND: [args.where ?? {}, owner] } });
      if (args.where?.userId === userId && args.where.recurrenceMasterId != null) await afterRead("overrides");
      return rows;
    } },
    calendarRecurrenceCancellation: { async findMany({ args, query }) {
      const rows = await query(args);
      if (args.where?.userId === userId) await afterRead("cancellations");
      return rows;
    } },
    calendarRecurrenceReminderReceipt: { deleteMany({ args, query }) {
      return query({ ...args, where: { AND: [args.where ?? {}, owner] } });
    } },
  } });

  const hour = 3600000;
  const day = 24 * hour;
  const first = new Date("2027-04-05T10:00:00+02:00");
  const until = new Date("2027-05-01T00:00:00+02:00");
  const series = (id: string) => db.calendarEntry.create({ data: {
    userId: id, title: "Seminar", location: "A", isRecurrenceMaster: true, repeatRule: "WEEKLY",
    repeatUntil: until, startAt: first, endAt: new Date(+first + hour), recurrenceGroupId: randomUUID(),
  } });
  const master = await series(userId);
  const peer = await series(peerID);
  const around = (when: Date, id = userId, lead = 360000, tail = 360001) =>
    loadCalendarEntryOccurrences(db, {
      userId: id, windowStart: new Date(+when - lead), windowEnd: new Date(+when + tail),
    });
  return { db, master, peer, first, until, hour, day, userId, peerID, owner, around, provider,
    runCalendarReminderCron, beforeFirstClaim };
}

test("UC07.9 moved exceptions outside the series still load and claim only their new reminder", {
  skip: !isolated && "requires an isolated local test database",
}, async t => {
  const { updateCalendarEventForUser, deleteCalendarEventForUser } =
    await import("../../lib/api/v1/calendar-event-service");
  const { db, master, peer, first, until, hour, day, userId, peerID, owner, around, provider, runCalendarReminderCron } =
    await reminderFixture(t);
  const change = async (original: Date, destination: Date, scope: "this" | "all") => {
    const [event] = await around(original);
    assert.ok(event);
    const values = calendarEventSchema.parse({
      title: scope === "all" ? "Renamed" : "Seminar", location: scope === "all" ? "A" : "B",
      startAt: destination.toISOString(), endAt: new Date(+destination + hour).toISOString(),
      repeat: "WEEKLY", repeatUntil: destination < until ? until.toISOString() : "",
    });
    const result = await db.$transaction(tx => updateCalendarEventForUser(tx, {
      userId, eventId: event.id, values, scope, editRevision: calendarEditRevision(event.id, event),
    }));
    assert.ok(result);
  };
  const cases = [
    { original: first, destination: new Date("2027-02-01T10:00:00+01:00") },
    { original: new Date(+first + 21 * day), destination: new Date("2027-07-26T10:00:00+02:00") },
  ];
  for (const { original, destination } of cases) await change(original, destination, "this");
  const second = new Date(+first + 7 * day);
  await change(second, second, "all");

  for (const { original, destination } of cases) {
    const eventId = calendarOccurrenceId(master.id, original);
    await t.test("the destination window contains exactly the renamed exception on " + destination.toISOString(), async () => {
      assert.deepEqual(await around(original), []);
      for (const events of [await around(destination), await around(destination, userId, 14 * day, 45 * day)]) {
        assert.deepEqual(events.map(e => [e.id, e.title, e.location, e.startAt, e.originalStartAt]),
          [[eventId, "Renamed", "B", destination, original]]);
      }
      assert.deepEqual(await around(destination, peerID), []);
      assert.deepEqual((await around(original, peerID)).map(e => [e.seriesMasterId, e.title]), [[peer.id, "Seminar"]]);
    });
    await t.test("the reminder is claimed once at " + destination.toISOString(), async () => {
      const now = new Date(+destination - 15 * 60000);
      assert.equal((await runCalendarReminderCron(now)).claimed, 1);
      assert.equal((await runCalendarReminderCron(now)).claimed, 0);
      const receipts = await db.calendarRecurrenceReminderReceipt.findMany({ where: owner });
      assert.deepEqual(receipts.map(r => [r.userId, r.recurrenceMasterId, r.originalStartAt]),
        [[userId, master.id, original]]);
    });
    await t.test("cancelling only this date hides both ends of the move " + destination.toISOString(), async () => {
      await db.$transaction(tx => deleteCalendarEventForUser(tx, { userId, eventId, scope: "this" }));
      assert.deepEqual(await around(destination), []);
      assert.deepEqual(await around(original), []);
      assert.equal((await runCalendarReminderCron(new Date(+destination - 15 * 60000))).claimed, 0);
      assert.equal((await around(second))[0]?.title, "Renamed");
      assert.equal((await around(original, peerID))[0]?.title, "Seminar");
    });
  }
  assert.equal(provider.mock.calls.length, 0);
});

test("UC07.9 postponing one occurrence re-arms only its own previously claimed reminder", {
  skip: !isolated && "requires an isolated local test database",
}, async t => {
  const { updateCalendarEventForUser } = await import("../../lib/api/v1/calendar-event-service");
  const { db, master, peer, first, until, hour, day, userId, owner, around, provider, runCalendarReminderCron } =
    await reminderFixture(t);
  const reminder = (start: Date, minutesBefore: number) =>
    runCalendarReminderCron(new Date(+start - minutesBefore * 60000)).then(result => result.claimed);
  const receipt = (id: string, original: Date) => db.calendarRecurrenceReminderReceipt.findUnique({
    where: { recurrenceMasterId_originalStartAt: { recurrenceMasterId: id, originalStartAt: original } },
  });
  const edit = async (original: Date, current: Date, start: Date, title = "Seminar", location = "A",
    scope: "this" | "all" = "this") => {
    const eventId = calendarOccurrenceId(master.id, original);
    const event = (await around(current)).find(row => row.id === eventId);
    assert.ok(event);
    const values = calendarEventSchema.parse({
      title, location, repeat: "WEEKLY", repeatUntil: until.toISOString(),
      startAt: start.toISOString(), endAt: new Date(+start + hour).toISOString(),
    });
    const result = await db.$transaction(tx => updateCalendarEventForUser(tx, {
      userId, eventId, values, scope, editRevision: calendarEditRevision(eventId, event),
    }));
    assert.ok(result);
  };

  // Another date in the same series and another owner at the same time
  // both have claims within the same 24-hour deduplication window.
  const second = new Date(+first + 7 * day);
  const third = new Date(+first + 14 * day);
  const earlier = new Date(+first - 2 * hour);
  await edit(second, second, earlier);
  assert.equal(await reminder(earlier, 15), 1);
  assert.equal(await reminder(first, 15), 2);
  assert.equal(await reminder(first, 14), 0);
  const neighbor = await receipt(master.id, second);
  const otherOwner = await receipt(peer.id, first);
  assert.ok(neighbor && otherOwner);

  let current = first;
  for (const [kind, offset] of [["generated date", 3], ["already moved exception", 6]] as const) {
    await t.test(kind + " gets a new reminder only when the start changes", async () => {
      const previous = await receipt(master.id, first);
      assert.ok(previous);
      const later = new Date(+first + offset * hour);
      await edit(first, current, later);
      current = later;
      const early = await reminder(later, 30);
      const due = await reminder(later, 15);
      const next = await receipt(master.id, first);
      await edit(first, later, later, "Lab");
      await edit(first, later, later, "Lab", "B");
      await edit(first, later, later, "Lab", "B");
      await edit(third, third, third, "Renamed series", "A", "all");
      const repeated = await reminder(later, 14);

      assert.deepEqual({ early, due, repeated }, { early: 0, due: 1, repeated: 0 });
      assert.ok(next && next.id !== previous.id);
      assert.equal(+next.sentAt, +later - 15 * 60000);
      assert.deepEqual(await receipt(master.id, first), next);
      assert.deepEqual(await receipt(master.id, second), neighbor);
      assert.deepEqual(await receipt(peer.id, first), otherOwner);
      assert.equal(await db.calendarRecurrenceReminderReceipt.count({ where: owner }), 3);
    });
  }
  assert.equal(provider.mock.calls.length, 0);
});

for (const action of ["postpone", "cancel"] as const) {
  test("UC07.9 browser reminder skips a stale occurrence when the user edits before claim (" + action + ")", {
    skip: !isolated && "requires an isolated local test database",
  }, async t => {
    const { updateCalendarEventForUser, deleteCalendarEventForUser } =
      await import("../../lib/api/v1/calendar-event-service");
    const { db, master, peer, first, until, hour, userId, owner, around, provider, runCalendarReminderCron,
      beforeFirstClaim } = await reminderFixture(t);
    // Keep the other calendar outside both reminder windows.
    await db.calendarEntry.update({ where: { id: peer.id }, data: {
      startAt: new Date(+first + 5 * hour), endAt: new Date(+first + 6 * hour),
    } });
    const [event] = await around(first);
    assert.ok(event);
    const eventId = calendarOccurrenceId(master.id, first);
    const later = new Date(+first + 3 * hour);
    let commits = 0;
    beforeFirstClaim(async () => {
      if (action === "cancel") {
        assert.ok(await db.$transaction(tx => deleteCalendarEventForUser(tx, { userId, eventId, scope: "this" })));
      } else {
        const values = calendarEventSchema.parse({
          title: "Seminar", location: "A", repeat: "WEEKLY", repeatUntil: until.toISOString(),
          startAt: later.toISOString(), endAt: new Date(+later + hour).toISOString(),
        });
        assert.ok(await db.$transaction(tx => updateCalendarEventForUser(tx, {
          userId, eventId, values, scope: "this", editRevision: calendarEditRevision(eventId, event),
        })));
      }
      commits += 1;
    });

    const due = new Date(+later - 15 * 60000);
    const original = await runCalendarReminderCron(new Date(+first - 15 * 60000));
    assert.equal(commits, 1);
    const stale = await db.calendarRecurrenceReminderReceipt.count({ where: owner });
    // Two workers can both have an empty receipt lookup. Only one can claim
    // this occurrence after the new time is due.
    const next = await Promise.all([runCalendarReminderCron(due), runCalendarReminderCron(due)]);
    const repeat = await runCalendarReminderCron(new Date(+due + 60000));
    assert.deepEqual({ original: original.claimed, stale, next: next.map(result => result.claimed).sort(), repeat: repeat.claimed },
      { original: 0, stale: 0, next: action === "postpone" ? [0, 1] : [0, 0], repeat: 0 });
    const receipts = await db.calendarRecurrenceReminderReceipt.findMany({ where: owner });
    assert.deepEqual(receipts.map(r => [r.userId, r.recurrenceMasterId, r.originalStartAt, r.sentAt]),
      action === "postpone" ? [[userId, master.id, first, due]] : []);
    assert.equal(provider.mock.calls.length, 0);
  });
}
