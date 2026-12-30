import { ephemeralAppleCredentials } from "./apple-key-fixture";
import assert from "node:assert/strict";
import { randomUUID, randomInt } from "node:crypto";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { AppStoreServerAPIClient, SignedDataVerifier, Type } from "@apple/app-store-server-library";
import { generateMembershipCode, hashMembershipCode } from "../../lib/membership/invite-code";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const originalResolve = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  if (request === "server-only") return fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url));
  if (request === "next/server") return fileURLToPath(new URL("../v2/next-server-after-test-stub.cjs", import.meta.url));
  return originalResolve.call(this, request, ...args);
};

const url = process.env.DATABASE_URL;
const local = url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
const day = 86_400_000;
const now = Date.now();

async function fixture(t: test.TestContext) {
  assert(local);
  const db = new PrismaClient();
  const marker = randomUUID().replaceAll("-", "").slice(0, 12);
  const { accountToken, applyVerifiedCharge, purchaseMembership } = await import("../../lib/membership/plus-ledger");
  const { getMembership, redeemMembershipCode } = await import("../../lib/membership/service");
  const { validateVerifiedCharge } = await import("../../lib/membership/plus-storekit");
  const users = await Promise.all(["a", "b"].map(suffix =>
    db.user.create({ data: { username: "plus_" + marker + suffix, hashedPassword: "unused", onboardingComplete: true } })));
  const [userId, peerId] = users.map(user => user.id);
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: [userId, peerId] } } });
    await db.membershipInviteCode.deleteMany({ where: { label: marker } });
    await db.$disconnect();
  });
  const tokens = await Promise.all(Array.from({ length: 4 }, () => accountToken(userId)));
  assert.equal(new Set(tokens).size, 1);
  const token = tokens[0];
  const id = String(randomInt(1_000_000_000_000));
  const charge = validateVerifiedCharge({
    environment: "Production", bundleId: "app.sideseat.mobile", productId: "app.sideseat.plus.monthly",
    type: Type.AUTO_RENEWABLE_SUBSCRIPTION, transactionId: id, originalTransactionId: id,
    appAccountToken: token, inAppOwnershipType: "PURCHASED", signedDate: now, purchaseDate: now - day,
    expiresDate: now + 30 * day, price: 2990, currency: "EUR", storefront: "DEU",
  });
  return { db, marker, userId, peerId, charge, accountToken, applyVerifiedCharge, purchaseMembership, getMembership, redeemMembershipCode };
}

test("Verified Plus: duplicate delivery, renewal, out-of-order refund, refund reversal and account isolation", { skip: !local }, async t => {
  const f = await fixture(t);
  const { db, userId, peerId, charge, applyVerifiedCharge, getMembership, purchaseMembership } = f;
  const peerToken = await f.accountToken(peerId);
  assert.notEqual(peerToken, charge.appAccountToken);
  assert.equal((await purchaseMembership(userId)).tier, "FREE");
  await assert.rejects(applyVerifiedCharge(charge, peerId), { status: 409 });
  await Promise.all([applyVerifiedCharge(charge), applyVerifiedCharge(charge, userId), applyVerifiedCharge(charge)]);
  assert.equal((await purchaseMembership(userId)).storeKit.subscriptionExpiresAt, new Date(charge.expiresDate).toISOString());
  assert.equal(await db.storeKitPlusTransaction.count({ where: { originalTransactionId: charge.originalTransactionId } }), 1);
  assert.equal((await db.$transaction(tx => getMembership(userId, tx))).tier, "PLUS");
  assert.equal((await db.userMembership.findUniqueOrThrow({ where: { userId } })).giftExpiresAt, null);
  const renewal = { ...charge, transactionId: charge.transactionId + "1", signedDate: now + 1, expiresDate: now + 60 * day };
  await assert.rejects(applyVerifiedCharge({ ...renewal, appAccountToken: peerToken }, peerId), { status: 409 });
  assert.equal((await getMembership(peerId)).tier, "FREE");
  await applyVerifiedCharge(renewal);
  await applyVerifiedCharge({ ...charge, signedDate: now + 2, revocationDate: now });
  assert.equal((await getMembership(userId)).plusExpiresAt, new Date(renewal.expiresDate).toISOString());
  await applyVerifiedCharge({ ...renewal, signedDate: now + 3, revocationDate: now });
  await applyVerifiedCharge(renewal);
  await applyVerifiedCharge({ ...renewal, signedDate: now + 3 });
  assert.equal((await getMembership(userId)).tier, "FREE");
  await applyVerifiedCharge({ ...renewal, signedDate: now + 4 });
  assert.equal((await getMembership(userId)).tier, "FREE");
  await applyVerifiedCharge({ ...renewal, signedDate: now + 5, canReinstate: true });
  assert.equal((await getMembership(userId)).tier, "PLUS");
  await db.user.delete({ where: { id: userId } });
  assert.equal(await db.storeKitPlusTransaction.count({ where: { originalTransactionId: charge.originalTransactionId } }), 0);
  await assert.rejects(applyVerifiedCharge(renewal, peerId), { status: 409 });
});

