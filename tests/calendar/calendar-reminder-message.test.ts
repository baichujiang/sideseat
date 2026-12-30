import assert from "node:assert/strict";
import test from "node:test";
import { calendarReminderMessage } from "../../lib/push/calendar-reminder-message";

function message(instant: string, location: string | null = null) {
  return calendarReminderMessage({ title: "Seminar", startAt: new Date(instant), location });
}

test("the browser reminder shows the Calendar time even if the worker runs abroad", () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ["UTC", "Europe/Berlin", "America/New_York", "Asia/Shanghai"]) {
      process.env.TZ = zone;
      assert.deepEqual(message("2027-02-01T09:00Z", " B "), {
        title: "Soon: Seminar", body: "Feb 1, 10:00 GMT+1 · B", url: "/home",
      });
      assert.equal(message("2027-07-26T08:00Z").body, "Jul 26, 10:00 GMT+2 · starting soon");
      assert.equal(message("2027-07-26T22:00Z", " ").body, "Jul 27, 00:00 GMT+2 · starting soon");
      assert.equal(message("2027-03-14T01:15Z").body, "Mar 14, 02:15 GMT+1 · starting soon");
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("the two Berlin 02:30 occurrences carry different offsets", () => {
  assert.equal(message("2027-10-31T00:30Z").body, "Oct 31, 02:30 GMT+2 · starting soon");
  assert.equal(message("2027-10-31T01:30Z").body, "Oct 31, 02:30 GMT+1 · starting soon");
});
