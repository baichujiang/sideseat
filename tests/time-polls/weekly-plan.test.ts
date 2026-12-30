import assert from "node:assert/strict";
import test from "node:test";
import { buildApnsPayload } from "../../lib/push/apns-payload";
import { weeklyPlanReminder } from "../../lib/push/weekly-plan";
import { buildPollSlots } from "../../lib/time-polls/domain";
import { minuteLabel, moveDate, UnsupportedWeeklyTime, weeklyPlanChange, weeklyWindow } from "../../lib/time-polls/weekly-plan";

const schedule = { timeZone: "Europe/Berlin", dates: ["2027-03-21"], startMinute: 600, endMinute: 660 };

test("the web link and APNs payload identify the source without sharing access", () => {
  const sourceId = "plan/id&other=1";
  const ownerId = "private-owner-id";
  const reminder = weeklyPlanReminder(ownerId, sourceId, "2027-03-28");
  assert.match(reminder.collapseId, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(weeklyPlanReminder(ownerId, sourceId, "2027-03-28").collapseId, reminder.collapseId);
  assert.notEqual(weeklyPlanReminder(ownerId, sourceId, "2027-04-04").collapseId, reminder.collapseId);
  assert.notEqual(weeklyPlanReminder(ownerId, "other", "2027-03-28").collapseId, reminder.collapseId);
  assert.notEqual(weeklyPlanReminder("another", sourceId, "2027-03-28").collapseId, reminder.collapseId);
  assert.equal(reminder.url, "/web/plans?sourceId=plan%2Fid%26other%3D1&weekId=" + reminder.collapseId);
  assert(!JSON.stringify(reminder).includes(ownerId));
  assert(!JSON.stringify(reminder).includes("2027-03-28"));
  assert.deepEqual(buildApnsPayload(reminder), {
    aps: {
      alert: { title: "Your weekly draft is ready", body: "Review it in Plans before sharing." },
      sound: "default", category: "PLAN_UPDATE",
    },
    url: reminder.url, kind: "weekly_plan_ready", sourceId, weekId: reminder.collapseId,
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

test("after a skip, a missing preparation midnight never opens a draft the previous evening", () => {
  for (const [timeZone, preparationDate, expected] of [
    ["Asia/Beirut", "2027-03-28", "2027-03-27T22:00:00.000Z"],
    ["America/Santiago", "2027-09-05", "2027-09-05T04:00:00.000Z"],
    ["America/Havana", "2027-03-14", "2027-03-14T05:00:00.000Z"],
    ["Africa/Cairo", "2027-04-30", "2027-04-29T22:00:00.000Z"],
    ["Europe/Berlin", "2027-03-28", "2027-03-27T23:00:00.000Z"],
  ]) {
    const source = { ...schedule, timeZone, dates: [moveDate(preparationDate, -7)] };
    const before = new Date(Date.parse(expected) - 1);
    const current = weeklyWindow(source, null, before);
    assert.equal(current.occurrenceDate, preparationDate);
    const next = weeklyWindow(source, moveDate(current.occurrenceDate, 7), before);
    assert.equal(next.prepareAt.toISOString(), expected, timeZone);
    assert.equal(next.occurrenceDate, moveDate(preparationDate, 7));
    assert.equal(next.skippedLocalDate, undefined);
    assert.equal(weeklyWindow(source, next.occurrenceDate, next.prepareAt).prepareAt.getTime(), +next.prepareAt);
  }
});

test("a repeated preparation midnight uses its first occurrence on either side of UTC", () => {
  for (const [timeZone, day, firstMidnight] of [
    ["Asia/Amman", "2021-10-29", "2021-10-28T21:00:00.000Z"],
    ["America/Havana", "2027-11-07", "2027-11-07T04:00:00.000Z"],
  ]) {
    const next = weeklyWindow({ ...schedule, timeZone, dates: [moveDate(day, -7)] }, moveDate(day, 7),
      new Date(moveDate(day, -2)));
    assert.equal(next.prepareAt.toISOString(), firstMidnight, timeZone);
  }
});

test("an entirely skipped preparation date opens at the next local day without skipping the following week", () => {
  const next = weeklyWindow({ ...schedule, timeZone: "Pacific/Apia", dates: ["2011-12-23"] },
    null, new Date("2011-12-28T12:00:00Z"));
  assert.equal(next.skippedLocalDate, "2011-12-30");
  assert.equal(next.occurrenceDate, "2012-01-06");
  assert.equal(next.prepareAt.toISOString(), "2011-12-30T10:00:00.000Z"); // 2011-12-31 00:00 UTC+14.
});

test("nonexistent local boundary skips the affected week, 24:00 remains next midnight", () => {
  const next = weeklyWindow({ ...schedule, startMinute: 150 }, null, new Date("2027-03-21T00:00:00Z"));
  assert.equal(next.occurrenceDate, "2027-04-04");
  assert.equal(next.skippedLocalDate, "2027-03-28");
  const afterRefresh = weeklyWindow({ ...schedule, startMinute: 150 }, next.occurrenceDate, new Date("2027-03-22T00:00:00Z"));
  assert.equal(afterRefresh.skippedLocalDate, next.skippedLocalDate);
  const midnight = weeklyWindow({ ...schedule, endMinute: 1440 }, null, new Date("2027-03-21T00:00:00Z"));
  assert.equal(midnight.occurrenceDate, "2027-03-28");
  assert.equal(minuteLabel(1440), "24:00");
});

test("a repeated start or end skips the whole week and still explains the skipped date after refresh", () => {
  const now = new Date("2027-10-23T00:00Z");
  for (const boundary of [{ startMinute: 135, endMinute: 180 }, { startMinute: 60, endMinute: 165 }]) {
    const input = { ...schedule, ...boundary, dates: ["2027-10-23", "2027-10-24"] };
    const next = weeklyWindow(input, null, now);
    assert.deepEqual(next.dates, ["2027-11-06", "2027-11-07"]);
    assert.equal(next.skippedLocalDate, "2027-10-31");
    assert.equal(weeklyWindow(input, next.occurrenceDate, now).skippedLocalDate, next.skippedLocalDate);
  }
  const spansFold = weeklyWindow({ ...schedule, dates: ["2027-10-24"], startMinute: 60, endMinute: 180 }, null, now);
  assert.equal(spansFold.occurrenceDate, "2027-10-31");
  assert.equal(spansFold.skippedLocalDate, undefined);
  const fixed = weeklyWindow({ ...schedule, dates: ["2027-10-24"], planningMode: "FIXED",
    chosenStart: new Date("2027-10-24T00:15:00Z"), chosenEnd: new Date("2027-10-24T01:15:00Z") }, null, now);
  assert.equal(fixed.occurrenceDate, "2027-11-07");
  assert.equal(fixed.skippedLocalDate, "2027-10-31");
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

test("fixed plans keep the confirmed weekday and local slot across Berlin DST, not the survey hours", () => {
  for (const [source, start, end, expected, iso] of [
    ["2027-03-21", "12:00", "13:00", "2027-03-28", "2027-03-28T11:00:00.000Z"],
    ["2027-10-24", "11:00", "12:00", "2027-10-31", "2027-10-31T12:00:00.000Z"],
  ]) {
    const fixed = { ...schedule, planningMode: "FIXED", startMinute: 540, endMinute: 1020,
      dates: [moveDate(source, -1), source], chosenStart: new Date(source + "T" + start + ":00Z"),
      chosenEnd: new Date(source + "T" + end + ":00Z") };
    const next = weeklyWindow(fixed, null, new Date(source));
    assert.deepEqual(next.dates, [expected]);
    assert.deepEqual([next.startMinute, next.endMinute], [780, 840]);
    assert.equal(next.startsAt.toISOString(), iso);
    const slots = buildPollSlots({ ...next, timeZone: fixed.timeZone });
    assert.equal(slots.length, 4);
    assert.equal(slots[0].label, "13:00");
    assert.equal(slots[0].start, iso);
    assert.equal(weeklyWindow(fixed, moveDate(expected, -1), new Date(source)).occurrenceDate, expected);
    assert.equal(weeklyWindow(fixed, null, next.startsAt).occurrenceDate, moveDate(expected, 7));
    const collect = weeklyWindow({ ...fixed, planningMode: "COLLECT" }, null, new Date(source));
    assert.deepEqual(collect.dates, [moveDate(expected, -1), expected]);
    assert.deepEqual([collect.startMinute, collect.endMinute], [540, 1020]);
  }
});

test("fixed plans permit midnight exactly, reject unrepresentable ranges and skip nonexistent times", () => {
  const now = new Date("2027-03-21T00:00:00Z");
  const fixed = { ...schedule, planningMode: "FIXED",
    chosenStart: new Date("2027-03-21T22:00:00Z"), chosenEnd: new Date("2027-03-21T23:00:00Z") };
  const last = weeklyWindow(fixed, null, now);
  assert.deepEqual([last.startMinute, last.endMinute], [1380, 1440]);
  assert.equal(buildPollSlots({ ...last, timeZone: fixed.timeZone }).at(-1)?.end, "2027-03-28T22:00:00.000Z");
  for (const override of [
    { chosenStart: null }, { chosenEnd: null }, { chosenStart: fixed.chosenEnd },
    { chosenStart: new Date("2027-03-21T22:01:00Z") }, { chosenStart: new Date("2027-03-21T22:00:00.001Z") },
    { chosenEnd: new Date("2027-03-21T23:15:00Z") }, { chosenEnd: new Date("2027-03-22T23:00:00Z") },
  ]) assert.throws(() => weeklyWindow({ ...fixed, ...override }, null, now), UnsupportedWeeklyTime);
  assert.equal(weeklyWindow({ ...fixed, chosenStart: new Date("2027-03-21T01:30:00Z"),
    chosenEnd: new Date("2027-03-21T02:30:00Z") }, null, now).occurrenceDate, "2027-04-04");
});

test("Berlin Sunday runs with only the end inside the transition skip exactly one week", () => {
  for (let year = 2027; year <= 2035; year++) {
    for (const month of [3, 10]) {
      const lastDay = new Date(Date.UTC(year, month, 0));
      const transition = moveDate(lastDay.toISOString().slice(0, 10), -lastDay.getUTCDay());
      const source = moveDate(transition, -7);
      const next = weeklyWindow({ ...schedule, dates: [source], startMinute: 105, endMinute: 135 }, null, new Date(source));
      assert.equal(next.skippedLocalDate, transition);
      assert.equal(next.occurrenceDate, moveDate(transition, 7));
    }
  }
});
