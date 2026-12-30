import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { parseIcsForImport } from "../../lib/calendar/ical-import-parse";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+_test$/.test(url.pathname)
  && [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));
const options = { skip: !isolated && "requires disposable localhost PostgreSQL" };

async function setup(t: TestContext) {
  const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
  const resolve = resolver._resolveFilename;
  t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
    return id === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : resolve.call(this, id, ...args);
  });
  const slot = globalThis as { prisma?: unknown };
  const previous = slot.prisma, env = { ...process.env };
  const db = new PrismaClient();
  const userId = randomUUID(), familyId = randomUUID();
  const users: string[] = [userId];
  const counters = new Set<string>();
  const fault = { receipt: false, calendarWriteDelayMs: 0 };
  t.after(async () => {
    slot.prisma = previous;
    process.env = env;
    try {
      await db.apiRateLimitCounter.deleteMany({ where: { id: { in: [...counters] } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
    } finally { await db.$disconnect(); }
  });
  process.env = { ...env, NODE_ENV: "test", ACCESS_TOKEN_SECRET: randomUUID(), NEXT_PUBLIC_APP_URL: "http://localhost" };
  const headers = new Headers();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => headers);
  slot.prisma = db.$extends({ query: {
    calendarEntry: {
      async create({ args, query }) {
        if (fault.calendarWriteDelayMs) await delay(fault.calendarWriteDelayMs);
        return query(args);
      },
      async createMany({ args, query }) {
        if (fault.calendarWriteDelayMs) await delay(fault.calendarWriteDelayMs);
        return query(args);
      },
    },
    apiRateLimitCounter: {
      async upsert({ args, query }) {
        counters.add(args.where.id!);
        return query(args);
      },
      async deleteMany() { return { count: 0 }; },
    },
    apiIdempotencyRecord: {
      async deleteMany() { return { count: 0 }; },
      async update({ args, query }) {
        const saved = await query(args);
        if (fault.receipt) throw new Error("Injected calendar receipt failure");
        return saved;
      },
    },
  } });
  const expiresAt = new Date(Date.now() + 600_000);
  await db.user.create({ data: {
    id: userId, school: "TUM", username: "qa_" + userId.slice(0, 10), hashedPassword: "unused", onboardingComplete: true,
    sessions: { create: { tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt } },
  } });
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { POST } = await import("../../app/api/v1/calendar/import/route");
  const { POST: saveBatch } = await import("../../app/api/v1/calendar/events/batch/route");
  const { GET } = await import("../../app/api/v1/calendar/export/route");
  headers.set("authorization", "Bearer " + (await signAccessToken(userId, { kind: "IOS", familyId })).token);
  const api = "http://localhost/api/v1/calendar/";
  const send = (ics: string, key: string, check?: string) => {
    const h = new Headers(headers);
    h.set("Content-Type", "application/json");
    h.set("Idempotency-Key", key);
    if (check !== undefined) h.set("Idempotency-Replay-Only", check);
    return POST(new Request(api + "import", { method: "POST", headers: h, body: JSON.stringify({ ics }) }));
  };
  const download = async (year: number) => {
    const response = await GET(new Request(api + "export?year=" + year, { headers }));
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.filename, "sideseat-schedule-" + year + ".ics");
    return data.ics as string;
  };
  const count = () => db.calendarEntry.count({ where: { userId } });
  const receipts = () => db.apiIdempotencyRecord.findMany({
    where: { owner: { userId }, scope: "native-calendar-import" },
  });
  const batch = (events: unknown[], key: string, check?: string) => {
    const h = new Headers(headers);
    h.set("Content-Type", "application/json");
    h.set("Idempotency-Key", key);
    if (check !== undefined) h.set("Idempotency-Replay-Only", check);
    return saveBatch(new Request(api + "events/batch", {
      method: "POST", headers: h, body: JSON.stringify({ events }),
    }));
  };
  const batchReceipts = () => db.apiIdempotencyRecord.findMany({
    where: { owner: { userId }, scope: "native-calendar-event-batch-create" },
  });
  const event = async (method: "POST" | "PATCH" | "DELETE", key: string, {
    id = "", body, check, query = "",
  }: { id?: string; body?: unknown; check?: string; query?: string } = {}) => {
    const h = new Headers(headers);
    h.set("Content-Type", "application/json");
    h.set("Idempotency-Key", key);
    if (check !== undefined) h.set("Idempotency-Replay-Only", check);
    const request = new Request(api + "events" + (id ? "/" + id : "") + query, {
      method, headers: h, body: JSON.stringify(body),
    });
    if (method === "POST") return (await import("../../app/api/v1/calendar/events/route")).POST(request);
    const route = await import("../../app/api/v1/calendar/events/[eventId]/route");
    return route[method](request, { params: Promise.resolve({ eventId: id }) });
  };
  const home = async () => {
    const route = await import("../../app/api/v1/home/schedule/route");
    const request = new Request("http://localhost/api/v1/home/schedule?windowStart=2027-02-01&windowEnd=2027-03-01", { headers });
    const response = await route.GET(request);
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  const category = async (input: unknown, key: string, check?: string) => {
    const h = new Headers(headers);
    h.set("Content-Type", "application/json");
    h.set("Idempotency-Key", key);
    if (check !== undefined) h.set("Idempotency-Replay-Only", check);
    return (await import("../../app/api/v1/calendar/categories/route")).POST(
      new Request(api + "categories", { method: "POST", headers: h, body: JSON.stringify(input) }),
    );
  };
  const feeds = async () => {
    const route = await import("../../app/api/v1/home/schedule/ics-subscriptions/route");
    const response = await route.GET(new Request(
      "http://localhost/api/v1/home/schedule/ics-subscriptions?windowStart=2027-02-01&windowEnd=2027-03-01", { headers },
    ));
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  return { db, userId, users, send, count, receipts, download, fault, batch, batchReceipts, event, home, category, feeds };
}

const source = { name: "Semester", color: "#117755", icsSubscriptionUrl: "https://calendar.example.test/one.ics" };

test("UC07.2 category lookup never creates a calendar or brings back a removed source", options, async t => {
  const { db, userId, category } = await setup(t);
  const key = randomUUID();
  const count = () => db.userCalendarCategory.count({ where: { userId } });
  const missing = await category(source, key, "true");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.field, "Idempotency-Key");
  assert.equal((await category(source, key, "yes")).status, 422);
  assert.equal(await count(), 0);
  const response = await category(source, key);
  assert.equal(response.status, 201);
  const { data } = await response.json();
  const confirmed = await category(source, key, "true");
  assert.equal(confirmed.headers.get("Idempotency-Replayed"), "true");
  assert.deepEqual((await confirmed.json()).data, data);
  assert.equal((await category({ ...source, name: "Week" }, key, "true")).status, 409);
  const where = { id: data.id, userId };
  await db.userCalendarCategory.update({ where, data: { icsSubscriptionUrl: null } });
  assert.equal((await (await category(source, key)).json()).data.icsSubscriptionUrl, null);
  await db.userCalendarCategory.delete({ where });
  const total = await count();
  for (const replayOnly of ["true", undefined]) {
    const removed = await category(source, key, replayOnly);
    assert.equal(removed.status, 404);
    assert.equal((await removed.json()).error.field, "categoryId");
    assert.equal(await count(), total);
  }
});

test("UC07.2 a truncated response only reports the sources still active after refresh", options, async t => {
  const { category, feeds, db, userId } = await setup(t);
  const { data } = await (await category(source, randomUUID())).json();
  const events = Array.from({ length: 401 }, (_, n) =>
    ["BEGIN:VEVENT", "UID:event-" + n, "DTSTART:20270202T110000Z", "DTEND:20270202T120000Z",
     "SUMMARY:Seminar " + n, "END:VEVENT"].join("\r\n"));
  const feed = ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR", ""].join("\r\n");
  let remove = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, source.icsSubscriptionUrl);
    if (remove) await db.userCalendarCategory.delete({ where: { id: data.id, userId } });
    return new Response(feed);
  });
  const first = await feeds();
  assert.equal(first.studyEntries.length, 400);
  assert.deepEqual(first.failedCategoryIds, []);
  assert.deepEqual(first.truncatedCategoryIds, [data.id]);
  remove = true;
  const second = await feeds();
  assert.deepEqual(second.studyEntries, []);
  assert.deepEqual(second.truncatedCategoryIds, []);
  assert.equal(second.sourceChangeDetected, true);
});