test("Free plans survive Plus refunds and weekly confirmation requires fresh consent for the next calendar", { skip: !local }, async t => {
  const { db, userId, peerId, charge, applyVerifiedCharge, getMembership } = await fixture(t);
  // Count scheduling, never run delivery callbacks. Explicit invitations and
  // publication below are positive controls for this otherwise silent draft.
  const next = createRequire(import.meta.url)("../v2/next-server-after-test-stub.cjs") as { after: () => void };
  const scheduled = t.mock.method(next, "after");
  const { createTimePoll, saveTimePollResponse, sendPollInvitations, respondPollInvitation, publishPollPlan, listTimePolls } =
    await import("../../lib/api/v1/time-poll-service");
  const { getWeeklyPlan, changeWeeklyPlan, listWeeklyPlans } = await import("../../lib/api/v1/weekly-plan-service");
  const origin = "http://localhost";
  const firstDate = new Date(now + 2 * day).toISOString().slice(0, 10);
  const secondDate = new Date(now + 9 * day).toISOString().slice(0, 10);
  const history = () => db.timePoll.findMany({
    where: { creatorId: userId }, orderBy: { chosenStart: "asc" },
    include: { invitations: { orderBy: { id: "asc" } }, responses: { orderBy: { id: "asc" } },
      calendarEntries: { orderBy: { userId: "asc" }, include: { companions: true } } },
  });
  async function publish(token: string, date: string) {
    const slotIds = [0, 1, 2, 3];
    await saveTimePollResponse(token, userId, { displayName: "Owner", slotIds }, origin);
    const reply = await saveTimePollResponse(token, peerId, { displayName: "Peer", slotIds }, origin);
    const peer = reply.participants.find(p => p.isMe);
    assert(peer);
    const invited = await sendPollInvitations(token, userId, {
      start: date + "T09:00:00Z", end: date + "T10:00:00Z", version: 0, attendeeIds: [peer.id], linkJoinOpen: false,
    }, origin);
    assert.equal(invited.invitations.find(p => !p.isMe)?.status, "INVITED");
    const version = invited.invitationVersion;
    await respondPollInvitation(token, peerId, { status: "ACCEPTED", version }, origin);
    assert.equal(await db.calendarEntry.count({ where: { timePollId: invited.supportReference } }), 0);
    const published = await publishPollPlan(token, userId, version, origin);
    assert.equal(published.phase, "CONFIRMED");
    const entries = await db.calendarEntry.findMany({ where: { timePollId: invited.supportReference }, include: { companions: true } });
    assert.deepEqual(entries.map(row => row.userId).sort(), [userId, peerId].sort());
    for (const row of entries) {
      assert.equal(row.startAt.toISOString(), date + "T09:00:00.000Z");
      assert.deepEqual(row.companions.map(person => person.userId), [row.userId === userId ? peerId : userId]);
    }
  }

  assert.equal((await getMembership(userId)).tier, "FREE");
  const { token } = await createTimePoll(userId, {
    title: "Study", location: "Library", timeZone: "UTC", dates: [firstDate], startMinute: 540, endMinute: 600,
  }, origin);
  await publish(token, firstDate);
  assert.equal(scheduled.mock.callCount(), 2);
  const preview = await getWeeklyPlan(userId, token);
  assert.equal(preview.occurrenceDate, secondDate);
  const firstWeek = await history();
  const enable = () => changeWeeklyPlan(userId, token, {
    action: "ENABLE", occurrenceDate: secondDate, expectedRevision: preview.revision,
  });
  await assert.rejects(enable(), { status: 403 });
  await applyVerifiedCharge(charge, userId);
  const { plan } = await enable();
  assert.equal(plan.draftReady, true);
  assert.deepEqual((await listWeeklyPlans(userId)).plans, [plan]);
  assert.deepEqual((await listWeeklyPlans(peerId)).plans, []);
  await assert.rejects(getWeeklyPlan(peerId, token), { status: 404 });
  assert.deepEqual(await history(), firstWeek);
  const confirm = () => changeWeeklyPlan(userId, token, {
    action: "CONFIRM", occurrenceDate: secondDate, expectedRevision: plan.revision,
  });
  await applyVerifiedCharge({ ...charge, signedDate: now + 1, revocationDate: now });
  assert.equal((await getWeeklyPlan(userId, token)).draftReady, false);
  await assert.rejects(confirm(), { status: 403 });
  assert.deepEqual(await history(), firstWeek);
  assert.equal(await db.weeklyPlanOccurrence.count({ where: { sourceId: plan.sourceId } }), 0);

  await applyVerifiedCharge({ ...charge, signedDate: now + 2, canReinstate: true });
  const [a, b] = await Promise.all([confirm(), confirm()]);
  const secondToken = a.createdPollToken;
  assert(secondToken && secondToken !== token);
  assert.equal(b.createdPollToken, secondToken);
  assert.equal(await db.weeklyPlanOccurrence.count({ where: { sourceId: plan.sourceId } }), 1);
  const beforeSharing = await history();
  assert.equal(beforeSharing.length, 2);
  const second = beforeSharing.find(row => row.token === secondToken);
  assert(second);
  assert.deepEqual([second.title, second.location, second.dates], ["Study", "Library", [secondDate]]);
  assert.deepEqual([second.phase, second.invitationVersion, second.chosenStart, second.confirmedAt], ["COLLECTING", 0, null, null]);
  assert.deepEqual([second.responses, second.invitations, second.calendarEntries], [[], [], []]);
  assert.deepEqual((await listTimePolls(peerId, origin)).polls.map(row => row.token), [token]);
  assert.equal(scheduled.mock.callCount(), 2);

  await publish(secondToken, secondDate);
  assert.equal(scheduled.mock.callCount(), 4);
  const bothWeeks = await history();
  assert.deepEqual(bothWeeks[0], firstWeek[0]);
  assert.deepEqual(bothWeeks.map(row => row.phase), ["CONFIRMED", "CONFIRMED"]);
  await applyVerifiedCharge({ ...charge, signedDate: now + 3, revocationDate: now });
  assert.equal((await getMembership(userId)).tier, "FREE");
  assert.deepEqual(await history(), bothWeeks);
  assert.equal(scheduled.mock.callCount(), 4);
});

