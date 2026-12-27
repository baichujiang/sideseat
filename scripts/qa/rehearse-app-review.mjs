import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { formatInTimeZone } from "date-fns-tz";

// Rehearsal only. No real review credentials, purchase calls or shared accounts.
const { LOCAL_PG_PORT, LOCAL_TEST_DB_NAME, DATABASE_URL, DATABASE_URL_UNPOOLED } = process.env;
const origin = process.env.REVIEW_LOCAL_ORIGIN ?? "http://127.0.0.1:3767";
const safeOrigin = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && Number(origin.split(":").at(-1)) <= 65535;
const safeDatabase = /^sideseat_(?:launch|review|test)_[a-z0-9_]+$/.test(LOCAL_TEST_DB_NAME ?? "") &&
  /^[1-9]\d{0,4}$/.test(LOCAL_PG_PORT ?? "") && Number(LOCAL_PG_PORT) <= 65535 &&
  DATABASE_URL === "postgresql://postgres:password@127.0.0.1:" + LOCAL_PG_PORT + "/" + LOCAL_TEST_DB_NAME + "?schema=public" &&
  DATABASE_URL_UNPOOLED === DATABASE_URL;
if (!safeOrigin || !safeDatabase) {
  console.error("Use an isolated SideSeat test database via with-local-test-db.mjs and an HTTP loopback origin.");
  process.exit(2);
}

// Opt in only with a fresh UUID shared by this process and the local test server.
const adminId = process.env.REVIEW_LOCAL_ADMIN_ID;
if (adminId !== undefined && (adminId !== process.env.ADMIN_USER_IDS ||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(adminId))) {
  console.error("Local moderation requires one fresh UUID v4 as both REVIEW_LOCAL_ADMIN_ID and ADMIN_USER_IDS.");
  process.exit(2);
}

const db = new PrismaClient({ log: [] });
const ids = [];
const records = [];
let step = "initialization";
let conversation;
let pollId;
let moderatedReportId;

function requireFact(condition, label) {
  if (!condition) {
    step = label;
    throw new Error("Unmet review requirement");
  }
}

