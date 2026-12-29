import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const originalResolve = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : originalResolve.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const target = url && URL.canParse(url) ? new URL(url) : null;
const local = target && ["postgres:", "postgresql:"].includes(target.protocol)
  && ["localhost", "127.0.0.1"].includes(target.hostname) && target.port && /^\/sideseat_[a-z0-9_]+_test$/.test(target.pathname)
  && [...target.searchParams.keys()].every(key => key === "schema");

async function accounts(t: TestContext) {
  process.env.ACCESS_TOKEN_SECRET = randomUUID();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const headers = new Headers({ "content-type": "application/json" });
  t.mock.method(next, "headers", async () => headers);
  const cookies = new Map<string, string>();
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
    set: (name: string, value: string) => cookies.set(name, value),
    delete: (name: string) => cookies.delete(name),
  }));
  const { prisma } = await import("../../lib/db/prisma");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const ids: string[] = [];
  t.after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });
  async function account() {
    const user = await prisma.user.create({ data: {
      username: "qa_" + randomUUID().slice(0, 12), nickname: "Shared name",
      hashedPassword: "unused", onboardingComplete: true,
    } });
    ids.push(user.id);
    return user;
  }
  async function authenticate(id: string) {
    const session = await prisma.session.create({ data: {
      userId: id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 600_000),
    } });
    headers.set("authorization", "Bearer " + (await signAccessToken(id, { kind: "WEB", sessionId: session.id })).token);
    return session.id;
  }
  async function usePhone({ userId, familyId }: { userId: string; familyId: string | null }) {
    assert(familyId);
    headers.set("authorization", "Bearer " + (await signAccessToken(userId, { kind: "IOS", familyId })).token);
  }
  return { prisma, headers, cookies, authenticate, usePhone, account, a: await account(), b: await account() };
}

test("A signed-in iOS device can register again, and late logout cannot revoke a replacement binding", { skip: !local }, async t => {
  const { prisma, headers, authenticate, usePhone, a, b } = await accounts(t);
  const route = await import("../../app/api/v1/push/devices/route");
  const endpoint = "http://localhost/api/v1/push/devices";
  const token = randomUUID();
  const deviceId = randomUUID();
  const revocationKey = randomUUID();
  const device = { token, platform: "ios", environment: "sandbox", deviceId, revocationKey };
  const register = (data: object) => route.POST(new Request(endpoint, { method: "POST", headers, body: JSON.stringify(data) }));
  const remove = (key?: string) => route.DELETE(new Request(endpoint, {
    method: "DELETE", headers, body: JSON.stringify({ token, revocationKey: key }),
  }));
  const session = (userId: string) => prisma.session.create({ data: {
    userId, tokenHash: randomUUID(), clientKind: "IOS", deviceId, familyId: randomUUID(),
    expiresAt: new Date(Date.now() + 600_000), familyExpiresAt: new Date(Date.now() + 600_000),
  } });
  const bindings = () => prisma.nativePushDevice.findMany({
    where: { token }, select: { userId: true, revocationHash: true },
  });
  const digest = (key: string) => createHash("sha256").update(key).digest("hex");
  const replacement = randomUUID();
  const freshKey = randomUUID();
  const legacyIds = [revocationKey, freshKey, replacement].map(key => digest(token + ":" + digest(key)));
  t.after(async () => { await prisma.nativePushRegistration.deleteMany({ where: { id: { in: legacyIds } } }); });

  await authenticate(a.id);
  assert.equal((await register(device)).status, 401);
  const current = await session(a.id);
  assert.equal((await register(device)).status, 401);
  await usePhone(current);
  assert.equal((await register({ ...device, deviceId: randomUUID() })).status, 401);
  assert.deepEqual(await bindings(), []);
  assert.equal((await register(device)).status, 201);
  assert.equal((await register(device)).status, 201);
  assert.deepEqual(await bindings(), [{ userId: a.id, revocationHash: digest(revocationKey) }]);
  assert.equal((await remove()).status, 200);
  assert.deepEqual(await bindings(), []);
  assert.equal((await register(device)).status, 409);
  assert.equal((await register({ ...device, revocationKey: freshKey })).status, 201);

  await prisma.session.update({ where: { id: current.id }, data: { revokedAt: new Date() } });
  const replacementPhone = await session(b.id);
  await usePhone(replacementPhone);
  assert.equal((await register({ ...device, revocationKey: replacement })).status, 201);
  await usePhone(current);
  assert.equal((await register(device)).status, 401);
  assert.equal((await remove()).status, 401);
  await usePhone(await session(a.id));
  assert.equal((await remove()).status, 200);
  headers.delete("authorization");
  assert.equal((await remove()).status, 401);
  assert.equal((await remove(revocationKey)).status, 200);
  assert.deepEqual(await bindings(), [{ userId: b.id, revocationHash: digest(replacement) }]);
  assert.equal((await remove(replacement)).status, 200);
  assert.equal((await remove(replacement)).status, 200);
  assert.deepEqual(await bindings(), []);

  await usePhone(replacementPhone);
  assert.equal((await register({ ...device, revocationKey: replacement })).status, 409);
  assert.equal((await register({ token, platform: "ios" })).status, 201);
  assert.deepEqual(await bindings(), [{ userId: b.id, revocationHash: null }]);
});