for (const mode of ["change", "remove", "unavailable", "clear", "same"] as const) {
  test("UC07.2 feed snapshot during refresh: " + mode, options, async t => {
    const { category, feeds, db, userId } = await setup(t);
    const { data } = await (await category(source, randomUUID())).json();
    const where = { id: data.id, userId };
    t.mock.method(console, "warn", () => {});
    t.mock.method(globalThis, "fetch", async (url: string) => {
      assert.equal(url, source.icsSubscriptionUrl);
      if (mode === "change") await db.userCalendarCategory.update({ where, data: { icsSubscriptionUrl: url + "?v=2" } });
      if (mode === "remove") await db.userCalendarCategory.delete({ where });
      if (mode === "unavailable") throw new Error("local test timeout");
      const event = ["BEGIN:VEVENT","UID:example","DTSTART:20270202T110000Z","DTEND:20270202T120000Z","SUMMARY:Seminar","END:VEVENT"];
      return new Response(["BEGIN:VCALENDAR","VERSION:2.0",...mode === "clear" ? [] : event,"END:VCALENDAR",""].join("\r\n"));
    });
    const result = await feeds();
    const mismatched = mode === "change" || mode === "remove";
    assert.deepEqual(result.studyEntries.map((row: { title: string }) => row.title), mode === "same" ? ["Seminar"] : []);
    assert.deepEqual(result.failedCategoryIds, mode === "unavailable" ? [data.id] : []);
    assert.deepEqual(result.sources, mismatched ? [] : [{ id: data.id, icsSubscriptionUrl: data.icsSubscriptionUrl }]);
    assert.equal(!!result.sourceChangeDetected, mismatched);
  });
}

