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
  const counters = new Set<string>();
  const fault = { receipt: false, calendarWriteDelayMs: 0 };
  t.after(async () => {
    slot.prisma = previous;
    process.env = env;
    try {
      await db.apiRateLimitCounter.deleteMany({ where: { id: { in: [...counters] } } });
      await db.user.deleteMany({ where: { id: userId } });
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
  return { db, userId, send, count, receipts, download, fault };
}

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