test("A push generation cannot survive an earlier revoke, race, token rotation, or a later login", { skip: !local }, async t => {
  const { prisma, headers, usePhone, a, b } = await accounts(t);
  const route = await import("../../app/api/v1/push/devices/route");
  const capacitor = await import("../../app/api/push/native-register/route");
  const { activeIosDevices } = await import("../../lib/push/lease");
  const endpoint = "http://localhost/api/v1/push/devices";
  const token = randomUUID(), deviceId = randomUUID(), installationId = randomUUID();
  const id = createHash("sha256").update("installation:" + installationId).digest("hex");
  t.after(async () => { await prisma.nativePushRegistration.deleteMany({ where: { id } }); });
  const register = (data: object) => route.POST(new Request(endpoint, { method: "POST", headers, body: JSON.stringify(data) }));
  // The pending removal is replayed without any bearer or cookie.
  const remove = (data: object) => route.DELETE(new Request(endpoint, {
    method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  }));
  const issued = (generation: number) => ({
    token, platform: "ios", environment: "sandbox", deviceId, installationId, generation, revocationKey: randomUUID(),
  });
  const session = (userId: string, familyId: string = randomUUID()) => prisma.session.create({ data: {
    userId, tokenHash: randomUUID(), clientKind: "IOS", deviceId, familyId,
    expiresAt: new Date(Date.now() + 600_000), familyExpiresAt: new Date(Date.now() + 600_000),
  } });
  const device = () => prisma.nativePushDevice.findUnique({ where: { token } });
  const state = () => prisma.nativePushRegistration.findUniqueOrThrow({ where: { id } });
  const first = issued(1), second = issued(2), third = issued(3);
  const aSession = await session(a.id);
  await usePhone(aSession);
  assert.equal((await register({ ...first, generation: 0 })).status, 422);
  assert.equal((await register({ ...first, generation: undefined })).status, 422);
  assert.equal((await register({ ...first, revocationKey: undefined })).status, 422);
  assert.equal((await register({ ...first, deviceId: undefined })).status, 422);
  assert.equal((await remove({ ...first, installationId: undefined })).status, 422);
  assert.equal((await remove(second)).status, 200);
  assert.equal((await register(first)).status, 409);
  assert.equal((await register(second)).status, 409);
  assert.equal(await device(), null);
  const tombstone = await state();
  assert(tombstone.revokedAt);
  for (const secret of [token, deviceId, installationId, second.revocationKey, a.id]) {
    assert(!JSON.stringify(tombstone).includes(secret));
  }
  const [write, drop] = await Promise.all([register(third), remove(third)]);
  assert([201, 409].includes(write.status));
  assert.equal(drop.status, 200);
  assert.equal((await register(third)).status, 409);
  assert.equal(await device(), null);

  const fourth = issued(4);
  assert.equal((await register(fourth)).status, 201);
  const priorId = (await device())!.id;
  await prisma.nativePushDevice.update({ where: { token }, data: { leaseExpiresAt: new Date(0) } });
  assert.equal((await activeIosDevices(prisma, a.id)).length, 0);
  const start = Date.now();
  assert.equal((await register(fourth)).status, 201);
  const renewed = (await device())!;
  assert.equal(renewed.id, priorId);
  assert(renewed.leaseExpiresAt.getTime() >= start + 30 * 86_400_000);
  assert.deepEqual((await activeIosDevices(prisma, a.id)).map(row => row.id), [priorId]);

  // Both accounts still have valid sessions. The installation's counter,
  // not a revoked access token, prevents the old account reclaiming the token.
  const fifth = issued(5);
  const bSession = await session(b.id);
  await usePhone(bSession);
  assert.equal((await register(fourth)).status, 409);
  assert.equal((await register(fifth)).status, 201);
  assert.equal((await device())?.userId, b.id);
  assert.notEqual((await device())?.id, priorId);
  assert.equal((await remove(fourth)).status, 200);
  assert.equal((await remove({ ...fifth, revocationKey: randomUUID() })).status, 200);
  await usePhone(aSession);
  assert.equal((await register(fourth)).status, 409);
  assert.equal((await register({ token, platform: "ios", deviceId })).status, 409);
  assert.equal((await capacitor.POST(new Request(endpoint, {
    method: "POST", headers, body: JSON.stringify({ token, platform: "ios" }),
  }))).status, 409);
  assert.equal((await activeIosDevices(prisma, a.id)).length, 0);
  assert.equal((await activeIosDevices(prisma, b.id)).length, 1);
  await usePhone(bSession);
  await prisma.session.update({ where: { id: bSession.id }, data: { revokedAt: new Date() } });
  assert.equal((await activeIosDevices(prisma, b.id)).length, 0);
  assert.equal((await register(fifth)).status, 401);
  const rotated = await session(b.id, bSession.familyId!);
  assert.equal((await register(fifth)).status, 201);
  assert.equal((await activeIosDevices(prisma, b.id)).length, 1);
  await prisma.session.update({ where: { id: rotated.id }, data: { revokedAt: new Date() } });
  await usePhone(await session(b.id));
  assert.equal((await register(fifth)).status, 409);
  const next = { ...issued(6), token: randomUUID() };
  assert.equal((await register(next)).status, 201);
  assert.equal(await device(), null);
  assert.equal((await remove(fifth)).status, 200);
  assert.deepEqual((await activeIosDevices(prisma, b.id)).map(row => row.token), [next.token]);
  assert.equal((await remove(next)).status, 200);
  assert.equal((await register(next)).status, 409);
  assert.equal((await activeIosDevices(prisma, b.id)).length, 0);
});