const draft = { title: "Study lab", startAt: "2027-02-11T09:00:00Z", endAt: "2027-02-11T10:00:00Z" };

for (const method of ["POST", "PATCH", "DELETE"] as const) {
  test("UC07.4 " + method + " distinguishes missing, malformed, completed and expired receipts without an extra write", options, async t => {
    const { db, userId, count, event } = await setup(t);
    const key = randomUUID();
    const id = method === "POST" ? undefined : (await db.calendarEntry.create({ data: {
      userId, ...draft, title: "Private study",
    } })).id;
    const params = { id, body: method === "DELETE" ? undefined : draft };
    const lookup = (check: string) => event(method, key, { ...params, check });
    const missing = await lookup("true");
    assert.equal(missing.status, 404);
    assert.deepEqual((await missing.json()).error.field, "Idempotency-Key");
    for (const header of ["false", "", "1"]) assert.equal((await lookup(header)).status, 422);
    assert.equal(await count(), id ? 1 : 0);
    assert.equal(await db.apiIdempotencyRecord.count({ where: { owner: { userId } } }), 0);
    const first = await event(method, key, params);
    assert.equal(first.status, method === "POST" ? 201 : 200);
    const result = (await first.json()).data;
    const replay = await lookup("true");
    assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
    assert.equal(replay.status, first.status);
    assert.deepEqual((await replay.json()).data, result);
    const mismatch = await event(method, key, method === "DELETE"
      ? { id, query: "?scope=all", check: "true" }
      : { id, body: { ...draft, note: "Different note" }, check: "true" });
    assert.equal(mismatch.status, 409);
    const record = await db.apiIdempotencyRecord.findFirstOrThrow({ where: { owner: { userId } } });
    await db.apiIdempotencyRecord.update({ where: { id: record.id }, data: { expiresAt: new Date(1) } });
    assert.equal((await lookup("true")).status, 404);
    assert.equal(await count(), method === "DELETE" ? 0 : 1);
    assert.equal(await db.apiIdempotencyRecord.count({ where: { owner: { userId } } }), 1);
  });
}

