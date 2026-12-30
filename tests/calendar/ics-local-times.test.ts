import assert from "node:assert/strict";
import { test } from "node:test";

import { parseIcsForImport, parseIcsForSubscriptionWindow } from "../../lib/calendar/ical-import-parse";
import { escapeIcsText } from "../../lib/calendar/ical-shared";

function calendar(...events: string[][]) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flatMap((rows, i) => [
    "BEGIN:VEVENT", "UID:item-" + i, ...rows, "END:VEVENT",
  ]), "END:VCALENDAR", ""].join("\r\n");
}

const times = (events: { start: Date; end: Date }[]) =>
  events.map(item => [item.start.toISOString(), item.end.toISOString()]);

test("UC07.1 floating classes keep Berlin wall time while UTC and named zones keep their instants", () => {
  const raw = calendar(
    ["DTSTART:20260712T090000", "DTEND:20260712T094500"],
    ["DTSTART;VALUE=DATE-TIME:20261212T090000", "DURATION:PT45M"],
    ["DTSTART:20260712T090000Z", "DTEND:20260712T094500Z"],
    ["DTSTART;TZID=America/Chicago:20260712T090000", "DTEND;TZID=America/Chicago:20260712T094500"],
  );
  assert.deepEqual(times(parseIcsForImport(raw).events), [
    ["2026-07-12T07:00:00.000Z", "2026-07-12T07:45:00.000Z"],
    ["2026-12-12T08:00:00.000Z", "2026-12-12T08:45:00.000Z"],
    ["2026-07-12T09:00:00.000Z", "2026-07-12T09:45:00.000Z"],
    ["2026-07-12T14:00:00.000Z", "2026-07-12T14:45:00.000Z"],
  ]);
});

test("UC07.2 a floating subscription crosses Berlin DST and still honors EXDATE and moved instances", () => {
  const raw = calendar(
    ["DTSTART:20260322T093000", "DTEND:20260322T103000", "RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE:20260405T093000"],
    ["RECURRENCE-ID:20260412T093000", "DTSTART:20260412T150000", "DTEND:20260412T160000"],
  ).replace("UID:item-1", "UID:item-0");
  const parsed = parseIcsForSubscriptionWindow(raw, new Date("2026-03-19"), new Date("2026-04-15"));
  assert.deepEqual(times(parsed.events), [
    ["2026-03-22T08:30:00.000Z", "2026-03-22T09:30:00.000Z"],
    ["2026-03-29T07:30:00.000Z", "2026-03-29T08:30:00.000Z"],
    ["2026-04-12T13:00:00.000Z", "2026-04-12T14:00:00.000Z"],
  ]);
});

test("UC07.1 imported text never cuts a surrogate pair at a field limit", () => {
  const raw = calendar([
    "DTSTART:20261212T140000Z", "DTEND:20261212T150000Z",
    "SUMMARY:" + "a".repeat(119) + "📅", "LOCATION:" + "b".repeat(119) + "🎓",
    "DESCRIPTION:" + "c".repeat(499) + "📚",
  ]);
  const [event] = parseIcsForImport(raw).events;
  for (const [value, limit] of [[event.title, 120], [event.location, 120], [event.note, 500]] as const) {
    assert.ok(value && value.length <= limit);
    assert.equal(Buffer.from(value).toString("utf8"), value);
  }
});

test("UC07.1 literal path segments survive next to real line breaks in imported and subscribed text", () => {
  const path = "C:\\new\\Notes; A, B";
  const description = "Materials\n" + path + "\\\nRoom 14";
  const raw = calendar([
    "DTSTART:20260712T090000Z", "DTEND:20260712T100000Z",
    "SUMMARY:" + escapeIcsText(path), "DESCRIPTION:" + escapeIcsText(description),
  ]);
  for (const parsed of [parseIcsForImport(raw), parseIcsForSubscriptionWindow(raw, new Date("2026-07-11"), new Date("2026-07-13"))]) {
    assert.equal(parsed.events[0].title, path);
    assert.equal(parsed.events[0].note, description);
  }
});

test("UC07.1 and UC07.2 cancellation notices are not new events even without a status", () => {
  const rows = ["DTSTART:20260711T090000Z", "DTEND:20260711T100000Z"];
  for (const raw of [
    calendar([...rows, "STATUS:cancelled"]),
    calendar(rows).replace("VERSION:2.0", "VERSION:2.0\r\nMETHOD:CANCEL"),
  ]) {
    assert.deepEqual(parseIcsForImport(raw), { events: [], skipped: 1 });
    assert.deepEqual(parseIcsForSubscriptionWindow(raw, new Date("2026-07-10"), new Date("2026-07-12")),
      { events: [], skipped: 1 });
  }
  const mixed = calendar([...rows, "STATUS:cancelled"], [...rows, "STATUS:TENTATIVE", "SUMMARY:Still on"]);
  const parsed = parseIcsForImport(mixed);
  assert.equal(parsed.skipped, 1);
  assert.deepEqual(parsed.events.map(e => e.title), ["Still on"]);
});

test("UC07.1 import skips explicit recurrence dates instead of claiming the first instance as a complete import", () => {
  const rows = ["DTSTART:20260711T090000Z", "DTEND:20260711T100000Z"];
  const raw = calendar(
    [...rows, "RDATE:20260712T090000Z,20260713T090000Z"],
    [...rows, "EXDATE:20260711T090000Z"],
    [...rows, "SUMMARY:Single session"],
  );
  const parsed = parseIcsForImport(raw);
  assert.equal(parsed.skipped, 2);
  assert.deepEqual(parsed.events.map(e => e.title), ["Single session"]);
});
