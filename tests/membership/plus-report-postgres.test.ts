import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const originalResolve = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : originalResolve.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const local = url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
const admin = { id: randomUUID(), username: "admin", email: null, isGuest: false, onboardingComplete: true };
process.env.ADMIN_USER_IDS = admin.id;
process.env.ADMIN_EMAILS = "";
process.env.ADMIN_USERNAMES = "";

test("Reports and order checks require a signed-in, onboarded administrator", async () => {
  const { canViewSubscriptions, subscriptionReport, lookupSubscription } = await import("../../lib/membership/plus-report");
  assert.equal(canViewSubscriptions(admin), true);
  assert.equal(canViewSubscriptions(null), false);
  for (const user of [{ ...admin, id: randomUUID() }, { ...admin, isGuest: true }, { ...admin, onboardingComplete: false }]) {
    assert.equal(canViewSubscriptions(user), false);
    await assert.rejects(subscriptionReport(user, 30), /Administrator required/);
    await assert.rejects(lookupSubscription(user, "Production", "1000"), /Administrator required/);
  }
  assert("error" in await lookupSubscription(admin, "Production", "not-a-number"));
  assert("error" in await lookupSubscription(admin, "LocalTesting", "1000"));
});

test("Cohort follows confirmed, current-version acceptances and separates real charges from sandbox, gifts and refunds", { skip: !local }, async t => {
  const { subscriptionReport, lookupSubscription } = await import("../../lib/membership/plus-report");
  const db = new PrismaClient();
  const marker = randomUUID().slice(0, 8);
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.membershipInviteCode.deleteMany({ where: { label: marker } });
    await db.$disconnect();
  });
  const now = new Date("2040-04-30T18:00:00Z");
  const ago = (days: number) => new Date(+now - days * 86_400_000);
  async function person(name: string) {
    const row = await db.user.create({ data: {
      username: name + "_" + marker, hashedPassword: "unused", onboardingComplete: true,
    } });
    ids.push(row.id);
    return row.id;
  }
  const main = await person("player");
  const peer = await person("peer");
  const free = await person("free");
  const sandbox = await person("sandbox");
  const qa = await person("test_ignore");
  process.env.STOREKIT_PLUS_SANDBOX_USER_IDS = sandbox;

  async function plan(creatorId: string, day: number, version = 1, canceledAt: Date | null = null) {
    return db.timePoll.create({ data: {
      creatorId, token: randomUUID(), title: "never-return-this", dates: ["2040-06-05"],
      startMinute: 600, endMinute: 840, timeZone: "Europe/Berlin", slots: [],
      firstSharedAt: ago(day), firstWeeklyPreviewAt: ago(day-2), invitationVersion: 1,
      confirmedAt: ago(day-1), phase: "CONFIRMED", canceledAt,
      invitations: { create: [
        { userId: creatorId, displayName: "organizer", status: "ACCEPTED", version: 1, updatedAt: ago(day-1) },
        { userId: peer, displayName: "guest", status: "ACCEPTED", version, updatedAt: ago(day-1) },
      ] },
    } });
  }
  await plan(main, 48);
  await plan(main, 27);
  await plan(free, 24);
  await plan(free, 21, 0);
  await plan(free, 20, 1, ago(18));
  await plan(sandbox, 23);
  await plan(qa, 21);
  const code = await db.membershipInviteCode.create({ data: {
    codeHash: randomUUID(), label: marker, durationDays: 2, maxRedemptions: 1, expiresAt: ago(-1),
  } });
  await db.membershipRedemption.create({ data: { userId: peer, codeId: code.id, createdAt: ago(5), plusExpiresAt: ago(3) } });
  const chain = String(randomInt(100_000_000_000, 1_000_000_000_000));
  async function customer(userId: string, environment: string) {
    return db.storeKitPlusAccount.create({ data: {
      userId, subscriptions: { create: { environment, originalTransactionId: chain } },
    } });
  }
  await customer(main, "Production");
  await customer(sandbox, "Sandbox");
  const payment = {
    originalTransactionId: chain, transactionId: chain, environment: "Production", productId: "app.sideseat.plus.monthly",
    purchaseDate: ago(43), expiresAt: ago(13), signedAt: ago(43), priceMilliunits: 2990, currency: "EUR", transactionReason: "PURCHASE",
  };
  await db.storeKitPlusTransaction.createMany({ data: [
    payment,
    { ...payment, environment: "Sandbox", expiresAt: ago(-1) },
    { ...payment, transactionId: chain + "1", transactionReason: "RENEWAL", purchaseDate: ago(13), expiresAt: ago(-17) },
    { ...payment, transactionId: chain + "2", revokedAt: ago(2), purchaseDate: ago(4), expiresAt: ago(-26) },
  ] });
  // Historical QA accounts must stay excluded when the reviewer roster changes.
  delete process.env.STOREKIT_PLUS_SANDBOX_USER_IDS;
  const ignored = await plan(free, 19);
  await db.timePollInvitation.update({ where: { pollId_userId: { pollId: ignored.id, userId: peer } }, data: { userId: qa, updatedAt: ago(18) } });
  const current = await subscriptionReport(admin, 90, now);
  assert.deepEqual(current.cohort, { shared: 2, confirmed: 2, previewed: 2, paid: 1, repeated: 1, renewed: 1, free: 1, freeRepeated: 0,
    eligible14: 2, repeated14: 0, eligible30: 1, paid30: 1 });
  assert.deepEqual(current.ledger, { charged: 3, revoked: 1, euroMilliunits: 5980, otherCurrency: 0, unknownPrice: 0, sandbox: 1, mismatches: 1 });
  assert.equal(current.gifted, 1);
  const month = await subscriptionReport(admin, 30, now);
  assert.equal(month.cohort.shared, 1);
  assert.deepEqual(month.maturity, { from: ago(60), to: ago(30) });
  assert.equal(month.cohort.eligible30, 1);
  assert.equal(month.cohort.paid30, 1);
  assert.equal(month.ledger.charged, 2);
  // A migration cannot backfill when an invitation was first shared.
  // Reopening two old bookings adds an observable share, not two bookings.
  const returning = await person("returning");
  for (const days of [49, 41]) {
    const old = await plan(returning, days);
    await db.timePoll.update({ where: { id: old.id }, data: { firstSharedAt: ago(19), firstWeeklyPreviewAt: ago(18) } });
  }
  // This booking follows the organizer's cohort date but predates its own share.
  const delayed = await plan(free, 18);
  await db.timePoll.update({ where: { id: delayed.id }, data: { firstSharedAt: ago(16) } });
  const reopened = await subscriptionReport(admin, 90, now);
  assert.deepEqual(reopened.cohort, { ...current.cohort, shared: 3, eligible14: 3 });
  const repeat = await plan(free, 15);
  // Millisecond ties are valid, including publishing and accepting together.
  await db.timePoll.update({ where: { id: repeat.id }, data: { firstSharedAt: repeat.confirmedAt } });
  await db.userMembership.create({ data: { userId: main, plusExpiresAt: ago(-17), subscriptionExpiresAt: ago(-17), subscriptionEnvironment: "Production" } });
  const updated = await subscriptionReport(admin, 90, now);
  assert.equal(updated.ledger.mismatches, 0);
  assert.equal(updated.cohort.freeRepeated, 1);
  assert.equal(updated.cohort.repeated14, 1);
  for (const days of [29, 30, 31, 60, 61]) await plan(await person("boundary_" + days), days);
  const boundaries = await subscriptionReport(admin, 30, now);
  assert.equal(boundaries.cohort.eligible30, 4); // 30, 31, 48, 60
  assert.equal(boundaries.cohort.paid30, 1);
  assert.equal((await subscriptionReport(admin, 90, now)).cohort.eligible30, 5);
  const result = await lookupSubscription(admin, "Production", chain + "1", now);
  assert("status" in result && result.status === "已开通");
  const refunded = await lookupSubscription(admin, "Production", chain + "2", now);
  assert("status" in refunded && refunded.status === "已撤销");
  assert("error" in await lookupSubscription(admin, "Sandbox", chain + "1", now));
  await db.userMembership.create({ data: { userId: sandbox, plusExpiresAt: ago(-1), subscriptionExpiresAt: ago(-1), subscriptionEnvironment: "Sandbox" } });
  const removed = await lookupSubscription(admin, "Sandbox", chain, now);
  assert("status" in removed && removed.status === "沙盒授权已移除");
  process.env.STOREKIT_PLUS_SANDBOX_USER_IDS = sandbox;
  const restored = await lookupSubscription(admin, "Sandbox", chain, now);
  assert("status" in restored && restored.status === "已开通");
  delete process.env.STOREKIT_PLUS_SANDBOX_USER_IDS;
  const output = JSON.stringify([updated, result, refunded, removed, restored]);
  for (const privateValue of [main, peer, chain, "never-return-this", "appAccountToken", "username"]) {
    assert(!output.includes(privateValue));
  }
});

