import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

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
  const actor = randomUUID(), viewer = randomUUID(), peer = randomUUID();
  const school = "TUM", code = randomUUID().toUpperCase();
  const counters = new Set<string>();
  const fault = { receipt: false };
  const courseIds: string[] = [];
  t.after(async () => {
    slot.prisma = previous;
    process.env = env;
    try {
      await db.course.deleteMany({ where: { id: { in: courseIds } } });
      await db.chatRealtimeEvent.deleteMany({ where: { conversationKind: "COURSE", conversationId: { in: courseIds } } });
      await db.apiRateLimitCounter.deleteMany({ where: { id: { in: [...counters] } } });
      await db.user.deleteMany({ where: { id: { in: [actor, viewer, peer] } } });
    } finally {
      await db.$disconnect();
    }
  });
  process.env = { ...env, NODE_ENV: "test", ACCESS_TOKEN_SECRET: randomUUID(), NEXT_PUBLIC_APP_URL: "http://localhost" };
  for (const name of Object.keys(process.env)) {
    if (name.endsWith("BLOB_READ_WRITE_TOKEN") || /^(APNS|VAPID|RESEND)_/.test(name)) delete process.env[name];
  }
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("No external delivery"); });
  t.after(() => { assert.equal(network.mock.callCount(), 0); });
  const headers = new Headers();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => headers);
  slot.prisma = db.$extends({ query: {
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
        if (fault.receipt) throw new Error("Injected profile receipt failure");
        return saved;
      },
    },
  } });

  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { PATCH } = await import("../../app/api/v1/me/profile/route");
  const { GET: detail } = await import("../../app/api/v1/courses/[courseId]/route");
  const { GET: messages } = await import("../../app/api/v1/courses/[courseId]/messages/route");
  const tokens = new Map<string, string>();
  const course = await db.course.create({ data: {
    name: "Course " + code, code, identityCode: code, school, semesterLabel: "WS 2026/27",
  } });
  const courseId = course.id;
  courseIds.push(courseId);
  for (const id of [actor, viewer, peer]) {
    const familyId = randomUUID(), expiresAt = new Date(Date.now() + 600_000);
    await db.user.create({ data: {
      id, school, username: "qa_" + id.slice(0, 10), nickname: "Student " + id.slice(0, 10),
      hashedPassword: "unused", onboardingComplete: true, discoverByCourse: false,
      sessions: { create: { tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt } },
    } });
    await db.userCourse.create({ data: {
      userId: id, courseId, intentions: ["STUDY_TOGETHER"], activeUntil: expiresAt,
      sessions: { create: { weekday: "MON", startMinute: 600, endMinute: 660, location: "Test room" } },
    } });
    tokens.set(id, (await signAccessToken(id, { kind: "IOS", familyId })).token);
  }
  function request(id: string, path: string, init?: RequestInit) {
    headers.set("authorization", "Bearer " + tokens.get(id)!);
    return new Request("http://localhost/api/v1/" + path, { ...init, headers: { ...init?.headers, authorization: headers.get("authorization")! } });
  }
  const patch = (change: Record<string, unknown>, key: string = randomUUID()) => PATCH(request(actor, "me/profile", {
    method: "PATCH", body: JSON.stringify(change), headers: { "Content-Type": "application/json", "Idempotency-Key": key },
  }));
  const read = async (id: string = viewer, chat = false) => {
    const route = chat ? messages : detail;
    return route(request(id, "courses/" + courseId + (chat ? "/messages" : "")), { params: Promise.resolve({ courseId }) });
  };
  const roster = async (id: string = viewer) => data(await read(id));
  const history = async () => data(await read(viewer, true));
  const seed = (senderId: string, body: string, extra: { createdAt?: Date; deletedAt?: Date } = {}) =>
    db.courseRoomMessage.create({ data: { courseId, senderId, body, ...extra } });
  return { db, courseId, actor, viewer, peer, fault, patch, read, roster, history, seed };
}

async function data(response: Response) {
  assert.equal(response.status, 200);
  return (await response.json()).data;
}

function members(detail: { members: Array<{ userId: string }> }) {
  return detail.members.map(member => member.userId).sort();
}