test("UC07.4 equal names remain distinguishable and a stale device cannot delete after a companion-only edit", options, async t => {
  const { db, userId, users, event, home, count } = await setup(t);
  const peers = [];
  for (const active of [true, true, false]) {
    const peer = await db.user.create({ data: {
      username: "qa_" + randomUUID().slice(0, 10), nickname: "Kai", hashedPassword: "unused",
    } });
    users.push(peer.id);
    if (active) {
      await db.connection.create({ data: { userAId: peer.id, userBId: userId } });
      peers.push(peer);
    }
  }
  const { companionOptions } = await home();
  assert.equal(companionOptions.length, 2);
  for (const peer of peers) assert.deepEqual(companionOptions.find((c: { id: string }) => c.id === peer.id),
    { id: peer.id, username: peer.username, name: "Kai", avatarUrl: peer.avatarUrl });
  const body = { ...draft, withUserIds: [peers[0].id] };
  assert.equal((await event("POST", randomUUID(), { body })).status, 201);
  const [old] = (await home()).studyEntries;
  const id = old.id, query = "?editRevision=" + old.editRevision;
  assert.equal((await event("PATCH", randomUUID(), { id, body: { ...draft, withUserIds: [peers[1].id] }, query })).status, 200);
  const [current] = (await home()).studyEntries;
  assert.notEqual(current.editRevision, old.editRevision);
  assert.deepEqual(current.eventParticipants, [{ userId: peers[1].id, name: "Kai" }]);
  const stale = await event("DELETE", randomUUID(), { id, query });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.field, "editRevision");
  assert.equal((await event("DELETE", randomUUID(), { id, query: "?editRevision=bad" })).status, 422);
  assert.equal(await count(), 1);
  const key = randomUUID();
  const fresh = { id, query: "?editRevision=" + current.editRevision };
  assert.equal((await event("DELETE", key, fresh)).status, 200);
  assert.equal((await event("DELETE", key, { id, query, check: "true" })).status, 409);
  assert.equal((await event("DELETE", key, { ...fresh, check: "true" })).headers.get("Idempotency-Replayed"), "true");
  assert.equal(await count(), 0);
});

test("UC07.5 a missing or malformed receipt check cannot silently submit the drafts", options, async t => {
  const { batch, batchReceipts, count } = await setup(t);
  const key = randomUUID();
  const missing = await batch([draft], key, "true");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.field, "Idempotency-Key");
  assert.equal((await batch([draft], key, "false")).status, 422);
  assert.equal((await batch([draft], key, "")).status, 422);
  assert.equal((await batchReceipts()).length, 0);
  assert.equal(await count(), 0);
  assert.equal((await batch([draft], key)).status, 201);
  assert.equal(await count(), 1);
});

test("UC07.5 simultaneous writes, edits and expiry cannot turn verification into a second batch", options, async t => {
  const { db, batch, batchReceipts, count } = await setup(t);
  const key = randomUUID();
  const events = [draft, { ...draft, title: "Private errand", repeat: "WEEKLY", note: "Leave early" }];
  const results = await Promise.all([batch(events, key), batch(events, key)]);
  assert.deepEqual(results.map(r => r.status), [201, 201]);
  assert.equal(results.filter(r => r.headers.has("Idempotency-Replayed")).length, 1);
  const read = await batch(events, key, "true");
  assert.equal(read.status, 201);
  assert.equal(read.headers.get("Idempotency-Replayed"), "true");
  assert.deepEqual((await read.json()).data, { count: 2, events: 2 });
  assert.equal((await batch([draft], key, "true")).status, 409);
  const records = await batchReceipts();
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].responseBody, { count: 2, events: 2 });
  await db.apiIdempotencyRecord.update({ where: { id: records[0].id }, data: { expiresAt: new Date(1) } });
  assert.equal((await batch(events, key, "true")).status, 404);
  assert.equal(await count(), 2);
  assert.equal((await batchReceipts())[0].expiresAt.getTime(), 1);
});

test("UC07.5 verifying a lost response still works after the write allowance is used up", options, async t => {
  const { batch, count } = await setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const key = randomUUID();
  assert.equal((await batch([draft], key)).status, 201);
  for (let i = 1; i < 10; i++) {
    assert.equal((await batch([draft], key)).status, 201);
  }
  assert.equal((await batch([draft], randomUUID())).status, 429);
  const read = await batch([draft], key, "true");
  assert.equal(read.status, 201);
  assert.equal(read.headers.get("Idempotency-Replayed"), "true");
  assert.equal(await count(), 1);
});

test("UC07.5 failed validation or a lost database receipt rolls back every event in the batch", options, async t => {
  const { batch, batchReceipts, count, fault } = await setup(t);
  const key = randomUUID();
  const invalid = await batch([draft, { ...draft, categoryId: "cunusedcategory" }], key);
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.field, "events.categoryId");
  fault.receipt = true;
  assert.equal((await batch([draft, { ...draft, title: "Lab 2" }], key)).status, 500);
  assert.equal(await count(), 0);
  assert.equal((await batchReceipts()).length, 0);
  fault.receipt = false;
  assert.equal((await batch([draft, { ...draft, title: "Lab 2" }], key)).status, 201);
  assert.equal(await count(), 2);
});