test("Copy, public probes and self-views do not count as shares; verified peers and explicit previews count once", { skip: !local }, async t => {
  const { getTimePoll } = await import("../../lib/api/v1/time-poll-service");
  const { getWeeklyPlan } = await import("../../lib/api/v1/weekly-plan-service");
  const db = new PrismaClient();
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  for (const key of ["owner", "peer"]) {
    const user = await db.user.create({ data: { username: key + "_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true } });
    ids.push(user.id);
  }
  const [creatorId, peerId] = ids;
  const token = randomUUID();
  const original = await db.timePoll.create({ data: {
    creatorId, token, title: "private", dates: ["2040-06-05"], startMinute: 600, endMinute: 840, timeZone: "Europe/Berlin", slots: [],
    invitationVersion: 1, confirmedAt: new Date(), phase: "CONFIRMED",
    invitations: { create: [{ userId: peerId, displayName: "peer", status: "ACCEPTED", version: 1 }] },
  } });
  const read = () => db.timePoll.findUniqueOrThrow({ where: { token } });
  await getTimePoll(token, null, "http://localhost");
  await getTimePoll(token, creatorId, "http://localhost");
  assert.equal((await read()).firstSharedAt, null);
  const view = await getTimePoll(token, peerId, "http://localhost");
  assert(!("firstSharedAt" in view));
  await getWeeklyPlan(creatorId, token);
  const first = await read();
  assert(first.firstSharedAt && first.firstWeeklyPreviewAt);
  await getTimePoll(token, peerId, "http://localhost");
  await getWeeklyPlan(creatorId, token);
  const final = await read();
  assert.deepEqual([final.firstSharedAt, final.firstWeeklyPreviewAt, final.updatedAt],
    [first.firstSharedAt, first.firstWeeklyPreviewAt, original.updatedAt]);
});
