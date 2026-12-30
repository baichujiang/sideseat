import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  loadIcsSubscriptionSchedule,
  loadIcsSubscriptionStudyEntries,
} from "../../lib/calendar/load-ics-subscription-entries";
import { parseIcsForSubscriptionWindow } from "../../lib/calendar/ical-import-parse";

function calendar(...events: string[]) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SideSeat Tests//EN",
    ...events,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

function fullFeed(...extra: string[]) {
  const rows = Array.from({ length: 400 }, (_, index) => [
    "BEGIN:VEVENT", "UID:event-" + index, "DTSTART:20260712T100000Z", "DTEND:20260712T110000Z",
    "SUMMARY:Event " + index, "END:VEVENT",
  ].join("\r\n"));
  return calendar(...rows, ...extra);
}

const earlierEvent = [
  "BEGIN:VEVENT", "UID:earlier", "DTSTART:20260712T080000Z", "DTEND:20260712T090000Z",
  "SUMMARY:Earlier event", "END:VEVENT",
];

describe("parseIcsForSubscriptionWindow", () => {
  it("UC07.2 exactly 400 accepted events are complete, even with cancelled and skipped entries", () => {
    const start = new Date("2026-07-12T00:00:00Z");
    const end = new Date("2026-07-13T00:00:00Z");
    const exact = parseIcsForSubscriptionWindow(fullFeed(), start, end);
    assert.equal(exact.events.length, 400);
    assert.ok(!("truncated" in exact));
    const ignored = parseIcsForSubscriptionWindow(fullFeed(
      "BEGIN:VEVENT", "UID:cancelled", "DTSTART:20260712T120000Z", "DTEND:20260712T130000Z",
      "STATUS:CANCELLED", "END:VEVENT",
      "BEGIN:VEVENT", "UID:outside", "DTSTART:20260714T120000Z", "DTEND:20260714T130000Z", "END:VEVENT",
      "BEGIN:VEVENT", "UID:ending", "DTSTART:20260711T230000Z", "DTEND:20260712T000000Z", "END:VEVENT",
      "BEGIN:VEVENT", "UID:starting", "DTSTART:20260713T000000Z", "DTEND:20260713T010000Z", "END:VEVENT",
      "BEGIN:VEVENT", "UID:too-long", "DTSTART:20260712T120000Z", "DTEND:20260715T130000Z", "END:VEVENT",
    ), start, end);
    assert.equal(ignored.events.length, 400);
    assert.ok(!("truncated" in ignored));
  });

  it("UC07.2 flags the 401st eligible event and retains the first 400 in source order before sorting", () => {
    const result = parseIcsForSubscriptionWindow(
      fullFeed(...earlierEvent), new Date("2026-07-12T00:00:00Z"), new Date("2026-07-13T00:00:00Z"),
    );
    assert.equal(result.truncated, true);
    assert.equal(result.events.length, 400);
    assert.ok(result.events.every(event => event.title.startsWith("Event ")));
  });

  it("expands time-zone-aware recurrences, exclusions and overrides across DST", () => {
    const raw = calendar(
      [
        "BEGIN:VEVENT",
        "UID:dst-weekly",
        "DTSTAMP:20261001T000000Z",
        "DTSTART;TZID=Europe/Berlin:20261019T090000",
        "DTEND;TZID=Europe/Berlin:20261019T100000",
        "RRULE:FREQ=WEEKLY;COUNT=4",
        "EXDATE;TZID=Europe/Berlin:20261026T090000",
        "SUMMARY:Weekly seminar",
        "LOCATION:Room A",
        "DESCRIPTION:Base note",
        "END:VEVENT",
      ].join("\r\n"),
      [
        "BEGIN:VEVENT",
        "UID:dst-weekly",
        "RECURRENCE-ID;TZID=Europe/Berlin:20261102T090000",
        "DTSTAMP:20261020T000000Z",
        "DTSTART;TZID=Europe/Berlin:20261102T113000",
        "DTEND;TZID=Europe/Berlin:20261102T123000",
        "SUMMARY:Moved seminar",
        "LOCATION:Room B",
        "DESCRIPTION:Moved note",
        "END:VEVENT",
      ].join("\r\n"),
      [
        "BEGIN:VEVENT",
        "UID:dst-weekly",
        "RECURRENCE-ID;TZID=Europe/Berlin:20261109T090000",
        "DTSTAMP:20261020T000000Z",
        "DTSTART;TZID=Europe/Berlin:20261109T090000",
        "DTEND;TZID=Europe/Berlin:20261109T100000",
        "STATUS:CANCELLED",
        "SUMMARY:Cancelled seminar",
        "END:VEVENT",
      ].join("\r\n"),
    );

    const result = parseIcsForSubscriptionWindow(
      raw,
      new Date("2026-10-18T00:00:00.000Z"),
      new Date("2026-11-15T00:00:00.000Z"),
    );

    assert.deepEqual(
      result.events.map((event) => ({
        start: event.start.toISOString(),
        end: event.end.toISOString(),
        title: event.title,
        location: event.location,
        note: event.note,
      })),
      [
        {
          start: "2026-10-19T07:00:00.000Z",
          end: "2026-10-19T08:00:00.000Z",
          title: "Weekly seminar",
          location: "Room A",
          note: "Base note",
        },
        {
          start: "2026-11-02T10:30:00.000Z",
          end: "2026-11-02T11:30:00.000Z",
          title: "Moved seminar",
          location: "Room B",
          note: "Moved note",
        },
      ],
    );
  });

  it("limits dense recurring feeds without allowing later events to exceed the cap", () => {
    const raw = calendar(
      [
        "BEGIN:VEVENT",
        "UID:dense",
        "DTSTAMP:20260701T000000Z",
        "DTSTART:20260701T000000Z",
        "DTEND:20260701T000100Z",
        "RRULE:FREQ=MINUTELY;COUNT=1000",
        "SUMMARY:Dense feed",
        "END:VEVENT",
      ].join("\r\n"),
      [
        "BEGIN:VEVENT",
        "UID:all-day",
        "DTSTAMP:20260701T000000Z",
        "DTSTART;VALUE=DATE:20260702",
        "DTEND;VALUE=DATE:20260703",
        "SUMMARY:All day",
        "END:VEVENT",
      ].join("\r\n"),
    );

    const result = parseIcsForSubscriptionWindow(
      raw,
      new Date("2026-07-01T00:00:00.000Z"),
      new Date("2026-07-03T00:00:00.000Z"),
    );

    assert.equal(result.events.length, 400);
    assert.equal(result.truncated, true);
    assert.ok(result.events.every((event) => event.title === "Dense feed"));
  });

  it("keeps recurring all-day events on Berlin civil days across DST", () => {
    const raw = calendar(
      [
        "BEGIN:VEVENT",
        "UID:all-day-dst",
        "DTSTAMP:20261001T000000Z",
        "DTSTART;VALUE=DATE:20261025",
        "DTEND;VALUE=DATE:20261027",
        "RRULE:FREQ=WEEKLY;COUNT=2",
        "SUMMARY:Reading week",
        "END:VEVENT",
      ].join("\r\n"),
    );

    const result = parseIcsForSubscriptionWindow(
      raw,
      new Date("2026-10-20T00:00:00.000Z"),
      new Date("2026-11-10T00:00:00.000Z"),
    );

    assert.deepEqual(
      result.events.map((event) => ({
        start: event.start.toISOString(),
        end: event.end.toISOString(),
        allDay: event.allDay,
        title: event.title,
      })),
      [
        {
          start: "2026-10-24T22:00:00.000Z",
          end: "2026-10-26T23:00:00.000Z",
          allDay: true,
          title: "Reading week",
        },
        {
          start: "2026-10-31T23:00:00.000Z",
          end: "2026-11-02T23:00:00.000Z",
          allDay: true,
          title: "Reading week",
        },
      ],
    );
    assert.equal(result.skipped, 0);
  });
});