test("UC07.4 mixed batches keep companions private and reject an unavailable contact atomically", options, async t => {
  const { db, userId, users, batch, batchReceipts, count } = await setup(t);
  const peer = await db.user.create({ data: {
    username: "qa_" + randomUUID().slice(0, 10), nickname: "Peer", hashedPassword: "unused",
  } });
  users.push(peer.id);
  const plain = { ...draft, title: "Alone" };
  const together = { ...draft, title: "Lunch", withUserIds: [peer.id, peer.id] };
  const key = randomUUID();
  const denied = await batch([plain, together], key);
  assert.equal(denied.status, 422);
  assert.equal((await denied.json()).error.field, "events.withUserIds");
  assert.equal(await count(), 0);
  assert.equal((await batchReceipts()).length, 0);
  const connection = await db.connection.create({ data: { userAId: peer.id, userBId: userId } });
  assert.equal((await batch([plain, together], key)).status, 201);
  assert.equal(await count(), 2);
  const rows = await db.calendarEntry.findMany({
    where: { userId: { in: [userId, peer.id] } }, orderBy: { title: "asc" },
    select: { title: true, userId: true, companions: { select: { userId: true, displayName: true } } },
  });
  assert.deepEqual(rows, [
    { title: "Alone", userId, companions: [] },
    { title: "Lunch", userId, companions: [{ userId: peer.id, displayName: "Peer" }] },
  ]);
  assert.equal(await db.invitation.count({ where: { receiverId: peer.id } }), 0);
  assert.equal(await db.timePollInvitation.count({ where: { userId: peer.id } }), 0);
  assert.equal(await db.planRequest.count({ where: { connectionId: connection.id } }), 0);
});

test("UC07.5 ten corrected drafts survive 550 ms per database calendar write", options, async t => {
  const { db, userId, batch, batchReceipts, count, fault } = await setup(t);
  fault.calendarWriteDelayMs = 550;
  const category = await db.userCalendarCategory.create({ data: { userId, name: "Labs", color: "#123456" } });
  const events = Array.from({ length: 10 }, (_, i) => ({
    ...draft, title: "Lab " + i, location: "Building " + i, repeat: i % 2 ? "NONE" : "WEEKLY", categoryId: category.id,
  }));
  const key = randomUUID();
  const result = await batch(events, key);
  assert.equal(result.status, 201);
  assert.equal(await count(), 10);
  const rows = await db.calendarEntry.findMany({ where: { userId }, orderBy: { title: "asc" } });
  assert.deepEqual(rows.map(r => [r.title, r.location, r.repeatRule]),
    events.map(e => [e.title, e.location, e.repeat]));
  const recurring = rows.filter(r => r.isRecurrenceMaster);
  assert.ok(rows.every(r => r.categoryId === category.id));
  assert.equal(recurring.length, 5);
  assert.equal(new Set(recurring.map(r => r.recurrenceGroupId)).size, 5);
  assert.equal((await batchReceipts()).length, 1);
});

function file(n = 1) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", ...Array.from({ length: n }, (_, i) =>
    ["BEGIN:VEVENT", "UID:event-" + i, "DTSTART:20270108T090000", "DTEND:20270108T100000",
      "SUMMARY:Lecture " + i, "END:VEVENT"]).flat(), "END:VCALENDAR", ""].join("\r\n");
}

test("UC07.1 checking a missing or invalid import receipt never inserts a calendar event", options, async t => {
  const { send, count, receipts } = await setup(t);
  const key = randomUUID();
  const missing = await send(file(), key, "true");
  assert.equal(missing.status, 404);
  assert.deepEqual((await missing.json()).error.field, "Idempotency-Key");
  assert.equal((await send(file(), key, "false")).status, 422);
  assert.equal(await count(), 0);
  assert.equal((await receipts()).length, 0);
  assert.equal((await send(file(), key)).status, 201);
  assert.equal(await count(), 1);
});