test("Web push renewal verifies both keys and ownership; sign-out cleanup cannot be undone by late renewal", { skip: !local }, async t => {
  const { prisma, headers, authenticate, a, b } = await accounts(t);
  const route = await import("../../app/api/push/subscribe/route");
  const subscription = { userId: a.id, endpoint: "https://fcm.googleapis.com/fcm/send/qa-" + randomUUID(), keys: { p256dh: randomUUID(), auth: randomUUID() } };
  const request = (method: string, data = subscription) => new Request("http://localhost/api/push/subscribe", {
    method, headers, body: JSON.stringify(data),
  });
  const renew = async (data = subscription) => (await (await route.PATCH(request("PATCH", data))).json()).data.saved;
  const row = () => prisma.pushSubscription.findUniqueOrThrow({ where: { endpoint: subscription.endpoint } });
  assert.equal((await route.PATCH(request("PATCH"))).status, 401);
  const tabSession = await authenticate(a.id);
  headers.set("X-SideSeat-Web-Session", tabSession);
  assert.equal((await route.POST(request("POST"))).status, 201);
  const initial = await row();
  const originalAuthorization = headers.get("authorization")!;
  const soon = new Date(Date.now() + 3600_000);
  await prisma.pushSubscription.update({ where: { id: initial.id }, data: { leaseExpiresAt: soon } });
  headers.set("X-SideSeat-Web-Session", await authenticate(b.id));
  assert.equal(await renew({ ...subscription, userId: b.id }), false);
  headers.set("X-SideSeat-Web-Session", await authenticate(a.id));
  assert.equal(await renew(), false);
  headers.set("authorization", originalAuthorization);
  headers.set("X-SideSeat-Web-Session", tabSession);
  assert.equal(await renew({ ...subscription, keys: { ...subscription.keys, auth: randomUUID() } }), false);
  assert.equal((await row()).leaseExpiresAt.getTime(), soon.getTime());
  const start = Date.now();
  assert.equal(await renew(), true);
  assert((await row()).leaseExpiresAt.getTime() >= start + 30 * 86_400_000);
  await prisma.pushSubscription.update({ where: { id: initial.id }, data: { leaseExpiresAt: new Date(0) } });
  assert.equal(await renew(), false);
  assert.equal((await route.POST(request("POST"))).status, 201);
  assert.equal(await renew(), true);
  assert.equal((await route.DELETE(request("DELETE"))).status, 200);
  assert.equal(await renew(), false);
});