async function call(label, path, { actor, body, method = body ? "POST" : "GET", status = 200, scope } = {}) {
  step = label;
  const headers = { "Content-Type": "application/json", "X-SideSeat-Platform": "ios", "X-SideSeat-Persistent-Intent": "1" };
  if (actor) headers.Authorization = "Bearer " + actor.token;
  if (scope) {
    const key = randomUUID();
    headers["Idempotency-Key"] = key;
    // Match claimIdempotency so cleanup can target exactly this attempt.
    records.push(createHash("sha256").update([scope, actor.id, key].join("\0")).digest("hex"));
  }
  const response = await fetch(origin + path, {
    method, headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  requireFact(Array.isArray(status) ? status.includes(response.status) : response.status === status,
    label + " (HTTP " + response.status + ")");
  const result = await response.json();
  return response.status >= 400 ? result.error : result.data;
}

async function login(account) {
  const { user, tokens } = await call("native sign-in", "/api/v1/auth/login", { body: {
    identifier: account.username, password: account.password,
    device: { id: randomUUID(), name: "Local review rehearsal", appVersion: "1.0.0", platformVersion: "17.0" },
  } });
  requireFact(user.id === account.id && user.onboardingComplete && user.isGuest === false &&
    user.verifiedStudent === false && user.studentVerificationStatus === "UNVERIFIED" &&
    user.email === null && user.phone === null && tokens.accessToken, "unverified onboarded user");
  account.token = tokens.accessToken;
}

async function seedContact(run, role, nickname, id) {
  const account = { username: "test_" + role + "_" + run, password: "Aa1!" + randomUUID() };
  step = id ? "fresh isolated moderator" : "isolated contact";
  // A collision must fail before the ID can enter the cleanup list.
  const created = await db.user.create({ data: {
    ...(id ? { id } : {}),
    username: account.username, nickname, hashedPassword: await bcrypt.hash(account.password, 12),
    onboardingComplete: true, school: "TUM",
  }, select: { id: true } });
  account.id = created.id;
  ids.push(account.id);
  await login(account);
  requireFact(await db.session.count({ where: { userId: account.id } }) === 1, "server and database binding");
  return account;
}

async function rehearseModeration(run, reviewer, messenger, messageId, reportId) {
  moderatedReportId = reportId;
  const admin = await seedContact(run, "mod", "Sam", adminId);
  const path = "/api/admin/reports/" + encodeURIComponent(reportId);
  const read = () => db.report.findUniqueOrThrow({ where: { id: reportId },
    include: { actionLog: true, moderationBlocks: true } });
  const body = { status: "RESOLVED", adminNotes: "Local review completed" };

  await call("reporter cannot resolve their report", path,
    { actor: reviewer, method: "PATCH", body, status: [400, 401, 403, 404] });
  const open = await read();
  requireFact(open.status === "OPEN" && !open.reviewedAt && !open.adminNotes && !open.actionLog.length,
    "ordinary reporter left the moderation queue unchanged");

  const blocked = await call("platform block", path + "/block", { actor: admin, method: "POST" });
  const reviewing = await read();
  const [block] = reviewing.moderationBlocks;
  requireFact(blocked.blocked && reviewing.status === "UNDER_REVIEW" && reviewing.reviewedAt &&
    reviewing.handledByEmail === admin.username && reviewing.moderationBlocks.length === 1 &&
    block.userId === messenger.id && block.createdByEmail === admin.username && block.isActive,
    "moderator blocked only the reported sender");

  const released = await call("lift platform block", path + "/block", { actor: admin, method: "DELETE" });
  const lifted = await read();
  requireFact(released.unblocked && lifted.status === "UNDER_REVIEW" && lifted.moderationBlocks.length === 1 &&
    lifted.moderationBlocks[0].id === block.id && !lifted.moderationBlocks[0].isActive,
    "platform block lifted before resolution");

  const resolved = await call("resolve report", path, { actor: admin, method: "PATCH", body });
  const closed = await read();
  requireFact(resolved.id === reportId && resolved.status === "RESOLVED" && closed.status === "RESOLVED" &&
    closed.reporterId === reviewer.id && closed.reportedUserId === messenger.id && closed.messageId === messageId &&
    closed.handledByEmail === admin.username && closed.reviewedAt && closed.resolvedAt && closed.adminNotes === body.adminNotes,
    "same message report resolved by the independent moderator");
  const actions = [
    ["USER_BLOCKED", "OPEN", "UNDER_REVIEW"],
    ["USER_UNBLOCKED", "UNDER_REVIEW", "UNDER_REVIEW"],
    ["STATUS_CHANGED", "UNDER_REVIEW", "RESOLVED", body.adminNotes],
    ["NOTES_UPDATED", "RESOLVED", "RESOLVED", body.adminNotes],
  ];
  requireFact(closed.actionLog.length === actions.length && actions.every(([type, from, to, note]) =>
    closed.actionLog.some(action => action.actorEmail === admin.username && action.actionType === type &&
      action.fromStatus === from && action.toStatus === to && (!note || action.noteSnapshot === note))),
    "complete moderation audit trail");
  const personal = await call("personal block after moderation", "/api/v1/me/blocks", { actor: reviewer });
  requireFact(personal.blocks.some(row => row.blockedId === messenger.id) &&
    await db.block.count({ where: { blockerId: reviewer.id, blockedId: messenger.id } }) === 1,
    "reporter's personal block survived platform unblock and resolution");
  console.log("PASS independent moderator blocked and unblocked the sender, resolved the report and preserved the personal block");
}

async function rehearseExplore(reviewer, peer, messenger) {
  const config = await call("native feature flags", "/api/v1/client-config");
  if (config.features.v2ExploreIntents === false) {
    console.log("SKIP Explore eligibility (v2ExploreIntents disabled on local server)");
    return;
  }
  // The card uses /contact to prepare a private draft for reporting or blocking.
  // A readable list alone can mask an unusable safety menu.
  requireFact(config.features.v2ExploreIntents === true && config.features.v2WeeklyIntent === true &&
    config.features.v2MutualOpportunity === true, "Explore requires weekly intents and mutual opportunities for safety");
  // Only the two disposable contacts receive simulated campus verification.
  // The actual review account must still be able to use Plans while unverified.
  step = "local Explore fixtures";
  await db.user.updateMany({ where: { id: { in: [peer.id, messenger.id] } },
    data: { verifiedStudent: true, studentVerificationStatus: "VERIFIED", studentStatus: "CURRENT_STUDENT" } });
  await db.userLanguage.createMany({ data: [peer, messenger].map(({ id }) =>
    ({ userId: id, tag: "ENGLISH", proficiency: "FLUENT" })) });
  const data = { userId: peer.id, topic: "SPORTS", sportTag: "BADMINTON",
    timeWindows: [], timePreference: { kind: "UNDECIDED" } };
  const visible = await db.weeklyIntent.create({ data: { ...data, exploreVisible: true } });
  const hidden = await db.weeklyIntent.create({ data: { ...data, exploreVisible: false } });
  const path = "/api/v1/explore/intents?limit=5";
  const restricted = await call("unverified Explore", path, { actor: reviewer });
  requireFact(restricted.intents.length === 0 && restricted.hasMore === false, "no Explore cards before verification");
  const profile = await call("verified contact profile", "/api/v1/me", { actor: messenger });
  requireFact(profile.readiness.ready, "verified contact can enter Together");
  const eligible = await call("verified Explore", path, { actor: messenger });
  requireFact(eligible.intents.some(row => row.id === visible.id && row.verifiedStudent && !row.isExample) &&
    !eligible.intents.some(row => row.id === hidden.id), "only published peer intentions appear");
  console.log("PASS unverified Explore is empty, verified local contact sees published but not private intentions");
}

async function rehearse() {
  const run = randomUUID().replaceAll("-", "").slice(0, 15);
  // A session for a newly seeded account must land in the same DB before signup.
  const peer = await seedContact(run, "peer", "Kim");
  const reviewer = { username: "test_view_" + run, password: "Aa1!" + randomUUID() };
  let registered;
  try {
    registered = await call("native registration", "/api/auth/signup", { body: {
      username: reviewer.username, password: reviewer.password, displayName: "Alex " + run.slice(0, 6),
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    }, status: 201 });
  } finally {
    // Even if the response was lost, track only a row owned by this run.
    const row = await db.user.findUnique({ where: { username: reviewer.username },
      select: { id: true, hashedPassword: true } });
    if (row?.hashedPassword && await bcrypt.compare(reviewer.password, row.hashedPassword)) {
      reviewer.id = row.id;
      ids.push(row.id);
    }
  }
  requireFact(reviewer.id && reviewer.id === registered.userId, "reviewer identity");
  await login(reviewer);
  const timeZone = "Europe/Berlin";
  const date = formatInTimeZone(Date.now() + 3 * 86400_000, timeZone, "yyyy-MM-dd");
  const poll = await call("plan creation", "/api/v1/time-polls", {
    actor: reviewer, scope: "native-time-poll", status: 201, body: {
      title: "Badminton", location: "Olympiapark", dates: [date], timeZone,
      startMinute: 540, endMinute: 1020, durationMinutes: 60, expectedCount: 2,
      planningMode: "FIXED", fixedStart: date + "T12:00:00Z",
    },
  });
  pollId = poll.supportReference;
  const path = "/api/v1/time-polls/" + encodeURIComponent(poll.token);
  const version = poll.invitationVersion;
  await call("publication", path + "/publish", { actor: reviewer, body: { version } });
  await call("no offer before acceptance", path + "/weekly-plan", { actor: reviewer, status: 404 });
  await call("participant acceptance", path + "/invitation-response",
    { actor: peer, method: "PUT", body: { version, status: "ACCEPTED" } });

  // Blocking the only plan participant would invalidate this review fixture.
  const messenger = await seedContact(run, "chat", "Lou");
  const chat = await call("connection", "/api/v1/contacts", {
    actor: messenger, body: { peerId: reviewer.id }, scope: "native-contacts-add", status: 201,
  });
  conversation = chat.connectionId;
  const messages = "/api/v1/connections/" + encodeURIComponent(conversation) + "/messages";
  const note = await call("incoming message", messages, { actor: messenger, status: 201,
    scope: "native-direct-message:" + conversation, body: { type: "TEXT", body: "See you at the gym." } });

  // Exercise the state as a reviewer sees it on a fresh native session.
  await login(reviewer);
  const get = path => call("reviewer read", path, { actor: reviewer });
  const profile = await get("/api/v1/me");
  requireFact(profile.id === reviewer.id && profile.readiness.canUseApp && !profile.readiness.ready,
    "core access without campus verification");
  const list = await get("/api/v1/time-polls");
  requireFact(list.polls.some(row => row.token === poll.token && row.isOwner && row.phase === "CONFIRMED" &&
    row.acceptedCount === 2 && Date.parse(row.chosenStart) > Date.now()), "confirmed plan in list");
  const plan = await get(path);
  requireFact(plan.isOwner && plan.phase === "CONFIRMED" && plan.invitationVersion === version &&
    plan.invitations.some(row => row.selected && !row.isMe && row.status === "ACCEPTED"), "eligible invitation");
  const entries = await db.calendarEntry.findMany({ where: { timePollId: pollId }, select: { userId: true } });
  requireFact(entries.length === 2 && [reviewer.id, peer.id].every(id => entries.some(row => row.userId === id)), "both calendars");

  const preview = await get(path + "/weekly-plan");
  const next = new Date(Date.parse(date) + 7 * 86400_000).toISOString().slice(0, 10);
  // A fixed invitation has one agreed time. Its earlier availability grid is not a new offer.
  const fixedStart = Number(formatInTimeZone(new Date(date + "T12:00:00Z"), timeZone, "H")) * 60;
  requireFact(preview.sourceId === pollId && preview.status === "PREVIEW" && !preview.isPlus &&
    !preview.draftReady && preview.occurrenceDate === next && preview.location === plan.location &&
    preview.timeZone === timeZone && preview.startMinute === fixedStart && preview.endMinute === fixedStart + 60,
    "next week preview preserves the fixed local time");
  const membership = await get("/api/v1/me/membership");
  requireFact(membership.tier === "FREE" && !membership.plusExpiresAt && !membership.storeKit.subscriptionExpiresAt &&
    membership.storeKit.productId === "app.sideseat.plus.monthly" && membership.storeKit.appAccountToken &&
    membership.storeKit.purchasingEnabled === false, "free membership with sales disabled");
  const denied = await call("free draft restriction", path + "/weekly-plan",
    { actor: reviewer, body: { action: "ENABLE", occurrenceDate: next }, status: 403 });
  requireFact(denied.code === "PLUS_REQUIRED" && (await get("/api/v1/me/weekly-plans")).plans.length === 0,
    "no private automation without entitlement");

  const inbox = await get("/api/v1/inbox");
  requireFact(inbox.conversations.some(row => row.kind === "DIRECT" && row.id === conversation &&
    row.peer.id === messenger.id && row.lastMessage?.id === note.id), "incoming conversation");
  const thread = await get(messages);
  requireFact(thread.messages.some(row => row.id === note.id && row.sender.id === messenger.id &&
    row.type === "TEXT" && row.body === note.body), "incoming message readback");

  await rehearseExplore(reviewer, peer, messenger);
  const report = await call("report incoming message", "/api/reports", { actor: reviewer, status: 201,
    body: { reportedUserId: messenger.id, messageId: note.id, reason: "OTHER", details: "Local review rehearsal" } });
  const blocked = await call("block independent sender", "/api/v1/connections/" + encodeURIComponent(conversation) + "/block",
    { actor: reviewer, status: 201, scope: "native-connection-block:" + conversation, body: { blockedId: messenger.id } });
  const blockedUsers = await get("/api/v1/me/blocks");
  requireFact(blocked.blocked && blockedUsers.blocks.some(row => row.blockedId === messenger.id),
    "sender blocked");
  requireFact(report.id && await db.report.count({ where: { id: report.id, reporterId: reviewer.id,
    reportedUserId: messenger.id, messageId: note.id, reason: "OTHER", status: "OPEN" } }) === 1,
    "open report still identifies the incoming message and its sender after blocking");
  if (adminId) await rehearseModeration(run, reviewer, messenger, note.id, report.id);
  const remaining = await get(path + "/weekly-plan");
  requireFact(remaining.sourceId === pollId && remaining.status === "PREVIEW" && remaining.occurrenceDate === next &&
    (await get(path)).phase === "CONFIRMED" && await db.calendarEntry.count({ where: { timePollId: pollId } }) === 2,
    "weekly plan intact after blocking sender");

  const receipts = userId => db.apiIdempotencyRecord.count({ where: { id: { in: records }, owner: { userId } } });
  requireFact(await receipts(reviewer.id) === 2 && await receipts(messenger.id) === 2,
    "plan and block receipts belong to the reviewer, contact and message to the sender");
  const deleted = await call("delete reviewer last", "/api/v1/me", { actor: reviewer, method: "DELETE",
    scope: "native-account-delete", body: { confirmUsername: reviewer.username } });
  requireFact(deleted.deleted && !await db.user.findUnique({ where: { id: reviewer.id } }), "deletion persisted");
  await call("revoked reviewer", "/api/v1/me", { actor: reviewer, status: 401 });
  const acknowledgement = await db.apiIdempotencyRecord.findUnique({ where: { id: records.at(-1) } });
  requireFact(acknowledgement?.ownerKey === null && acknowledgement.scope === "native-account-delete" &&
    acknowledgement.responseStatus === 200 && JSON.stringify(acknowledgement.responseBody) === '{"deleted":true}',
    "only a minimal acknowledgement survives account deletion");
  requireFact(await receipts(messenger.id) === 2 &&
    await db.apiIdempotencyRecord.count({ where: { id: { in: records } } }) === 3 &&
    !await db.apiIdempotencyOwner.findUnique({ where: { userId: reviewer.id } }),
    "reviewer receipts erased and sender receipts preserved before fixture cleanup");
  console.log("PASS account erasure removed private receipts while retaining the other account's receipts");
  console.log("PASS fresh app login without verification, confirmed plan, calendars, incoming text, report, block, weekly preview, free access and account deletion");
  console.log("Sales disabled. No StoreKit purchase, Apple sandbox, physical device or production approval tested.");
}

async function cleanup() {
  await db.user.deleteMany({ where: { id: { in: ids } } });
  await db.apiIdempotencyRecord.deleteMany({ where: { id: { in: records } } });
  if (conversation) await db.chatRealtimeEvent.deleteMany({ where: { conversationId: conversation } });
  const users = { userId: { in: ids } };
  const counts = await Promise.all([
    db.user.count({ where: { id: { in: ids } } }), db.session.count({ where: users }),
    db.block.count({ where: { blockerId: { in: ids } } }), db.storeKitPlusAccount.count({ where: users }),
    db.report.count({ where: { reporterId: { in: ids } } }), db.weeklyIntent.count({ where: users }),
    ...(moderatedReportId ? [db.reportAction.count({ where: { reportId: moderatedReportId } }),
      db.moderationBlock.count({ where: users })] : []),
    db.userLanguage.count({ where: users }),
    db.timePoll.count({ where: { creatorId: { in: ids } } }),
    db.calendarEntry.count({ where: users }), db.apiIdempotencyOwner.count({ where: users }),
    db.apiIdempotencyRecord.count({ where: { id: { in: records } } }),
    ...(conversation ? [db.connection.count({ where: { id: conversation } }),
      db.message.count({ where: { connectionId: conversation } }),
      db.chatRealtimeEvent.count({ where: { conversationId: conversation } })] : []),
  ]);
  if (counts.some(Boolean)) throw new Error("Rehearsal data remains");
  console.log("PASS disposable accounts and related fixtures cleaned up");
}

try {
  await rehearse();
} catch {
  // URLs, database errors, assertion payloads and responses can contain private material.
  console.error("FAIL at " + step);
  process.exitCode = 1;
} finally {
  try {
    await cleanup();
  } catch {
    console.error("FAIL rehearsal cleanup. Inspect only this run's test data in the isolated database.");
    process.exitCode = 1;
  }
  await db.$disconnect();
}
