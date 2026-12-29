import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import http2 from "node:http2";
import Module from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import webpush from "web-push";
import { moveDate } from "../../lib/time-polls/weekly-plan";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : original.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const local = url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

test("weekly cron reports failures, retains private drafts and retries only outstanding destinations", { skip: !local }, async t => {
  const { GET } = await import("../../app/api/cron/weekly-plans/route");
  const { prepareDueWeeklyPlan, finishWeeklyReminder, weeklyReminderCurrent, listWeeklyPlans } =
    await import("../../lib/api/v1/weekly-plan-service");
  const db = new PrismaClient();
  const marker = randomUUID();
  const user = await db.user.create({ data: {
    username: "weekly_" + marker.slice(0, 8), hashedPassword: "isolated", onboardingComplete: true,
    membership: { create: { plusExpiresAt: new Date(Date.now() + 86400000 * 30) } },
  } });
  const globalDb = globalThis as { prisma?: unknown };
  const old = globalDb.prisma;
  const previous = { ...process.env };
  t.after(async () => {
    globalDb.prisma = old;
    process.env = previous;
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  });

  const day = new Date().toISOString().slice(0, 10);
  const occurrenceDate = moveDate(day, 5);
  const source = await db.timePoll.create({ data: {
    token: randomUUID(), creatorId: user.id, title: marker, dates: [moveDate(day, -2)],
    timeZone: "Europe/Berlin", startMinute: 600, endMinute: 660, slots: [], phase: "CONFIRMED",
    weeklyPlan: { create: { status: "ACTIVE", occurrenceDate, nextRunAt: new Date(0) } },
  } });
  const sourceId = source.id;
  const current = () => db.weeklyPlan.findUniqueOrThrow({ where: { sourceId } });
  // Restrict the real route to this disposable series, even on a shared test database.
  globalDb.prisma = db.$extends({ query: { weeklyPlan: { findMany({ args, query }) {
    return query({ ...args, where: { AND: [args.where ?? {}, { sourceId }] } });
  } } } });

  const logs: unknown[] = [], reports: string[] = [], topics: string[] = [];
  const ios: string[] = [], web: string[] = [];
  const delivered: string[] = [];
  const native = async (label: string) => db.nativePushDevice.create({ data: {
    userId: user.id, platform: "ios", environment: "production", token: marker + label,
  } });
  const session = await db.session.create({ data: {
    userId: user.id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600_000),
  } });
  const browser = async (label: string) => db.pushSubscription.create({ data: {
    sessionId: session.id, userId: user.id, endpoint: "https://fcm.googleapis.com/fcm/send/qa-" + marker + label, auth: marker, p256dh: marker,
  } });
  await native("ok");
  await native("gone");
  const delayedNative = await native("retry");
  await browser("ok");
  await browser("gone");
  const delayedWeb = await browser("retry");
  const removed = await browser("removed");
  const expiredNative = await native("expired");
  const expiredBrowser = await browser("expired");
  await db.nativePushDevice.update({ where: { id: expiredNative.id }, data: { leaseExpiresAt: new Date(0) } });
  await db.pushSubscription.update({ where: { id: expiredBrowser.id }, data: { leaseExpiresAt: new Date(0) } });
  const expirations: string[] = [];
  const ttls: (number | undefined)[] = [];
  let expiryDuringAttempt: Promise<unknown> | undefined;
  let failing = true;
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    reports.push(String(init.body));
    return new Response(null, { status: 204 });
  });
  t.mock.method(http2, "connect", () => {
    return Object.assign(new EventEmitter(), {
      close() {},
      request(headers: Record<string, string>) {
        const label = headers[":path"].split(marker)[1];
        ios.push(label);
        expirations.push(headers["apns-expiration"]);
        topics.push(headers["apns-collapse-id"]);
        const status = label === "gone" ? 410 : (label === "retry" && failing) || label === "race" ? 503 : 200;
        const req = Object.assign(new EventEmitter(), {
          setEncoding() {}, setTimeout() {},
          end(body: string) {
            delivered.push(body);
            if (label === "race") {
              expiryDuringAttempt = db.nativePushDevice.update({
                where: { token: marker + label }, data: { leaseExpiresAt: new Date(0) },
              }).then(() => {
                req.emit("response", { ":status": status });
                req.emit("end");
              });
              return;
            }
            req.emit("response", { ":status": status });
            req.emit("data", JSON.stringify({ reason: marker }));
            req.emit("end");
          },
        });
        return req;
      },
    });
  });
  t.mock.method(webpush, "sendNotification", async ({ endpoint }: webpush.PushSubscription, _body: string, options: webpush.RequestOptions) => {
    delivered.push(_body);
    const label = endpoint.split(marker)[1];
    web.push(label);
    ttls.push(options.TTL);
    topics.push(options.topic!);
    if (label === "gone") throw new webpush.WebPushError(marker, 410, {}, marker, endpoint);
    if (failing && label !== "ok") throw new Error(marker);
  });
  const secret = randomUUID();
  Object.assign(process.env, {
    CRON_SECRET: secret,
    CRON_MONITOR_URLS: JSON.stringify({ "weekly-plans": {
      successUrl: "https://monitor.sideseat.de/ok", failureUrl: "https://monitor.sideseat.de/fail",
    } }),
    APNS_TEAM_ID: "", VAPID_PRIVATE_KEY: "",
  });
  const run = (bearer = secret) => GET(new Request("http://localhost/api/cron/weekly-plans", {
    headers: { authorization: "Bearer " + bearer },
  }));
  assert.equal((await run(marker)).status, 401);
  assert.equal(reports.length, 0);
  assert.equal((await run()).status, 500);
  const first = await current();
  assert(first.readyAt);
  assert.equal(first.pendingPushIds.length, 7);
  assert(!first.pendingPushIds.includes("ios:" + expiredNative.id));
  assert(!first.pendingPushIds.includes("web:" + expiredBrowser.id));
  assert.equal(ios.length + web.length, 0);

  const keys = webpush.generateVAPIDKeys();
  Object.assign(process.env, {
    APNS_TEAM_ID: "TESTTEAM", APNS_PRODUCTION_KEY_ID: "FAKEKEY",
    APNS_PRODUCTION_KEY_P8: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }),
    VAPID_PRIVATE_KEY: keys.privateKey, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_SUBJECT: "mailto:test@sideseat.invalid",
  });
  assert.equal((await run()).status, 500);
  const partial = await current();
  assert.deepEqual(partial.readyAt, first.readyAt);
  assert.deepEqual(partial.pendingPushIds.sort(), ["ios:" + delayedNative.id, "web:" + delayedWeb.id, "web:" + removed.id].sort());
  await db.nativePushDevice.delete({ where: { id: expiredNative.id } });
  await db.pushSubscription.delete({ where: { id: expiredBrowser.id } });
  assert.equal(await db.nativePushDevice.count({ where: { userId: user.id } }), 2);
  assert.equal(await db.pushSubscription.count({ where: { userId: user.id } }), 3);
  assert.deepEqual(ios.sort(), ["gone", "ok", "retry", "retry"]);
  await db.pushSubscription.delete({ where: { id: removed.id } });
  failing = false;
  assert.equal((await run()).status, 200);
  assert.equal((await run()).status, 200);
  assert.deepEqual((await current()).pendingPushIds, []);
  assert.deepEqual(ios.sort(), ["gone", "ok", "retry", "retry", "retry"]);
  assert.deepEqual(web.sort(), ["gone", "ok", "removed", "retry", "retry"]);
  assert.equal(new Set(topics).size, 1);
  assert.match(topics[0], /^[A-Za-z0-9_-]{32}$/);
  const [{ weekId }] = (await listWeeklyPlans(user.id)).plans;
  assert.equal(weekId, topics[0]);
  assert.equal(delivered.length, ios.length + web.length);
  for (const body of delivered) {
    const alert = JSON.parse(body);
    assert.equal(alert.url, `/web/plans?sourceId=${sourceId}&weekId=${weekId}`);
    if (alert.aps) assert.deepEqual([alert.kind, alert.sourceId, alert.weekId], ["weekly_plan_ready", sourceId, weekId]);
    for (const value of [marker, occurrenceDate, source.token, user.id]) assert(!body.includes(value));
  }
  assert.deepEqual(reports.map(body => JSON.parse(body).status), ["failed", "failed", "succeeded", "succeeded"]);
  for (const value of [marker, sourceId, source.token, user.id]) assert(!JSON.stringify({ reports, logs }).includes(value));

  // If a worker stops after claiming, the next run reclaims after the lease.
  const due = new Date(occurrenceDate + "T18:00:00Z");
  const orphaned = await prepareDueWeeklyPlan(sourceId, due);
  assert(orphaned && !orphaned.retry);
  assert.equal(await weeklyReminderCurrent(orphaned, due), true);
  assert.equal(await weeklyReminderCurrent({ ...orphaned, userId: randomUUID() }, due), false);
  assert.equal(await weeklyReminderCurrent(orphaned, orphaned.startsAt), false);
  await db.userMembership.update({ where: { userId: user.id }, data: { plusExpiresAt: new Date(0) } });
  assert.equal(await weeklyReminderCurrent(orphaned, due), false);
  await db.userMembership.update({ where: { userId: user.id }, data: { plusExpiresAt: new Date(+due + 30 * 86400000) } });
  assert.equal(await prepareDueWeeklyPlan(sourceId, new Date(+due + 1000)), null);
  const reclaimed = await prepareDueWeeklyPlan(sourceId, new Date(+due + 360000));
  assert(reclaimed?.retry);
  assert.equal(await weeklyReminderCurrent(orphaned, due), false);
  assert.equal(await weeklyReminderCurrent(reclaimed, new Date(+due + 360000)), true);
  await finishWeeklyReminder(orphaned, []);
  assert.deepEqual((await current()).pendingPushIds, reclaimed.pendingPushIds);
  await db.weeklyPlan.update({ where: { sourceId }, data: { status: "PAUSED", pendingPushIds: [], nextRunAt: null } });
  assert.equal(await weeklyReminderCurrent(reclaimed, new Date(+due + 360000)), false);
  await finishWeeklyReminder(reclaimed, reclaimed.pendingPushIds);
  assert.equal((await current()).nextRunAt, null);

  // Ordinary delivery, delayed pending delivery and immediate provider retry
  // all re-check the lease instead of trusting a previous claim.
  const { notifyPendingUserPush, notifyUserPush } = await import("../../lib/push/notify-user");
  const payload = { title: "Test", body: "Synthetic only" };
  const last = [ios.length, web.length];
  assert.deepEqual(await notifyPendingUserPush(user.id, payload, reclaimed.pendingPushIds,
    () => weeklyReminderCurrent(reclaimed, new Date(+due + 360000))), []);
  assert.deepEqual([ios.length, web.length], last);
  await db.nativePushDevice.updateMany({ where: { userId: user.id }, data: { leaseExpiresAt: new Date(0) } });
  await db.pushSubscription.updateMany({ where: { userId: user.id }, data: { leaseExpiresAt: new Date(0) } });
  await notifyUserPush(user.id, payload);
  assert.deepEqual(await notifyPendingUserPush(user.id, payload, ["ios:" + delayedNative.id, "web:" + delayedWeb.id]), []);
  assert.deepEqual([ios.length, web.length], last);
  const race = await native("race");
  assert.deepEqual(await notifyPendingUserPush(user.id, payload, ["ios:" + race.id]), []);
  await expiryDuringAttempt;
  assert.equal(ios.filter(label => label === "race").length, 1);
  assert(expirations.every(value => value === "0"));
  assert(ttls.every(value => value === 0));
});