test("Refresh cookies resolve in one query even when account deletion races a page refresh", { skip: !local }, async t => {
  const { PrismaClient } = await import("@prisma/client");
  const { getSessionUser } = await import("../../lib/auth/session");
  const { REFRESH_COOKIE_NAME, LEGACY_SESSION_COOKIE_NAME } = await import("../../lib/constants/app");
  const db = new PrismaClient({ log: [{ level: "query", emit: "event" }] });
  const globals = globalThis as { prisma?: unknown };
  const previous = globals.prisma;
  globals.prisma = db;
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const cookies = new Map<string, string>();
  const headers = new Headers();
  t.mock.method(next, "headers", async () => headers);
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
    delete: (name: string) => cookies.delete(name),
  }));
  const id = randomUUID();
  t.after(async () => {
    globals.prisma = previous;
    await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  });
  const current = randomUUID(), old = randomUUID(), expired = randomUUID();
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  await db.user.create({ data: {
    id, username: id.slice(0, 15), hashedPassword: "unused", onboardingComplete: true,
    sessions: { create: [current, old, expired].map(value => ({
      tokenHash: hash(value), expiresAt: new Date(value === expired ? 0 : Date.now() + 120_000),
    })) },
  } });
  let selects = 0;
  db.$on("query", event => { if (event.query.startsWith("SELECT")) selects++; });
  cookies.set(LEGACY_SESSION_COOKIE_NAME, old);
  assert.equal((await getSessionUser())?.id, id);
  assert.equal(selects, 1);
  cookies.set(REFRESH_COOKIE_NAME, expired);
  assert.equal(await getSessionUser(), null);
  assert.equal(cookies.size, 0);
  assert.equal(await db.session.count({ where: { userId: id } }), 2);
  assert.equal(await db.session.count({ where: { tokenHash: hash(expired) } }), 0);
  cookies.set(REFRESH_COOKIE_NAME, current);
  assert.equal((await getSessionUser())?.id, id);
  const results = await Promise.all([
    getSessionUser(),
    db.user.delete({ where: { id } }).then(() => null),
    getSessionUser(),
  ]);
  assert(results.every(value => value === null || value.id === id));
  assert.equal(await getSessionUser(), null);
  assert.equal(cookies.size, 0);
  assert.equal(await db.session.count({ where: { userId: id } }), 0);
});

test("Both direct chat receipts require a message ID and keep reading available to older clients", { skip: !local }, async t => {
  const { prisma, headers, authenticate, a, b } = await accounts(t);
  const history = await import("../../app/api/v1/connections/[connectionId]/messages/route");
  const read = await import("../../app/api/v1/connections/[connectionId]/read/route");
  const webRead = await import("../../app/api/connections/[connectionId]/read/route");
  const { inboxDirectUnreadCounts } = await import("../../lib/queries/inbox-unread-counts");
  const { id } = await prisma.connection.create({ data: { userAId: a.id, userBId: b.id } });
  const params = Promise.resolve({ connectionId: id });
  const base = `http://localhost/api/v1/connections/${id}/`;
  const page = (suffix = "") => history.GET(new Request(base + "messages" + suffix, { headers }), { params });
  const unread = async () => (await inboxDirectUnreadCounts(a.id, [id])).get(id) ?? 0;
  await authenticate(a.id);
  const send = (body: string) => prisma.message.create({ data: { connectionId: id, senderId: b.id, body } });
  for (const [route, endpoint] of [[read, base + "read"], [webRead, base.replace("/v1/", "/") + "read"]] as const) {
    const receipt = (body?: string) => route.POST(new Request(endpoint, { method: "POST", headers, body }), { params });
    const first = await send("First");
    assert.equal((await page()).status, 200);
    const later = await send("Later");
    assert.equal((await page("?readCursor=message")).status, 200);
    for (const body of [undefined, "", "{}", '{"lastReadMessageId":""}', '{"lastReadMessageId":"   "}']) {
      const response = await receipt(body);
      assert.equal(response.status, 422);
      const payload = await response.json();
      const issue = route === read ? payload.error : { code: payload.code, message: payload.error };
      assert.equal(issue.code, "CLIENT_UPDATE_REQUIRED");
      assert.match(issue.message, /Update SideSeat.*send and receive/);
      if (route === read) {
        assert.equal(issue.field, "lastReadMessageId");
        assert.equal(issue.retryable, false);
      }
    }
    for (const invalid of ["{", "null", '{"lastReadMessageId":123}', '{"lastReadMessageId":"bad id"}', '{"unexpected":true}']) {
      const response = await receipt(invalid);
      assert.equal(response.status, 422);
      const payload = await response.json();
      assert.equal((route === read ? payload.error : payload).code, "INVALID_REQUEST");
    }
    assert.equal((await receipt('{"lastReadMessageId":"missing"}')).status, 404);
    assert.equal(await unread(), 2);
    assert.equal((await page()).status, 200);
    assert.equal((await receipt(JSON.stringify({ lastReadMessageId: first.id }))).status, 200);
    assert.equal((await receipt()).status, 422);
    assert.equal(await unread(), 1);
    assert.equal((await receipt(JSON.stringify({ lastReadMessageId: later.id }))).status, 200);
    assert.equal(await unread(), 0);
  }
  assert.equal(await prisma.legacyReadSnapshot.count({ where: { connectionId: id } }), 0);
});