test("Existing gift and a new redemption survive a refund without extending the paid interval", { skip: !local }, async t => {
  const { db, userId, charge, marker, applyVerifiedCharge, getMembership, redeemMembershipCode, purchaseMembership } = await fixture(t);
  const gift = now + 5 * day;
  await db.userMembership.create({ data: { userId, plusExpiresAt: new Date(gift) } });
  const code = generateMembershipCode();
  await db.membershipInviteCode.create({ data: { label: marker, codeHash: hashMembershipCode(code), durationDays: 2, maxRedemptions: 1, expiresAt: new Date(now + day) } });
  await Promise.all([applyVerifiedCharge(charge), redeemMembershipCode(userId, code)]);
  assert.equal((await getMembership(userId)).plusExpiresAt, new Date(charge.expiresDate).toISOString());
  await applyVerifiedCharge({ ...charge, signedDate: now + 1, revocationDate: now });
  assert.equal((await getMembership(userId)).plusExpiresAt, new Date(gift + 2 * day).toISOString());
  assert.equal((await purchaseMembership(userId)).storeKit.subscriptionExpiresAt, null);
});

test("No public Sandbox access and no Plus entitlement for an expired receipt", { skip: !local }, async t => {
  const { userId, charge, applyVerifiedCharge, purchaseMembership } = await fixture(t);
  const sandbox = { ...charge, environment: "Sandbox" as const };
  await assert.rejects(applyVerifiedCharge(sandbox), { status: 422 });
  process.env.STOREKIT_PLUS_SANDBOX_USER_IDS = userId;
  await applyVerifiedCharge({ ...sandbox, expiresDate: now - 1 });
  assert.equal((await purchaseMembership(userId)).tier, "FREE");
  await applyVerifiedCharge({ ...sandbox, signedDate: now + 1 });
  assert.equal((await purchaseMembership(userId)).storeKit.environment, "Sandbox");
  assert.equal((await purchaseMembership(userId)).tier, "PLUS");
  await assert.rejects(applyVerifiedCharge(charge), { status: 422 });
  delete process.env.STOREKIT_PLUS_SANDBOX_USER_IDS;
  const removed = await purchaseMembership(userId);
  assert.equal(removed.tier, "FREE");
  assert.equal(removed.storeKit.subscriptionExpiresAt, null);
  assert.equal(removed.storeKit.environment, null);
  await applyVerifiedCharge(charge);
  process.env.STOREKIT_PLUS_SANDBOX_USER_IDS = userId;
  await assert.rejects(applyVerifiedCharge(sandbox), { status: 422 });
  assert.equal((await purchaseMembership(userId)).storeKit.environment, "Production");
  await applyVerifiedCharge({ ...charge, signedDate: now + 5, revocationDate: now });
  assert.equal((await purchaseMembership(userId)).tier, "FREE");
  delete process.env.STOREKIT_PLUS_SANDBOX_USER_IDS;
});

