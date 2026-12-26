import assert from "node:assert/strict";
import test from "node:test";
import { buildApnsPayload } from "../../lib/push/apns-payload";
import { weeklyPlanReminder } from "../../lib/push/weekly-plan";
import { buildPollSlots } from "../../lib/time-polls/domain";
import { minuteLabel, weeklyPlanChange, weeklyWindow } from "../../lib/time-polls/weekly-plan";

const schedule = { timeZone: "Europe/Berlin", dates: ["2027-03-21"], startMinute: 600, endMinute: 660 };

test("the web link and APNs payload identify the source without sharing access", () => {
  const sourceId = "plan/id&other=1";
  const reminder = weeklyPlanReminder(sourceId, "2027-03-28");
  assert.match(reminder.collapseId, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(weeklyPlanReminder(sourceId, "2027-03-28").collapseId, reminder.collapseId);
  assert.notEqual(weeklyPlanReminder(sourceId, "2027-04-04").collapseId, reminder.collapseId);
  assert.equal(reminder.url, "/web/plans?sourceId=plan%2Fid%26other%3D1");
  assert.deepEqual(buildApnsPayload(reminder), {
    aps: {
      alert: { title: "Your weekly draft is ready", body: "Review it in Plans before sharing." },
      sound: "default", category: "PLAN_UPDATE",
    },
    url: reminder.url, kind: "weekly_plan_ready", sourceId,
  });
});

test("Berlin spring and autumn transitions retain wall-clock hours", () => {
  for (const [source, expected, iso] of [
    ["2027-03-21", "2027-03-28", "2027-03-28T08:00:00.000Z"],
    ["2027-10-24", "2027-10-31", "2027-10-31T09:00:00.000Z"],
  ]) {
    const next = weeklyWindow({ ...schedule, dates: [source] }, null, new Date(source));
    assert.deepEqual(next.dates, [expected]);
    assert.equal(next.startsAt.toISOString(), iso);
    const slots = buildPollSlots({ ...schedule, dates: next.dates });
    assert.equal(slots[0].start, iso);
    assert.equal(slots[0].label, "10:00");
    assert.equal(slots.length, 4);
  }
});

test("nonexistent local boundary skips the affected week, 24:00 remains next midnight", () => {
  const next = weeklyWindow({ ...schedule, startMinute: 150 }, null, new Date("2027-03-21T00:00:00Z"));
  assert.equal(next.occurrenceDate, "2027-04-04");
  const midnight = weeklyWindow({ ...schedule, endMinute: 1440 }, null, new Date("2027-03-21T00:00:00Z"));
  assert.equal(midnight.occurrenceDate, "2027-03-28");
  assert.equal(minuteLabel(1440), "24:00");
});

test("an old source advances to the next unstarted week, deduplicating repeated weekdays", () => {
  const range = { ...schedule, dates: ["2027-03-27", "2027-03-21", "2027-03-22", "2027-03-28"] };
  assert.deepEqual(weeklyWindow(range, null, new Date("2027-04-04T07:59:00Z")).dates,
    ["2027-04-04", "2027-04-05", "2027-04-10"]);
  assert.deepEqual(weeklyWindow(range, null, new Date("2027-04-04T08:00:00Z")).dates,
    ["2027-04-11", "2027-04-12", "2027-04-17"]);
});

test("weekly mutation accepts only the versioned occurrence, never an identity or entitlement", () => {
  const valid = { action: "CONFIRM", occurrenceDate: "2027-04-04" };
  assert(weeklyPlanChange.safeParse(valid).success);
  for (const extra of [{ userId: "other" }, { isPlus: true }, { occurrenceDate: "2027-02-31" }, { action: "SHARE" }]) {
    assert(!weeklyPlanChange.safeParse({ ...valid, ...extra }).success);
  }
});

test("a poll covering multiple weeks starts after its chosen event", () => {
  const next = weeklyWindow({ ...schedule, dates: ["2027-03-21", "2027-03-22", "2027-04-04"],
    chosenStart: new Date("2027-04-04T08:00:00Z") }, null, new Date("2027-03-19T00:00:00Z"));
  assert.deepEqual(next.dates, ["2027-04-11", "2027-04-12"]);
});