test("An in-flight read receipt cannot mark a closed or deleted conversation", { skip: !local }, async t => {
  const { prisma, a, b, account } = await accounts(t);
  const { markDirectConversationRead } = await import("../../lib/chat/direct-message-read-service");
  const { id } = await prisma.connection.create({ data: { userAId: a.id, userBId: b.id } });
  const { id: messageId } = await prisma.message.create({ data: { connectionId: id, senderId: a.id, body: "Visible" } });
  assert.equal(await markDirectConversationRead(id, (await account()).id, messageId), null);
  const receipt = await markDirectConversationRead(id, b.id, messageId);
  assert.ok(receipt);
  const where = { id };
  const existing = await prisma.connection.findUniqueOrThrow({ where });
  assert.equal(existing.readByAAt, null);
  assert.deepEqual(existing.readByBAt, receipt.readAt);

  // Deterministically finish each operation between the lookup and the write.
  for (const action of ["close", "delete"]) {
    if (action === "delete") {
      await prisma.connection.update({ where, data: { status: "ACTIVE" } });
    }
    let intercepted = false;
    const connection = new Proxy(prisma.connection, {
      get(target, key) {
        if (key !== "findFirst" || intercepted) return Reflect.get(target, key);
        return new Proxy(target.findFirst, {
          async apply(method, receiver, args) {
            const found = await Reflect.apply(method, receiver, args);
            assert.ok(found);
            intercepted = true;
            if (action === "close") {
              await prisma.connection.update({ where, data: { status: "ENDED" } });
            } else {
              await prisma.connection.delete({ where });
            }
            return found;
          },
        });
      },
    });
    assert.equal(await markDirectConversationRead(id, a.id, messageId, { connection, message: prisma.message }), null);
    const current = await prisma.connection.findUnique({ where });
    if (action === "close") assert.equal(current?.readByAAt, null);
    else assert.equal(current, null);
  }
});

test("Switching conversations before reporting a withdrawn message keeps its original thread and author", { skip: !local }, async t => {
  const { prisma, headers, authenticate, account, a, b } = await accounts(t);
  const c = await account();
  const reports = await import("../../app/api/reports/route");
  const thread = await prisma.connection.create({ data: { userAId: a.id, userBId: b.id } });
  const unrelated = await prisma.connection.create({ data: { userAId: a.id, userBId: c.id } });
  const original = await prisma.message.create({ data: {
    senderId: b.id, connectionId: thread.id, body: "old content", deletedAt: new Date(),
  } });
  await authenticate(a.id);
  const write = () => reports.POST(new Request("http://localhost/api/reports", {
    method: "POST", headers,
    body: JSON.stringify({
      messageId: original.id, connectionId: unrelated.id, reportedUserId: c.id, reason: "SPAM",
    }),
  }));
  assert.equal((await write()).status, 201);
  const saved = await prisma.report.findFirstOrThrow({ where: { reporterId: a.id } });
  assert.equal(saved.reportedUserId, b.id);
  assert.equal(saved.connectionId, thread.id);
  assert.equal(saved.messageId, original.id);
  await authenticate(c.id);
  assert.equal((await write()).status, 404);
  assert.equal(await prisma.report.count({ where: { messageId: original.id } }), 1);
});

