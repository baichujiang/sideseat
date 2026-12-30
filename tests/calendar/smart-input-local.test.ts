import assert from "node:assert/strict";
import test from "node:test";
import { completeSmartInputDrafts, MissingScheduleTime } from "../../lib/calendar/smart-input-policy";

const reference = "2026-10-03T14:12:00+02:00";
function drafts(text: string, extracted?: unknown, now = reference) {
  return completeSmartInputDrafts({ text, referenceTime: new Date(now), categories: [], extracted }).events;
}

for (const text of [
  "每周一上午9点学习，直到10月30日",
  "Study every Monday at 09:00 until 2026-10-30",
  "Study every Monday at 09:00 until October 30, 2026",
  "Study every Monday at 09:00 until 30 October 2026",
  "Jeden Montag um 9 Uhr lernen bis zum 30.10.2026",
  "Jeden Montag um 9 Uhr lernen bis zum 30. Oktober 2026",
]) {
  test("UC07.5 local recurrence keeps the first start and inclusive Berlin cutoff for " + text, () => {
    const [draft] = drafts(text);
    assert.deepEqual([draft.startAt, draft.repeat, draft.repeatUntil], [
      "2026-10-05T07:00:00.000Z", "WEEKLY", "2026-10-30T22:59:00.000Z",
    ]);
  });
}

test("UC07.5 EX-25 explicit one-off instructions never produce an open-ended series", () => {
  for (const text of [
    "明天上午10点开会，不要每周重复", "每周例会只记这一次，明天10点",
    "Tomorrow 10:00 study, don't repeat weekly", "Tomorrow 10:00 study, not every week",
    "Morgen 10:00 lernen, nicht wöchentlich wiederholen", "Morgen 10:00 lernen, keine tägliche Wiederholung",
  ]) {
    const [item] = drafts(text);
    assert.deepEqual([item.startAt, item.repeat, item.repeatUntil], ["2026-10-04T08:00:00.000Z", "NONE", ""], text);
  }
  const [first, second] = drafts("明天10点开会，不要每周重复；每周一9点看书");
  assert.deepEqual([first.repeat, second.repeat], ["NONE", "WEEKLY"]);
  assert.equal(drafts("明天10点开会，每周重复，不要迟到")[0].repeat, "WEEKLY");
});

test("UC07.5 a clock range and a recurrence cutoff can coexist", () => {
  const [draft] = drafts("Study every Monday from 09:00 until 11:30 until 2026-10-30");
  assert.equal(draft.startAt, "2026-10-05T07:00:00.000Z");
  assert.equal(draft.endAt, "2026-10-05T09:30:00.000Z");
  assert.equal(draft.repeatUntil, "2026-10-30T22:59:00.000Z");
});

for (const text of [
  "明晚7点开会一个半小时",
  "Tomorrow meeting at 7 pm for 1 hour 30 minutes",
  "Morgen um 19 Uhr lernen für 1 Stunde und 30 Minuten",
  "Morgen von 19 bis 20:30 Uhr lernen",
]) {
  test("UC07.5 local explicit date, clock and 90-minute duration for " + text, () => {
    const [draft] = drafts(text);
    assert.deepEqual([draft.startAt, draft.endAt], ["2026-10-04T17:00:00.000Z", "2026-10-04T18:30:00.000Z"]);
  });
}

test("UC07.5 clear hour markers and noon transitions work without a provider", () => {
  assert.equal(drafts("Tomorrow at 10 study")[0].startAt, "2026-10-04T08:00:00.000Z");
  assert.equal(drafts("Today from 2 to 4 pm study")[0].startAt, "2026-10-03T12:00:00.000Z");
  assert.equal(drafts("Today from 11 to 1 pm study")[0].startAt, "2026-10-03T09:00:00.000Z");
  assert.equal(drafts("Heute Morgen um 8 Uhr lernen")[0].startAt, "2026-10-03T06:00:00.000Z");
  assert.equal(drafts("Übermorgen um 8 Uhr lernen")[0].startAt, "2026-10-05T06:00:00.000Z");
});

test("UC07.5 German dates do not silently shift an explicit skipped Berlin minute", () => {
  for (const text of ["28.03.2027 um 02:30 Uhr Yoga", "28.03.2027 von 1 Uhr bis 2 Uhr Yoga"]) {
    assert.throws(() => drafts(text), MissingScheduleTime, text);
  }
});

test("UC07.5 a bare clock still has a future occurrence today inside the autumn fold", () => {
  const [draft] = drafts("02:30 取快递", undefined, "2026-10-25T02:45:00+02:00");
  assert.equal(draft.startAt, "2026-10-25T01:30:00.000Z");
  assert.equal(draft.endAt, "2026-10-25T01:45:00.000Z");
});

test("UC07.5 partial, duplicated or shuffled extraction never drops or duplicates explicit fragments", () => {
  const a = { source: "明天10点开会", title: "会议" };
  const b = { source: "后天11点学习", title: "学习" };
  for (const events of [[a], [b], [b, a], [b, b], [a, b, b]]) {
    const result = drafts(a.source + "；\n" + b.source, { events });
    assert.deepEqual(result.map(event => event.startAt), ["2026-10-04T08:00:00.000Z", "2026-10-05T09:00:00.000Z"]);
    assert.equal(result[1].title, events.includes(b) ? b.title : b.source);
  }
});