describe("loadIcsSubscriptionSchedule", () => {
  const window = {
    windowStart: new Date("2026-07-12T00:00:00Z"),
    windowEnd: new Date("2026-07-13T00:00:00Z"),
  };

  function feed(id: string) {
    return { id, name: id, color: "#123456", icsSubscriptionUrl: "https://example.test/" + id };
  }

  it("UC07.2 returns partial feeds with their own category IDs separately from failures", async t => {
    t.mock.method(console, "warn", () => {});
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url.endsWith("/failed")) return new Response(null, { status: 503 });
      return new Response(url.endsWith("/partial") ? fullFeed(...earlierEvent) : fullFeed());
    });
    const result = await loadIcsSubscriptionSchedule({
      ...window, categories: ["complete", "partial", "failed"].map(feed),
    });
    assert.deepEqual(result.failedCategoryIds, ["failed"]);
    assert.deepEqual(result.truncatedCategoryIds, ["partial"]);
    assert.equal(result.studyEntries.filter(row => row.categoryId === "partial").length, 400);
    assert.equal(result.studyEntries.length, 800);
  });

  it("keeps ready entries and distinguishes empty, failed and unfinished subscriptions", async (t) => {
    let finish!: (response: Response) => void;
    const slow = new Promise<Response>((resolve) => { finish = resolve; });
    const good = calendar(
      "BEGIN:VEVENT", "UID:fast", "DTSTART:20260712T100000Z", "DTEND:20260712T110000Z",
      "SUMMARY:Workshop", "END:VEVENT",
    );
    t.mock.method(console, "warn", () => {});
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url.endsWith("/slow")) return slow;
      if (url.endsWith("/failed")) return new Response(null, { status: 503 });
      return new Response(url.endsWith("/empty") ? calendar() : good);
    });

    try {
      const result = await loadIcsSubscriptionSchedule({
        ...window,
        categories: ["slow", "ready", "empty", "failed"].map(feed),
        maxWaitMs: 25,
      });
      assert.deepEqual(result.failedCategoryIds, ["slow", "failed"]);
      assert.deepEqual(result.studyEntries.map((entry) => entry.categoryId), ["ready"]);
      assert.equal(result.studyEntries[0].title, "Workshop");
    } finally {
      finish(new Response(good));
    }
  });

  it("UC07.2 an interrupted response must not clear a cached feed or accept half a calendar", async t => {
    t.mock.method(console, "warn", () => {});
    const sample = calendar("BEGIN:VEVENT", "UID:part", "DTSTART:20260712T100000Z", "DTEND:20260712T110000Z", "END:VEVENT");
    t.mock.method(globalThis, "fetch", async (url: string) => new Response(url.endsWith("/cut")
      ? sample.slice(0, sample.indexOf("END:VCALENDAR")) : sample.replace("END:VEVENT", "")));
    const result = await loadIcsSubscriptionSchedule({ ...window, categories: [feed("cut"), feed("incomplete")] });
    assert.deepEqual(result.failedCategoryIds, ["cut", "incomplete"]);
    assert.deepEqual(result.studyEntries, []);
  });

  it("a valid empty calendar authoritatively clears prior entries", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(calendar()));
    const args = { ...window, categories: [feed("empty")] };
    assert.deepEqual(await loadIcsSubscriptionSchedule(args), { studyEntries: [], failedCategoryIds: [] });
    assert.deepEqual(await loadIcsSubscriptionStudyEntries(args), []);
  });
});