test("A stale unblock or a lost receipt cannot delete a later block of the same peer", { skip: !local }, async t => {
  const { prisma, headers, authenticate, a, b } = await accounts(t);
  const route = await import("../../app/api/v1/me/blocks/[blockedId]/route");
  await authenticate(a.id);
  const pair = { blockerId: a.id, blockedId: b.id };
  const remove = (query: string, key = randomUUID()) => {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("Idempotency-Key", key);
    return route.DELETE(new Request("http://localhost/api/v1/me/blocks/" + b.id + query, {
      method: "DELETE", headers: requestHeaders,
    }), { params: Promise.resolve({ blockedId: b.id }) });
  };
  const first = await prisma.block.create({ data: pair });
  const key = randomUUID();
  const selected = "?blockId=" + first.id;
  assert.equal((await remove(selected, key)).status, 200);
  const replacement = await prisma.block.create({ data: pair });
  const replay = await remove(selected, key);
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
  assert.equal((await remove("?blockId=" + replacement.id, key)).status, 409);
  assert.equal((await remove(selected)).status, 404);
  assert.equal((await remove("?blockId=")).status, 422);
  assert.equal((await remove(selected + "&blockId=" + replacement.id)).status, 422);
  assert.equal((await prisma.block.findFirstOrThrow({ where: pair })).id, replacement.id);
  // Clients that predate conditional deletes can still unblock and replay.
  const legacyKey = randomUUID();
  assert.equal((await remove("", legacyKey)).status, 200);
  assert.equal((await remove("", legacyKey)).headers.get("Idempotency-Replayed"), "true");
  assert.equal(await prisma.block.count({ where: pair }), 0);
});

test("Unblocking one of two namesakes preserves the other blocks and never reopens a direct conversation", { skip: !local }, async t => {
  const { prisma, headers, authenticate, account, a, b } = await accounts(t);
  const namesake = await account();
  const { installPairPeerBlock } = await import("../../lib/api/v1/pair-block-transaction");
  const { unblockUserForActor } = await import("../../lib/api/v1/blocks-service");
  const blocks = await import("../../app/api/v1/me/blocks/route");
  const messages = await import("../../app/api/v1/connections/[connectionId]/messages/route");
  const { id: connectionId } = await prisma.connection.create({ data: {
    userAId: a.id, userBId: b.id, messages: { create: { senderId: a.id, body: "old message" } },
  } });
  const history = () => messages.GET(new Request("http://localhost/api/v1/connections/" + connectionId + "/messages", { headers }),
    { params: Promise.resolve({ connectionId }) });
  async function list() {
    const response = await blocks.GET(new Request("http://localhost/api/v1/me/blocks", { headers }));
    assert.equal(response.status, 200);
    return (await response.json()).data.blocks;
  }
  async function block(userId: string, blockedId: string) {
    const result = await prisma.$transaction(tx => installPairPeerBlock(tx, {
      userId, blockedId, connectionId, reason: "private reason", endedAt: new Date(),
    }));
    assert.equal(result.kind, "blocked");
  }
  const unblock = (blockerId: string, blockedId: string) => unblockUserForActor({ db: prisma, blockerId, blockedId });

  await authenticate(a.id);
  assert.equal((await history()).status, 200);
  await block(a.id, b.id);
  const row = await prisma.block.findFirstOrThrow({ where: { blockerId: a.id } });
  assert.deepEqual(await list(), [{
    id: row.id, blockedId: b.id, nickname: b.nickname, username: b.username,
    avatarUrl: b.avatarUrl, createdAt: row.createdAt.toISOString(),
  }]);
  // Same nickname, avatar and block time. Only the handle and ID disambiguate them.
  const second = await prisma.block.create({ data: {
    blockerId: a.id, blockedId: namesake.id, createdAt: row.createdAt,
  } });
  const retained = {
    id: second.id, blockedId: namesake.id, nickname: namesake.nickname,
    username: namesake.username, avatarUrl: namesake.avatarUrl, createdAt: second.createdAt.toISOString(),
  };
  assert.deepEqual(new Set((await list()).map((entry: { username: string }) => entry.username)),
    new Set([b.username, namesake.username]));
  await authenticate(b.id);
  assert.deepEqual(await list(), []);
  assert.equal(await unblock(b.id, a.id), null);
  await block(b.id, a.id);
  await authenticate(a.id);
  assert.deepEqual(await unblock(a.id, b.id), { unblocked: true, blockedId: b.id });
  assert.equal(await unblock(a.id, b.id), null);
  assert.deepEqual(await list(), [retained]);
  assert.equal((await history()).status, 404);
  await authenticate(b.id);
  assert.equal((await list())[0].blockedId, a.id);
  assert.deepEqual(await unblock(b.id, a.id), { unblocked: true, blockedId: a.id });
  assert.deepEqual(await list(), []);
  assert.equal((await history()).status, 404);
  await authenticate(a.id);
  assert.deepEqual(await list(), [retained]);
  assert.equal((await history()).status, 404);
  assert.equal((await prisma.connection.findUniqueOrThrow({ where: { id: connectionId } })).status, "BLOCKED");
  assert.equal(await prisma.message.count({ where: { connectionId } }), 1);
});

