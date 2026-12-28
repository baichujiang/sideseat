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
  t.mock.method(next, "cookies", async () => ({ get: () => undefined }));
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
    headers.set("authorization", "Bearer " + (await signAccessToken(id)).token);
  }
  return { prisma, headers, authenticate, account, a: await account(), b: await account() };
}

test("A signed-in iOS device can register again, and late logout cannot revoke a replacement binding", { skip: !local }, async t => {
  const { prisma, headers, authenticate, a, b } = await accounts(t);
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
    userId, tokenHash: randomUUID(), clientKind: "IOS", deviceId, expiresAt: new Date(Date.now() + 600_000),
  } });
  const bindings = () => prisma.nativePushDevice.findMany({
    where: { token }, select: { userId: true, revocationHash: true },
  });
  const digest = (key: string) => createHash("sha256").update(key).digest("hex");

  await authenticate(a.id);
  assert.equal((await register(device)).status, 401);
  const current = await session(a.id);
  assert.equal((await register({ ...device, deviceId: randomUUID() })).status, 401);
  assert.deepEqual(await bindings(), []);
  assert.equal((await register(device)).status, 201);
  assert.equal((await register(device)).status, 201);
  assert.deepEqual(await bindings(), [{ userId: a.id, revocationHash: digest(revocationKey) }]);
  assert.equal((await remove()).status, 200);
  assert.deepEqual(await bindings(), []);
  assert.equal((await register(device)).status, 201);

  await prisma.session.update({ where: { id: current.id }, data: { revokedAt: new Date() } });
  await session(b.id);
  await authenticate(b.id);
  const replacement = randomUUID();
  assert.equal((await register({ ...device, revocationKey: replacement })).status, 201);
  await authenticate(a.id);
  assert.equal((await register(device)).status, 401);
  assert.equal((await remove()).status, 200);
  headers.delete("authorization");
  assert.equal((await remove()).status, 401);
  assert.equal((await remove(revocationKey)).status, 200);
  assert.deepEqual(await bindings(), [{ userId: b.id, revocationHash: digest(replacement) }]);
  assert.equal((await remove(replacement)).status, 200);
  assert.equal((await remove(replacement)).status, 200);
  assert.deepEqual(await bindings(), []);

  await authenticate(b.id);
  assert.equal((await register({ token, platform: "ios" })).status, 201);
  assert.deepEqual(await bindings(), [{ userId: b.id, revocationHash: null }]);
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