test("UC07.5 semicolon-separated ISO dates produce independent winter drafts", () => {
  const result = drafts("2027-01-08 10:00 Study lab; 2027-01-09 15:00 Lunch");
  assert.deepEqual(result.map(({ title, startAt, endAt }) => [title, startAt, endAt]), [
    ["2027-01-08 10:00 Study lab", "2027-01-08T09:00:00.000Z", "2027-01-08T10:00:00.000Z"],
    ["2027-01-09 15:00 Lunch", "2027-01-09T14:00:00.000Z", "2027-01-09T15:00:00.000Z"],
  ]);
});

test("UC07.5 provider splits within one line survive mixed batches in source order", () => {
  const [a, b, c] = ["明天10点开会", "后天11点学习", "今天19点吃饭"].map(source => ({ source }));
  const result = drafts(a.source + "，" + b.source + "\n" + c.source, { events: [b, c, a] });
  assert.deepEqual(result.map(event => event.startAt), [
    "2026-10-04T08:00:00.000Z", "2026-10-05T09:00:00.000Z", "2026-10-03T17:00:00.000Z",
  ]);
  assert.deepEqual(drafts(a.source + "，" + b.source, { events: [b, a] }).map(event => event.title), [a.source, b.source]);
  assert.equal(drafts(a.source, { events: [a, a] }).length, 1);
  assert.equal(drafts(a.source + "；" + a.source, { events: [a] }).length, 2);
});

test("UC07.5 a date after a range describes both clocks, not a series cutoff or extra nights", () => {
  for (const text of ["Study from 16:00 until 17:30 every Monday", "Von 16 bis 17:30 Uhr jeden Montag"]) {
    const [draft] = drafts(text);
    assert.deepEqual([draft.startAt, draft.endAt, draft.repeat, draft.repeatUntil], [
      "2026-10-05T14:00:00.000Z", "2026-10-05T15:30:00.000Z", "WEEKLY", "",
    ]);
  }
  assert.equal(drafts("Yoga um 12:00 am Montag")[0].startAt, "2026-10-05T10:00:00.000Z");
  assert.equal(drafts("Yoga Monday at 12:00 am")[0].startAt, "2026-10-04T22:00:00.000Z");
});

test("UC07.5 every month is not every Monday, and an explicit next-year cutoff survives", () => {
  const [draft] = drafts("Study every month on 2026-12-01 at 12 until 2027-03-31");
  assert.deepEqual([draft.startAt, draft.repeat, draft.repeatUntil], [
    "2026-12-01T11:00:00.000Z", "MONTHLY", "2027-03-31T21:59:00.000Z",
  ]);
});

test("UC07.5 invalid or expired recurrence cutoffs ask for the date or year instead of creating an open series", () => {
  for (const text of [
    "每周一上午9点学习，直到1月31日",
    "Every Monday at 09:00 until 2026-10-04",
    "Jeden Montag um 9 Uhr lernen bis zum 04.10.2026",
    "每周一上午9点学习，直到2027年2月29日",
    "Every Monday at 09:00 until 2027-02-29",
    "Jeden Montag um 9 Uhr lernen bis zum 31.04.2027",
  ]) {
    assert.throws(() => drafts(text), (error: unknown) => {
      assert.ok(error instanceof MissingScheduleTime);
      assert.match(error.messageFor("en"), /year/);
      assert.match(error.messageFor("zh-CN"), /年份/);
      return true;
    });
  }
  assert.equal(drafts("每周一上午9点学习，直到10月5日")[0].repeatUntil, "2026-10-05T21:59:00.000Z");
  assert.equal(drafts("每周一上午9点学习，直到2027年1月31日")[0].repeatUntil, "2027-01-31T22:59:00.000Z");
});

test("UC07.5 EX-26 a relative preview repeated within its visible minute has the same receipt payload", () => {
  for (const text of ["30分钟后开会", "In 30 minutes study", "In 30 Minuten lernen"]) {
    const first = drafts(text, undefined, "2026-10-25T02:45:05.002+02:00");
    const second = drafts(text, undefined, "2026-10-25T02:45:59.999+02:00");
    assert.deepEqual(second, first, text);
    // Thirty actual minutes cross into the second 02:15 in Berlin.
    assert.equal(first[0].startAt, "2026-10-25T01:15:00.000Z");
    const next = drafts(text, undefined, "2026-10-25T02:46:00.000+02:00");
    assert.equal(next[0].startAt, "2026-10-25T01:16:00.000Z");
  }
});

test("UC07.5 a compound relative delay does not absorb the following duration", () => {
  for (const text of [
    "一个半小时后学习45分钟",
    "In 1 hour 30 minutes study for 45 minutes",
    "In 1 Stunde und 30 Minuten für 45 Minuten lernen",
  ]) {
    const [draft] = drafts(text);
    assert.deepEqual([draft.startAt, draft.endAt], ["2026-10-03T13:42:00.000Z", "2026-10-03T14:27:00.000Z"]);
  }
});