test("Legacy cookie and guest refresh survive upgrade, while a bearer needs its own live web session", { skip: !local }, async t => {
  const { prisma, headers, cookies, a, b } = await accounts(t);
  const { createSession, destroySession, getSessionUser } = await import("../../lib/auth/session");
  const { REFRESH_COOKIE_NAME, LEGACY_SESSION_COOKIE_NAME } = await import("../../lib/constants/app");
  const { POST: refresh } = await import("../../app/api/auth/refresh/route");
  const { requireV1User } = await import("../../lib/api/v1/auth");
  const { SignJWT } = await import("jose");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const bearer = (token: string) => headers.set("authorization", "Bearer " + token);

  await prisma.user.update({ where: { id: a.id }, data: { isGuest: true } });
  await createSession(a.id);
  cookies.set(LEGACY_SESSION_COOKIE_NAME, cookies.get(REFRESH_COOKIE_NAME)!);
  cookies.delete(REFRESH_COOKIE_NAME);
  const guest = await refresh();
  assert.equal(guest.status, 200);
  const guestData = (await guest.json()).data;
  assert.equal(guestData.isGuest, true);
  bearer(guestData.accessToken);
  assert.equal((await getSessionUser())?.id, a.id);
  assert.equal((await requireV1User(new Request("http://localhost/"))).ok, false);
  await destroySession();
  assert.equal(await getSessionUser(), null);

  const firstBrowser = await createSession(b.id);
  const first = await prisma.session.findFirstOrThrow({ where: { userId: b.id } });
  cookies.clear(); // A second browser has an independent cookie jar.
  await createSession(b.id);
  const old = await new SignJWT({ typ: "access" }).setProtectedHeader({ alg: "HS256" })
    .setSubject(b.id).setIssuedAt().setExpirationTime("1m").sign(new TextEncoder().encode(process.env.ACCESS_TOKEN_SECRET));
  bearer(old);
  assert.equal(await getSessionUser(), null);
  headers.delete("authorization");
  assert.equal((await getSessionUser())?.id, b.id);
  const refreshed = await refresh();
  assert.equal(refreshed.status, 200);
  bearer((await refreshed.json()).data.accessToken);
  assert.equal((await getSessionUser())?.id, b.id);
  await destroySession();
  assert.equal(await getSessionUser(), null);

  bearer(firstBrowser.accessToken);
  assert.equal((await getSessionUser())?.id, b.id);
  bearer((await signAccessToken(a.id, { kind: "WEB", sessionId: first.id })).token);
  assert.equal(await getSessionUser(), null);
  bearer(firstBrowser.accessToken);
  await prisma.session.update({ where: { id: first.id }, data: { expiresAt: new Date(0) } });
  assert.equal(await getSessionUser(), null);

  const revoked = await createSession(b.id);
  await prisma.session.updateMany({ where: { userId: b.id }, data: { revokedAt: new Date() } });
  bearer(revoked.accessToken);
  assert.equal(await getSessionUser(), null);
  headers.delete("authorization");
  const raw = cookies.get(REFRESH_COOKIE_NAME)!;
  assert.equal(await getSessionUser(), null);
  cookies.set(REFRESH_COOKIE_NAME, raw);
  assert.equal((await refresh()).status, 401);
});