test("UC14.7 failed roster save rolls back, then retry and discovery settings preserve schedules and authored messages", options, async t => {
  const { actor, viewer, peer, fault, patch, roster, history, seed } = await setup(t);
  const original = await roster(actor);
  const note = await seed(actor, "The exercise starts at ten");
  const key = randomUUID();
  fault.receipt = true;
  assert.equal((await patch({ hideFromCourseMembers: true }, key)).status, 500);
  assert.deepEqual(members(await roster()), [actor, peer].sort());
  fault.receipt = false;
  for (const [hide, discover] of [[true, false], [true, true], [false, true], [false, false]] as const) {
    const saved = await data(await patch(
      hide && !discover ? { hideFromCourseMembers: true } : { hideFromCourseMembers: hide, hideFromDiscovery: discover },
      hide && !discover ? key : randomUUID(),
    ));
    assert.equal(saved.privacy.hideFromCourseMembers, hide);
    assert.equal(saved.privacy.hideFromDiscovery, discover);
    assert.equal(saved.privacy.discoverByCourse, false);
    const detail = await roster();
    assert.deepEqual(members(detail), hide ? [peer] : [actor, peer].sort());
    assert.equal(detail.course.memberCount, 3);
    assert.equal(detail.chat.unreadCount, 1);
    const mine = await roster(actor);
    assert.deepEqual(mine.membership, original.membership);
    assert.deepEqual(members(mine), [viewer, peer].sort());
    assert.ok(mine.course.viewer.enrolled && mine.chat.available);
    const chat = await history();
    assert.equal(chat.conversation.memberCount, 3);
    assert.equal(chat.messages.length, 1);
    assert.equal(chat.messages[0].id, note.id);
    assert.equal(chat.messages[0].sender.id, actor);
    assert.equal(chat.messages[0].body, note.body);
  }
});

test("UC14.7 showing a profile again after moving schools cannot restore the former roster or chat access", options, async t => {
  const { actor, peer, patch, read, roster } = await setup(t);
  await data(await patch({ hideFromCourseMembers: true }));
  assert.equal((await data(await patch({ school: "LMU" }))).schoolChange.archivedCourseCount, 1);
  await data(await patch({ hideFromCourseMembers: false }));
  const detail = await roster();
  assert.deepEqual(members(detail), [peer]);
  assert.equal(detail.course.memberCount, 2);
  const former = await roster(actor);
  assert.deepEqual(members(former), []);
  assert.equal(former.chat.available, false);
  assert.equal(former.course.viewer.enrolled, false);
  assert.equal((await read(actor, true)).status, 404);
});

for (const reason of ["blocked by viewer", "blocked viewer", "moderated"] as const) {
  test("UC14.7 " + reason + " removes a sender from the roster, history and unread count", options, async t => {
    const { db, actor, peer, viewer, roster, seed, history, courseId } = await setup(t);
    const cursor = new Date("2025-01-03T00:00:00Z");
    await db.userCourse.update({ where: { userId_courseId: { userId: viewer, courseId } }, data: { courseChatReadAt: cursor } });
    await seed(peer, "Read", { createdAt: new Date(cursor.getTime() - 86_400_000) });
    const time = (second: number) => new Date(cursor.getTime() + 1_000 * second);
    await seed(peer, "Deleted", { deletedAt: time(2), createdAt: time(1) });
    await seed(viewer, "My own message", { createdAt: time(3) });
    const visible = await seed(peer, "Still visible", { createdAt: time(4) });
    const hidden = await seed(actor, "Not visible when blocked", { createdAt: time(5) });
    const { getInboxMergeBundle, getInboxUnreadTotal } = await import("../../lib/queries/inbox-merge");
    const preview = async () => {
      const { merged, unreadTotal } = await getInboxMergeBundle(viewer);
      assert.equal(unreadTotal, await getInboxUnreadTotal(viewer));
      const item = merged.find(row => row.kind === "course" && row.course.id === courseId);
      assert.ok(item?.kind === "course");
      assert.equal(item.unreadCount, unreadTotal);
      return item.last;
    };
    assert.equal((await preview())?.id, hidden.id);
    assert.equal((await roster()).chat.unreadCount, 2);
    if (reason === "moderated") {
      await db.moderationBlock.create({ data: { userId: actor, createdByEmail: "qa@example.invalid" } });
    } else {
      const byViewer = reason === "blocked by viewer";
      await db.block.create({ data: { blockerId: byViewer ? viewer : actor, blockedId: byViewer ? actor : viewer } });
    }
    const detail = await roster();
    assert.deepEqual(members(detail), [peer]);
    assert.equal(detail.course.memberCount, 3);
    const chat = await history();
    assert.ok(!JSON.stringify(chat.messages).includes(actor));
    assert.ok(chat.messages.some((item: { body: string }) => item.body === "Still visible"));
    const latest = await preview();
    assert.ok(latest);
    assert.equal(latest.id, visible.id);
    assert.equal(latest.sender.id, peer);
    assert.deepEqual(Object.keys(latest.sender).sort(), ["avatarUrl", "id", "nickname", "username"]);
    assert.equal(detail.chat.unreadCount, 1);
    await db.userCourse.update({ where: { userId_courseId: { userId: viewer, courseId } }, data: { courseChatReadAt: time(4) } });
    assert.equal(await getInboxUnreadTotal(viewer), 0);
    assert.equal((await roster()).chat.unreadCount, 0);
    const own = await seed(viewer, "My new message", { createdAt: time(6) });
    assert.equal((await preview())?.id, own.id);
    await db.courseRoomMessage.update({ where: { id: own.id }, data: { deletedAt: time(7) } });
    const tombstone = await preview();
    assert.ok(tombstone?.deletedAt);
    assert.equal(tombstone.body, "");
    assert.equal(await getInboxUnreadTotal(viewer), 0);
  });
}