test("UC07.1 expired receipts cannot turn a read-only retry into a second import", options, async t => {
  const { db, send, count, receipts } = await setup(t);
  const key = randomUUID();
  assert.equal((await send(file(), key)).status, 201);
  const [record] = await receipts();
  await db.apiIdempotencyRecord.update({ where: { id: record.id }, data: { expiresAt: new Date(1) } });
  const result = await send(file(), key, "true");
  assert.equal(result.status, 404);
  assert.equal((await result.json()).error.field, "Idempotency-Key");
  assert.equal(await count(), 1);
  assert.equal((await receipts())[0].expiresAt.getTime(), 1);
});

test("UC07.1 a failed receipt rolls back the full file and preserves the explicit retry", options, async t => {
  const { send, count, receipts, fault } = await setup(t);
  const key = randomUUID();
  fault.receipt = true;
  assert.equal((await send(file(3), key)).status, 500);
  assert.equal(await count(), 0);
  assert.equal((await receipts()).length, 0);
  fault.receipt = false;
  assert.equal((await send(file(3), key, "true")).status, 404);
  assert.equal((await send(file(3), key)).status, 201);
  const replay = await send(file(3), key, "true");
  assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
  assert.deepEqual((await replay.json()).data, { imported: 3, skipped: 0 });
  assert.equal((await send(file(2), key, "true")).status, 409);
  assert.equal(await count(), 3);
});

test("UC07.1 an entire 200-event file and receipt commit with 35 ms latency per calendar write", options, async t => {
  const { fault, send, count, receipts } = await setup(t);
  fault.calendarWriteDelayMs = 35;
  const result = await send(file(200), randomUUID());
  assert.equal(result.status, 201);
  assert.deepEqual((await result.json()).data, { imported: 200, skipped: 0 });
  assert.equal(await count(), 200);
  assert.equal((await receipts()).length, 1);
});

test("UC07.1 two overlapping imports share one receipt and enforce the 200-event limit", options, async t => {
  const { send, count, receipts, download } = await setup(t);
  const key = randomUUID(), raw = file(201);
  const responses = await Promise.all([send(raw, key), send(raw, key)]);
  for (const result of responses) {
    assert.equal(result.status, 201);
    assert.deepEqual((await result.json()).data, { imported: 200, skipped: 1 });
  }
  assert.equal(responses.filter(r => r.headers.has("Idempotency-Replayed")).length, 1);
  assert.equal(await count(), 200);
  assert.equal((await receipts()).length, 1);
  const exported = parseIcsForImport(await download(2027)).events;
  assert.equal(exported.length, 200);
  assert.equal(exported[0].start.toISOString(), "2027-01-08T08:00:00.000Z");
});

for (const isRecurrenceMaster of [true, false]) {
  test("UC07.7 annual files retain the same overnight occurrence for " +
    (isRecurrenceMaster ? "a weekly master" : "a stored weekly series"), options, async t => {
    const { db, userId, download } = await setup(t);
    const until = new Date("2026-12-31T22:30Z");
    const recurring = {
      userId, isRecurrenceMaster, startAt: new Date("2026-12-24T22:30Z"), repeatUntil: until, repeatRule: "WEEKLY" as const,
    };
    const entry = await db.calendarEntry.create({ data: { ...recurring,
      title: "Night", endAt: new Date("2026-12-25T00:00Z"), recurrenceGroupId: randomUUID(),
    } });
    await db.calendarEntry.create({ data: { ...recurring,
      title: "Until midnight", endAt: new Date("2026-12-24T23:00Z"), recurrenceGroupId: randomUUID(),
    } });
    const first = await download(2026), second = await download(2027);
    const events = (data: string) => parseIcsForImport(data).events;
    const later = events(second);
    assert.deepEqual(later.map(e => e.title), ["Night"]);
    assert.equal(later[0].start.toISOString(), until.toISOString());
    assert.equal(later[0].end.toISOString(), "2027-01-01T00:00:00.000Z");
    const uid = second.match(/^UID:(.+)$/m)?.[1];
    assert.ok(uid && first.includes(uid));
    assert.equal(events(first).length, 4);
    if (isRecurrenceMaster) {
      await db.calendarRecurrenceCancellation.create({ data: {
        userId, recurrenceMasterId: entry.id, originalStartAt: until,
      } });
      assert.equal(events(await download(2027)).length, 0);
      assert.equal(events(await download(2026)).length, 3);
    }
  });
}