test("Native login and refresh keep a family active only until logout, device removal or expiry", { skip: !local }, async t => {
  const { prisma, headers, cookies, a, b } = await accounts(t);
  const { getSessionUser, createSession } = await import("../../lib/auth/session");
  const { createNativeSession, revokeNativeDeviceSession } = await import("../../lib/auth/native-session");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { hashPassword } = await import("../../lib/auth/password");
  const { REFRESH_COOKIE_NAME } = await import("../../lib/constants/app");
  const { POST: webRefresh } = await import("../../app/api/auth/refresh/route");
  const { POST: login } = await import("../../app/api/v1/auth/login/route");
  const { POST: refresh } = await import("../../app/api/v1/auth/refresh/route");
  const { POST: logout } = await import("../../app/api/v1/auth/logout/route");
  const password = "Qa1!" + randomUUID();
  await prisma.user.update({ where: { id: a.id }, data: { hashedPassword: await hashPassword(password) } });
  const device = { id: randomUUID(), name: "test", appVersion: "1", platformVersion: "17" };
  headers.set("x-forwarded-for", randomUUID());
  const post = (body: object) => new Request("http://localhost/", { method: "POST", headers, body: JSON.stringify(body) });
  const bearer = (token: string) => headers.set("authorization", "Bearer " + token);
  const signedIn = await login(post({ identifier: a.username, password, device }));
  assert.equal(signedIn.status, 200);
  const original = (await signedIn.json()).data.tokens;
  assert.equal("familyId" in original, false);
  cookies.set(REFRESH_COOKIE_NAME, original.refreshToken);
  assert.equal(await getSessionUser(), null);
  cookies.set(REFRESH_COOKIE_NAME, original.refreshToken);
  assert.equal((await webRefresh()).status, 401);

  // The other account's valid cookie cannot grant access after native logout.
  await createSession(b.id);
  bearer(original.accessToken);
  assert.equal((await getSessionUser())?.id, a.id);
  const renewed = await refresh(post({ refreshToken: original.refreshToken, device }));
  assert.equal(renewed.status, 200);
  const replacement = (await renewed.json()).data.tokens;
  assert.equal("familyId" in replacement, false);
  assert.equal((await getSessionUser())?.id, a.id);
  bearer(replacement.accessToken);
  assert.equal((await getSessionUser())?.id, a.id);
  assert.equal((await logout(post({ refreshToken: replacement.refreshToken }))).status, 200);
  assert.equal(await getSessionUser(), null);
  bearer(original.accessToken);
  assert.equal(await getSessionUser(), null);
  headers.delete("authorization");
  assert.equal((await getSessionUser())?.id, b.id);

  for (const reason of ["remove", "familyExpiresAt", "expiresAt"] as const) {
    const { familyId } = await createNativeSession(a.id, device);
    bearer((await signAccessToken(a.id, { kind: "IOS", familyId })).token);
    assert.equal((await getSessionUser())?.id, a.id);
    if (reason === "remove") {
      assert.equal(await revokeNativeDeviceSession(a.id, familyId), true);
    } else {
      await prisma.session.updateMany({ where: { userId: a.id, familyId }, data: { [reason]: new Date(0) } });
    }
    assert.equal(await getSessionUser(), null);
  }
});

test("Concurrent native refresh cannot outlive logout, device removal, password change or account deletion", { skip: !local }, async t => {
  const { prisma, account, headers } = await accounts(t);
  const { changePasswordAndRevokeOtherSessions, createSession, getSessionUser, LoginInvalidated } = await import("../../lib/auth/session");
  const { createNativeSession, rotateNativeSession, revokeNativeSession, revokeNativeDeviceSession } = await import("../../lib/auth/native-session");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const device = { id: randomUUID(), name: "test", appVersion: "1", platformVersion: "17" };

  for (const action of ["logout", "remove", "change", "delete"]) {
    const user = await account();
    const browser = await createSession(user.id, user.hashedPassword);
    const phone = await createNativeSession(user.id, device, user.hashedPassword);
    const bearer = await signAccessToken(user.id, { kind: "IOS", familyId: phone.familyId });
    const [rotation] = await Promise.all([
      rotateNativeSession(phone.refreshToken, device),
      action === "logout" ? revokeNativeSession(phone.refreshToken)
        : action === "remove" ? revokeNativeDeviceSession(user.id, phone.familyId)
        : action === "change" ? changePasswordAndRevokeOtherSessions(user.id, user.hashedPassword, randomUUID())
        : prisma.user.delete({ where: { id: user.id } }),
    ]);
    assert.equal(await prisma.session.count({ where: { userId: user.id, clientKind: "IOS", revokedAt: null } }), 0, action);
    headers.set("authorization", "Bearer " + bearer.token);
    assert.equal(await getSessionUser(), null, action);
    if (rotation.ok) {
      assert.equal((await rotateNativeSession(rotation.credentials.refreshToken, device)).ok, false, action);
    }
    if (action === "change") {
      // A login which verified the old password before the change cannot finish afterwards.
      await assert.rejects(createSession(user.id, user.hashedPassword), LoginInvalidated);
      await assert.rejects(createNativeSession(user.id, device, user.hashedPassword), LoginInvalidated);
      assert.equal(await prisma.session.count({ where: { userId: user.id } }), 1);
    }
    headers.set("authorization", "Bearer " + browser.accessToken);
    assert.equal((await getSessionUser())?.id, action === "delete" ? undefined : user.id, action);
  }
});
