import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPollSlots, createTimePollSchema, isPollInvitationWindow } from "../../lib/time-polls/domain";
import { timePollExpiresAt, timePollPhase } from "../../lib/time-polls/lifecycle";
import { collectionTimeError, localMinute } from "../../lib/time-polls/local-time";
import { moveDate, weeklyWindow } from "../../lib/time-polls/weekly-plan";

const now = new Date("2027-02-01T00:00Z");
for (const [timeZone, date, end] of [
  ["America/Havana", "2027-03-13", "2027-03-14T04:45Z"],
  ["Asia/Beirut", "2027-03-27", "2027-03-27T21:45Z"],
  ["Africa/Cairo", "2027-04-29", "2027-04-29T21:45Z"],
  ["America/Santiago", "2027-09-04", "2027-09-05T03:45Z"],
]) {
  test(timeZone + " retains a valid late survey and invitation before a missing midnight", () => {
    const input = createTimePollSchema.parse({ title: "Dinner", timeZone, dates: [date], startMinute: 1380, endMinute: 1425 });
    assert.equal(collectionTimeError(input, now), null);
    const poll = { ...input, phase: "COLLECTING", chosenStart: null };
    const slots = buildPollSlots(input);
    const expiry = new Date(end);
    assert.equal(slots.length, 3);
    assert.equal(slots.at(-1)?.end, expiry.toISOString());
    assert.deepEqual(timePollExpiresAt(poll), expiry);
    assert.equal(timePollPhase(poll, new Date(+expiry - 1)), "COLLECTING");
    assert.equal(timePollPhase(poll, expiry), "EXPIRED");
    assert.equal(collectionTimeError({ ...input, endMinute: 1440 }, now), "INVALID_LOCAL_TIME");
    assert.equal(collectionTimeError({ ...input, dates: [moveDate(date, 1)], startMinute: 0 }, now), "INVALID_LOCAL_TIME");
    assert.equal(isPollInvitationWindow(input.dates, timeZone, new Date(slots[0].start), expiry), true);
  });
}

test("internal whole-day expansion neither drops a valid hour nor assigns it to the next date", () => {
  const timeZone = "Africa/Cairo";
  const dates = ["2027-04-29", "2027-04-30"];
  const slots = buildPollSlots({ dates, timeZone, startMinute: 0, endMinute: 1440 });
  assert.equal(slots.filter(slot => slot.date === dates[0]).length, 96);
  assert.equal(slots.filter(slot => slot.date === dates[1]).length, 92);
  assert(slots.every(slot => localMinute(slot.start, timeZone).startsWith(slot.date)));
  const start = new Date("2027-04-29T21:15Z"), end = new Date("2027-04-29T22:15Z");
  assert.equal(isPollInvitationWindow([dates[1]], timeZone, start, end), false);
  assert.equal(isPollInvitationWindow(dates, timeZone, start, end), true);
});

test("a repeated midnight belongs to the whole day twice but a fixed start retains the chosen instant", () => {
  const timeZone = "America/Havana", dates = ["2027-11-07"];
  const slots = buildPollSlots({ dates, timeZone, startMinute: 0, endMinute: 1440 });
  assert.equal(slots.length, 100);
  assert.equal(slots[0].label, "00:00");
  assert.equal(slots[4].label, "00:00 -05:00");
  const input = createTimePollSchema.parse({ title: "Dinner", timeZone, dates, startMinute: 0, endMinute: 45,
    planningMode: "FIXED", fixedStart: "2027-11-07T05:00:00Z", durationMinutes: 45, expectedCount: 2 });
  const fixed = { start: new Date("2027-11-07T05:00Z"), end: new Date("2027-11-07T05:45Z") };
  assert.equal(collectionTimeError(input, now), "AMBIGUOUS_LOCAL_TIME");
  assert.equal(collectionTimeError(input, now, fixed), null);
  const selected = buildPollSlots(input, fixed);
  assert.equal(selected.length, 3);
  assert.equal(selected[0].start, fixed.start.toISOString());
  assert.equal(selected.at(-1)?.end, fixed.end.toISOString());
});

test("a Berlin host's missing hour cannot shift a valid New York fixed time or next weekly draft", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "Europe/Berlin";
    const input = createTimePollSchema.parse({ title: "Dinner", timeZone: "America/New_York", dates: ["2027-03-28"],
      startMinute: 135, endMinute: 165, planningMode: "FIXED", fixedStart: "2027-03-28T06:15:00Z", durationMinutes: 30, expectedCount: 2 });
    const fixed = { start: new Date("2027-03-28T06:15Z"), end: new Date("2027-03-28T06:45Z") };
    assert.equal(collectionTimeError(input, now, fixed), null);
    const next = weeklyWindow({ ...input, chosenStart: fixed.start, chosenEnd: fixed.end }, null, now);
    assert.deepEqual([next.startMinute, next.endMinute], [135, 165]);
    assert.equal(next.startsAt.toISOString(), "2027-04-04T06:15:00.000Z");
    assert.deepEqual(buildPollSlots(input, fixed).map(slot => slot.label), ["02:15", "02:30"]);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