test("UC14.7 a busy course never displaces a quiet course's last visible message in the inbox", options, async t => {
  const { db, courseId, viewer, peer } = await setup(t);
  const { getInboxMergeBundle } = await import("../../lib/queries/inbox-merge");
  const quiet = await db.course.create({ data: {
    name: "Quiet " + randomUUID(), school: "TUM", semesterLabel: "WS 2026/27",
    members: { create: [viewer, peer].map(userId => ({ userId, intentions: [] })) },
  } });
  try {
    const first = await db.courseRoomMessage.create({ data: {
      courseId: quiet.id, senderId: peer, body: "Quiet course", createdAt: new Date("2025-01-03T00:00:00Z"),
    } });
    await db.courseRoomMessage.createMany({
      data: Array.from({ length: 401 }, (_, index) => ({
        courseId, senderId: peer, body: "Busy " + index, createdAt: new Date(first.createdAt.getTime() + 1_000 + index),
      })),
    });
    const { merged, unreadTotal } = await getInboxMergeBundle(viewer);
    const rows = merged.filter(row => row.kind === "course");
    const busyRow = rows.find(row => row.course.id === courseId);
    const quietRow = rows.find(row => row.course.id === quiet.id);
    assert.ok(quietRow?.last, "Quiet course lost its only visible message");
    assert.ok(busyRow?.last, "Busy course lost its latest visible message");
    assert.equal(quietRow.last.id, first.id);
    assert.equal(busyRow.last.body, "Busy 400");
    assert.equal(busyRow.unreadCount, 401);
    assert.equal(quietRow.unreadCount, 1);
    assert.deepEqual(rows.map(row => row.course.id), [courseId, quiet.id]);
    assert.equal(unreadTotal, 402);
  } finally {
    await db.course.delete({ where: { id: quiet.id } });
    await db.chatRealtimeEvent.deleteMany({ where: { conversationKind: "COURSE", conversationId: quiet.id } });
  }
});

test("UC14.7 toggling course visibility cannot erase a concurrent graduation year", options, async t => {
  const { db, actor } = await setup(t);
  const { updateNativeCurrentProfile } = await import("../../lib/api/v1/profile-service");
  const user = await db.user.update({
    where: { id: actor }, data: { studentStatus: "CURRENT_STUDENT", semester: 5 },
  });
  // Another device graduates between authentication and the privacy change.
  await db.user.update({ where: { id: actor }, data: { studentStatus: "ALUMNI", semester: null, graduationYear: 2026 } });
  await db.$transaction(tx => updateNativeCurrentProfile({
    user, values: { hideFromCourseMembers: true }, locale: "en", tx,
  }));
  const saved = await db.user.findUniqueOrThrow({ where: { id: actor } });
  assert.equal(saved.hideFromCourseMembers, true);
  assert.equal(saved.studentStatus, "ALUMNI");
  assert.equal(saved.graduationYear, 2026);
  assert.equal(saved.semester, null);
});

for (const legacy of [false, true]) {
  test("UC14.7 privacy retries show the current choices after another edit " + (legacy ? "(old receipt)" : "(new receipt)"), options, async t => {
    const { db, actor, patch } = await setup(t);
    const key = randomUUID();
    const update = { hideFromCourseMembers: true };
    const first = await data(await patch(update, key));
    assert.equal(first.privacy.hideFromCourseMembers, true);
    const record = await db.apiIdempotencyRecord.findFirstOrThrow({
      where: { scope: "native-profile-update", owner: { userId: actor } },
    });
    if (legacy) {
      await db.apiIdempotencyRecord.update({ where: { id: record.id }, data: { responseBody: first } });
    }
    await db.user.update({ where: { id: actor }, data: { hideFromCourseMembers: false, hideFromDiscovery: true } });
    const retry = await patch(update, key);
    assert.equal(retry.headers.get("Idempotency-Replayed"), "true");
    const fresh = await data(retry);
    assert.equal(fresh.id, actor);
    assert.equal(fresh.privacy.hideFromCourseMembers, false);
    assert.equal(fresh.privacy.hideFromDiscovery, true);
    const current = await db.user.findUniqueOrThrow({ where: { id: actor } });
    assert.equal(current.hideFromCourseMembers, false);
    if (!legacy) assert.deepEqual(record.responseBody, { id: actor });
    assert.equal((await patch({ hideFromCourseMembers: false }, key)).status, 409);
  });
}
