import assert from "node:assert/strict";
import test from "node:test";

import { calendarYearExportWindow, clipLecturePeriodToExportWindow } from "../../lib/calendar/calendar-export-window";
import { calendarOccurrenceId } from "../../lib/calendar/calendar-occurrence-id";
import { expandCalendarRecurrenceInWindow } from "../../lib/calendar/calendar-recurrence";
import { buildSideSeatIcsExport, type ExportCalendarEntry } from "../../lib/calendar/ical-export";
import { parseIcsForImport } from "../../lib/calendar/ical-import-parse";
import { unfoldIcs } from "../../lib/calendar/ical-shared";

function exportEntries(entries: ExportCalendarEntry[], year = 2027) {
  const { start, end } = calendarYearExportWindow(year);
  return buildSideSeatIcsExport({ semesterStart: start, semesterEnd: end, classBlocks: [], entries });
}

function uids(ics: string) {
  return [...unfoldIcs(ics).matchAll(/^UID:(.+)$/gm)].map(match => match[1]);
}

const base: ExportCalendarEntry = {
  uid: "synthetic-entry", title: "Seminar", location: null, note: null,
  startAt: new Date("2027-01-02T09:00:00Z"), endAt: new Date("2027-01-02T10:00:00Z"),
};

test("UC07.7 folded lines preserve emoji across the actual UTF-8 file boundary", () => {
  const title = "A".repeat(64) + "📅 课程, Café";
  const location = "West; " + "室".repeat(60);
  const note = "Meet, plan; discuss " + "📚记录".repeat(50);
  const output = exportEntries([{ ...base, title, location, note }]);
  // Splitting a surrogate pair can appear fine until the file is written.
  const file = Buffer.from(output, "utf8").toString("utf8");
  assert.equal(file, output);
  for (const line of file.split("\r\n")) {
    assert.ok(Buffer.byteLength(line) <= 75, "The continuation space also consumes one byte");
  }
  const parsed = parseIcsForImport(file);
  assert.equal(parsed.skipped, 0);
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].title, title);
  assert.equal(parsed.events[0].location, location);
  assert.equal(parsed.events[0].note, note);
});

test("UC07.1 multiline notes copied from Windows and older text files stay one property", () => {
  const output = exportEntries([{ ...base, note: "Line 1\r\nLine 2\rLine 3\nLine 4" }]);
  assert.doesNotMatch(output, /\r(?!\n)/);
  assert.equal(parseIcsForImport(output).events[0].note, "Line 1\nLine 2\nLine 3\nLine 4");
});

test("UC07.7 an overnight final occurrence retains its identity in both years and when moved", () => {
  const seed = {
    startAt: new Date("2026-12-24T22:30:00Z"), endAt: new Date("2026-12-25T00:00:00Z"),
    repeat: "WEEKLY" as const, repeatUntil: new Date("2026-12-31T22:30:00Z"),
  };
  function yearEntries(year: number) {
    const { start, end } = calendarYearExportWindow(year);
    return expandCalendarRecurrenceInWindow(seed, start, end).map(row => ({
      ...base, ...row, uid: calendarOccurrenceId("master", row.startAt),
    }));
  }
  const before = yearEntries(2026), after = yearEntries(2027);
  assert.equal(before.length, 2);
  assert.equal(after.length, 1);
  const priorIDs = uids(exportEntries(before, 2026));
  assert.equal(new Set(priorIDs).size, 2);
  assert.deepEqual(uids(exportEntries(after)), [priorIDs[1]]);
  const moved = { ...base, uid: after[0].uid, title: "Rescheduled" };
  const replacement = exportEntries([moved]);
  assert.deepEqual(uids(replacement), [priorIDs[1]]);
  const { events } = parseIcsForImport(replacement);
  assert.equal(events.length, 1);
  assert.equal(events[0].title, moved.title);
  assert.deepEqual(events[0].start, moved.startAt);
  assert.deepEqual(events[0].end, moved.endAt);
});

test("UC07.7 all-day dates survive Berlin clock changes and New Year", () => {
  const entries = [
    ["2026-12-30T23:00:00Z", "2027-01-01T23:00:00Z"],
    ["2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z"],
    ["2027-10-30T22:00:00Z", "2027-10-31T23:00:00Z"],
  ].map(([start, end], i) => ({ ...base, uid: "day-" + i, startAt: new Date(start), endAt: new Date(end) }));
  const file = exportEntries(entries);
  const { events } = parseIcsForImport(file);
  assert.deepEqual(events.map(e => [e.allDay, e.start, e.end]), entries.map(e => [true, e.startAt, e.endAt]));
});

test("UC07.7 the same Thursday class has the same UID and civil date in every server zone", () => {
  const previous = process.env.TZ;
  const build = (zone: string) => {
    process.env.TZ = zone;
    const period = clipLecturePeriodToExportWindow(
      { start: new Date(2026, 11, 31), end: new Date(2027, 0, 7, 23, 59, 59, 999) },
      calendarYearExportWindow(2026),
    );
    assert.ok(period);
    return buildSideSeatIcsExport({
      semesterStart: period.start, semesterEnd: period.end, entries: [],
      classBlocks: [{
        courseId: "course-id", courseName: "Evening", courseCode: null,
        weekday: "THU", startMinute: 21 * 60, endMinute: 22 * 60, location: null,
      }],
    });
  };
  try {
    const berlin = build("Europe/Berlin");
    assert.match(berlin, /DTSTART:20261231T210000/);
    assert.equal(uids(berlin).length, 1);
    for (const zone of ["UTC", "America/New_York", "Asia/Kathmandu"]) {
      const file = build(zone);
      assert.equal(file, berlin, zone);
      const imported = parseIcsForImport(file);
      assert.equal(imported.events.length, 1);
      assert.equal(imported.events[0].start.toISOString(), "2026-12-31T20:00:00.000Z");
      assert.equal(imported.events[0].end.toISOString(), "2026-12-31T21:00:00.000Z");
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