test("Reconciliation repairs a missed renewal and refund, skips fresh chains and suppresses concurrent claims", { skip: !local }, async t => {
  const { db, userId, charge, applyVerifiedCharge, getMembership } = await fixture(t);
  const { duePlusSubscriptions, reconcilePlus } = await import("../../lib/membership/plus-reconcile");
  process.env.STOREKIT_APPLE_APP_ID = "123456789";
  process.env.STOREKIT_PLUS_SALES_ENABLED = "0";
  Object.assign(process.env, ephemeralAppleCredentials());
  delete process.env.STOREKIT_PLUS_SANDBOX_USER_IDS;
  await applyVerifiedCharge({ ...charge, expiresDate: now - 60_000 });
  assert.equal((await getMembership(userId)).tier, "FREE");

  const own = async () => (await duePlusSubscriptions()).filter(row => row.appAccountToken === charge.appAccountToken);
  assert.equal((await own()).length, 0);
  const old = async (transactionId: string) => {
    await db.storeKitPlusTransaction.updateMany({
      where: { transactionId, originalTransactionId: charge.originalTransactionId, environment: charge.environment },
      data: { updatedAt: new Date(now - day) },
    });
  };
  await old(charge.transactionId);
  let remote = { ...charge, transactionId: charge.transactionId + "5", transactionReason: "RENEWAL",
    purchaseDate: now - 60_000, signedDate: now + 1 };
  const lookup = t.mock.method(AppStoreServerAPIClient.prototype, "getAllSubscriptionStatuses", async (id: string) => {
    assert.equal(id, charge.originalTransactionId);
    return { bundleId: charge.bundleId, environment: charge.environment, appAppleId: 123456789, data: [{ lastTransactions: [
      { originalTransactionId: "other", signedTransactionInfo: "other" },
      { originalTransactionId: id, signedTransactionInfo: "header." + Buffer.from(JSON.stringify(remote)).toString("base64url") + ".mocked" },
    ] }] };
  });
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeTransaction", async () => remote);
  const rows = await own();
  assert.equal(rows.length, 1);
  const attempts = await Promise.all([reconcilePlus(rows), reconcilePlus(rows)]);
  assert.equal(attempts[0].attempted + attempts[1].attempted, 1);
  assert.equal(lookup.mock.calls.length, 1);
  assert.equal((await getMembership(userId)).tier, "PLUS");
  assert.equal((await own()).length, 0);

  await old(remote.transactionId);
  remote = { ...remote, signedDate: now + 2, revocationDate: now };
  await reconcilePlus(await own());
  assert.equal((await getMembership(userId)).tier, "FREE");
  assert.equal(lookup.mock.calls.length, 2);
});
