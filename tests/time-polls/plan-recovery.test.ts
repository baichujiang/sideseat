import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { guestCreationSchema, handoffSecret, parseGuestCredential } from "../../lib/time-polls/guest-credentials";
import { invitationAccess } from "../../lib/time-polls/browser-types";
import { collectionTimeError, pollLocalInstants } from "../../lib/time-polls/local-time";
import { buildPollSlots, createTimePollSchema, sendPollInvitationsSchema } from "../../lib/time-polls/domain";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RepeatedPollTime, resolvePollTime } from "../../components/web/poll-local-time";

test("reject only expired collections and nonexistent boundaries, not today's remaining slots or next midnight", () => {
  const now = new Date("2027-03-27T12:00Z");
  const input = { timeZone: "Europe/Berlin", dates: ["2027-03-27"], startMinute: 540, endMinute: 780 };
  assert.equal(collectionTimeError(input, now), "EXPIRED");
  assert.equal(collectionTimeError({ ...input, endMinute: 795 }, now), null);
  assert.equal(collectionTimeError({ ...input, dates: [...input.dates, "2027-03-28"] }, now), null);
  assert.equal(collectionTimeError({ ...input, endMinute: 1440 }, new Date("2027-03-27T22:59Z")), null);
  assert.equal(collectionTimeError({ ...input, dates: ["2027-03-28"], startMinute: 135 }, now), "INVALID_LOCAL_TIME");
});

test("A fixed invitation across the fold keeps its real duration without reversing a survey", () => {
  const request = {
    title: "Berlin", timeZone: "Europe/Berlin", dates: ["2027-10-31"], planningMode: "FIXED",
    fixedStart: "2027-10-31T00:45:00.000Z", startMinute: 165, endMinute: 135, durationMinutes: 30,
  };
  const input = createTimePollSchema.parse(request);
  const fixed = { start: new Date(request.fixedStart), end: new Date("2027-10-31T01:15Z") };
  assert.equal(collectionTimeError(input, new Date("2027-10-01"), fixed), null);
  const slots = buildPollSlots(input, fixed);
  assert.equal(slots.length, 2);
  assert.equal(slots[0].start, request.fixedStart);
  assert.equal(slots[1].end, fixed.end.toISOString());
  assert.equal(createTimePollSchema.safeParse({ ...request, planningMode: "COLLECT" }).success, false);
  assert.equal(createTimePollSchema.safeParse({ ...request, endMinute: 165, durationMinutes: 60 }).success, true);
  assert.equal(createTimePollSchema.safeParse({ ...request, timeZone: "UTC" }).success, false);
  assert.equal(createTimePollSchema.safeParse({ ...request, durationMinutes: 15 }).success, false);
  assert.equal(createTimePollSchema.safeParse({ ...request, dates: ["2027-11-01"] }).success, false);
});

test("a missing Berlin minute cannot be saved and a duplicate minute requires a matching explicit offset", () => {
  const zone = "Europe/Berlin", local = "2027-10-31T02:15";
  const form = new FormData();
  assert.throws(() => resolvePollTime(form, "start", "2027-03-28T02:15", zone));
  assert.throws(() => resolvePollTime(form, "start", local, zone));
  const options = pollLocalInstants(local, zone).map(time => time.toISOString());
  assert.deepEqual(options, ["2027-10-31T00:15:00.000Z", "2027-10-31T01:15:00.000Z"]);
  for (const iso of options) {
    form.set("startInstant", iso);
    assert.equal(resolvePollTime(form, "start", local, zone).toISOString(), iso);
    assert.throws(() => resolvePollTime(form, "start", "2027-10-31T02:30", zone));
  }
});

test("a repeated collection endpoint must be changed, but a unique range spanning the fold remains valid", () => {
  const now = new Date("2027-10-25T00:00Z");
  const input = { timeZone: "Europe/Berlin", dates: ["2027-10-30", "2027-10-31"], startMinute: 60, endMinute: 180 };
  assert.equal(collectionTimeError(input, now), null);
  assert.equal(collectionTimeError({ ...input, startMinute: 120 }, now), "AMBIGUOUS_LOCAL_TIME");
  assert.equal(collectionTimeError({ ...input, endMinute: 165 }, now), "AMBIGUOUS_LOCAL_TIME");
  assert.equal(collectionTimeError({ ...input, endMinute: 1440 }, now), null);
});

test("repeated local time choices start blank; a locked fixed invitation retains its exact instant", () => {
  const props = { zone: "Europe/Berlin", local: "2027-10-31T02:15" };
  for (const name of ["start", "end"] as const) {
    const html = renderToStaticMarkup(createElement(RepeatedPollTime, { ...props, name }));
    assert.match(html, /<select[^>]+required/);
    assert.match(html, /<option value="" selected=""/);
    assert.match(html, /02:15 \+02:00/);
    assert.match(html, /02:15 \+01:00/);
    const locked = "2027-10-31T00:15:00.000Z";
    const immutable = renderToStaticMarkup(createElement(RepeatedPollTime, { ...props, name, locked }));
    assert.doesNotMatch(immutable, /<select/);
    assert.ok(immutable.includes(locked));
    const form = new FormData();
    assert.throws(() => resolvePollTime(form, name, props.local, props.zone));
  }
});

test("fixed time does not imply link admission, and full open plans still allow reserved participants to reply", () => {
  const person = { id: "p", displayName: "Peer", status: "INVITED", selected: true, isMe: true, isGuest: false };
  const poll = { planningMode: "FIXED", expectedCount: 4, invitations: [person], linkJoinOpen: false };
  assert.equal(invitationAccess(poll).included, true);
  assert.equal(invitationAccess(poll, true).included, false);
  const full = { ...poll, planningMode: "COLLECT", linkJoinOpen: true, expectedCount: 1 };
  assert.equal(invitationAccess(full, true).full, true);
  assert.equal(invitationAccess(full).included, true);
  assert.equal(invitationAccess({ ...full, expectedCount: 2 }, true).included, true);
  const body = { start: "2099-05-01T10:00:00Z", attendeeIds: ["p"], version: 1, linkJoinOpen: false };
  assert.ok(sendPollInvitationsSchema.safeParse(body).success);
  assert.equal(sendPollInvitationsSchema.safeParse({ ...body, linkParticipantCount: 2 }).success, false);
});

test("repeating a guest handoff preserves only that plan, participant and operation", () => {
  const prior = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = randomUUID();
  try {
    const source = "coperation0000000000000001";
    const next = "coperation0000000000000002";
    const creation = guestCreationSchema.parse({ previousGuestId: source, id: randomUUID() });
    const first = handoffSecret("plan-A", creation);
    assert.ok(parseGuestCredential(next + "." + first));
    assert.equal(handoffSecret("plan-A", { ...creation }) === first, true);
    assert.equal(handoffSecret("plan-B", creation) === first, false);
    assert.equal(handoffSecret("plan-A", { ...creation, previousGuestId: next }) === first, false);
    assert.equal(handoffSecret("plan-A", { ...creation, id: randomUUID() }) === first, false);
  } finally {
    if (prior === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prior;
  }
});
