import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ZonedTimeRange, resolveZonedRange, clockWithOffset } from "../../components/web/poll-local-time";
import { completeSmartInputDrafts, MissingScheduleTime } from "../../lib/calendar/smart-input-policy";
import { localMinute, pollLocalInstants } from "../../lib/time-polls/local-time";
import { calendarEventSchema } from "../../lib/validators/calendar";
import { batchCalendarEventsSchema } from "../../lib/validators/calendar-natural";
import { counterProposeSchema, planRequestCreateSchema } from "../../lib/validators/chat-planning";

const zone = "Europe/Berlin";
const fold = "2027-10-31T02:30";
const early = "2027-10-31T00:30:00.000Z";
const late = "2027-10-31T01:30:00.000Z";
const defaults = { start: fold, end: fold };

function range(start: string, end: string, prefix = "") {
  const form = new FormData();
  form.set(prefix + "start", start);
  form.set(prefix + "end", end);
  return form;
}

test("ordinary input needs no extra choice, gaps cannot be normalized, and offsets belong to their minute", () => {
  const start = "2027-03-28T01:30", end = "2027-03-28T03:30";
  const ordinary = range(start, end);
  assert.deepEqual(resolveZonedRange(ordinary, zone), {
    startAt: "2027-03-28T00:30:00.000Z", endAt: "2027-03-28T01:30:00.000Z",
  });
  const html = renderToStaticMarkup(createElement(ZonedTimeRange, { zone, defaults: { start, end } }));
  assert.match(html, /Europe\/Berlin/);
  assert.doesNotMatch(html, /<select/);
  for (const field of ["start", "end"]) {
    const form = range(start, end);
    form.set(field, "2027-03-28T02:30");
    form.set(field + "Instant", early);
    assert.throws(() => resolveZonedRange(form, zone), /不存在/);
  }
  assert.equal(localMinute("2027-03-14T01:30:00Z", zone), "2027-03-14T02:30");
  assert.equal(pollLocalInstants("2027-03-14T02:30", zone).length, 1);
  assert.equal(pollLocalInstants("2027-03-14T02:30", "America/New_York").length, 0);
});

test("fold choices are independent for each endpoint and each smart draft", () => {
  const form = range(fold, fold, "draft-1-");
  const prefix = "draft-1-";
  const html = renderToStaticMarkup(createElement(ZonedTimeRange, { zone, defaults, prefix }));
  assert.equal(html.match(/<option value="" selected=""/g)?.length, 2);
  assert.match(html, /draft-1-startInstant/);
  assert.match(html, /draft-1-endInstant/);
  form.set("draft-0-startInstant", early);
  form.set("draft-0-endInstant", late);
  const resolve = () => resolveZonedRange(form, zone, undefined, prefix);
  assert.throws(resolve, /请确认/);
  form.set(prefix + "startInstant", early);
  assert.throws(resolve, /请确认/);
  form.set(prefix + "endInstant", late);
  assert.deepEqual(resolve(), { startAt: early, endAt: late });
  form.set(prefix + "startInstant", late);
  assert.throws(resolve, /晚于/);
  form.set(prefix + "start", "2027-10-31T02:15");
  assert.throws(resolve, /请确认/);
  assert.equal(clockWithOffset(early, zone), "02:30 UTC+02:00");
  assert.equal(clockWithOffset(late, zone), "02:30 UTC+01:00");
  const halfHourFold = pollLocalInstants("2027-04-04T01:45", "Australia/Lord_Howe");
  assert.equal(halfHourFold.length, 2);
  assert.equal(+halfHourFold[1] - +halfHourFold[0], 1_800_000);
});

test("renaming a calendar event preserves each exact instant, including sub-minute precision", () => {
  const original = { startISO: "2027-10-31T00:30:42.813Z", endISO: "2027-10-31T02:30:13.522Z" };
  const end = "2027-10-31T03:30";
  const html = renderToStaticMarkup(createElement(ZonedTimeRange, { zone, defaults: { start: fold, end }, original }));
  assert.match(html, /00:30:00.000Z" selected/);
  const form = range(fold, end);
  form.set("startInstant", early);
  assert.deepEqual(resolveZonedRange(form, zone, original), { startAt: original.startISO, endAt: original.endISO });
  form.set("startInstant", late);
  assert.deepEqual(resolveZonedRange(form, zone, original), { startAt: late, endAt: original.endISO });
  const second = { ...original, startISO: "2027-10-31T01:30:42.813Z" };
  assert.equal(resolveZonedRange(form, zone, second).startAt, second.startISO);
});

test("calendar, batch, chat and counter reject timezone-free writes, accepting existing explicit ISO formats", () => {
  const valid = [early, "2027-10-31T02:30:00+02:00", "2027-10-31T02:30+0200", "2027-10-31T00:30Z"];
  const invalid = [fold, fold + ":00", "2027-10-31", "2027-02-29T02:30:00Z", "2027-10-31T02:30:00+99:00"];
  for (const start of [...valid, ...invalid]) {
    const event = { title: "Test", startAt: start, endAt: late };
    const plan = { title: "Test", startTime: start, endTime: late };
    assert.equal(calendarEventSchema.safeParse(event).success, valid.includes(start), start);
    assert.equal(batchCalendarEventsSchema.safeParse({ events: [event] }).success, valid.includes(start), start);
    assert.equal(planRequestCreateSchema.safeParse(plan).success, valid.includes(start), start);
    assert.equal(counterProposeSchema.safeParse(plan).success, valid.includes(start), start);
    if (!valid.includes(start)) {
      assert.equal(calendarEventSchema.safeParse({ ...event, startAt: early, endAt: start }).success, false);
      assert.equal(calendarEventSchema.safeParse({ ...event, startAt: early, repeat: "WEEKLY", repeatUntil: start }).success, false);
      assert.equal(counterProposeSchema.safeParse({ ...plan, startTime: early, endTime: start }).success, false);
    }
  }
});

test("explicit missing wall times in natural input fail before a shifted draft can be saved", () => {
  const parse = (text: string) => completeSmartInputDrafts({ text, referenceTime: new Date("2027-02-01T10:00Z"), categories: [] });
  for (const text of ["2027-03-28 02:30 取货", "2027-03-28 01:30 到 02:30 开会", "2027-03-28 02:30 结束组会"]) {
    assert.throws(() => parse(text), MissingScheduleTime);
  }
  const reverse = parse("2027-10-31 02:50 到 02:10 开会").events[0];
  assert.equal(reverse.startAt, "2027-10-31T00:50:00.000Z");
  assert.equal(reverse.endAt, "2027-10-31T01:10:00.000Z");
  const { startAt, endAt } = parse("2027-10-31 02:30 开会").events[0];
  const form = range(localMinute(startAt, zone), localMinute(endAt, zone));
  assert.throws(() => resolveZonedRange(form, zone), /请确认/);
});
