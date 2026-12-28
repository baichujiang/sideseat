import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const url = process.env.DATABASE_URL;
const target = url && URL.canParse(url) ? new URL(url) : null;
const local = target && ["postgres:", "postgresql:"].includes(target.protocol)
  && ["localhost", "127.0.0.1"].includes(target.hostname) && target.port && /^\/sideseat_[a-z0-9_]+_test$/.test(target.pathname)
  && [...target.searchParams.keys()].every(key => key === "schema");

test("UC12.7 legacy iOS receipts stay independent when switching chats within a minute", { skip: !local }, async t => {
  const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
  const resolve = resolver._resolveFilename;
  t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, request: string, ...args: unknown[]) {
    return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : resolve.call(this, request, ...args);
  });
  const headers = new Headers({ "content-type": "application/json" });
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => headers);
  const { prisma } = await import("../../lib/db/prisma");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { inboxDirectUnreadCounts } = await import("../../lib/queries/inbox-unread-counts");
  const history = await import("../../app/api/v1/connections/[connectionId]/messages/route");
  const read = await import("../../app/api/v1/connections/[connectionId]/read/route");
  const ids: string[] = [];
  t.after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });
  for (let i = 0; i < 3; i++) {
    const user = await prisma.user.create({ data: {
      username: "qa_read_" + randomUUID().slice(0, 10), hashedPassword: "isolated", onboardingComplete: true,
    } });
    ids.push(user.id);
  }
  const [reader, firstPeer, secondPeer] = ids;
  const familyId = randomUUID();
  const expiresAt = new Date(Date.now() + 600_000);
  const session = () => prisma.session.create({ data: {
    userId: reader, tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt,
  } });
  const phone = await session();
  headers.set("authorization", "Bearer " + (await signAccessToken(reader, { kind: "IOS", familyId })).token);
  async function chat(peer: string) {
    const [userAId, userBId] = [reader, peer].sort();
    const { id } = await prisma.connection.create({ data: { userAId, userBId } });
    const params = Promise.resolve({ connectionId: id });
    const base = `http://localhost/api/v1/connections/${id}/`;
    const send = () => prisma.message.create({ data: { connectionId: id, senderId: peer, body: "Incoming" } });
    await send();
    return {
      id, send,
      page: async () => assert.equal((await history.GET(new Request(base + "messages", { headers }), { params })).status, 200),
      acknowledge: async () => assert.equal((await read.POST(new Request(base + "read", {
        method: "POST", headers, body: "{}",
      }), { params })).status, 200),
    };
  }
  const first = await chat(firstPeer);
  const second = await chat(secondPeer);
  async function counts() {
    const map = await inboxDirectUnreadCounts(reader, [first.id, second.id]);
    return [map.get(first.id) ?? 0, map.get(second.id) ?? 0];
  }
  await first.page();
  await first.acknowledge();
  assert.deepEqual(await counts(), [0, 1]);
  await second.page();
  await second.send();
  // An ordinary refresh rotates the iOS session row without changing the login.
  const replacement = await session();
  await prisma.session.update({ where: { id: phone.id }, data: { revokedAt: new Date(), replacedBySessionId: replacement.id } });
  await second.acknowledge();
  assert.deepEqual(await counts(), [0, 1]);
  await first.send();
  await Promise.all([first.page(), second.page()]);
  await Promise.all([first.acknowledge(), second.acknowledge()]);
  assert.deepEqual(await counts(), [1, 1]);

  const login = { userId: reader, loginId: familyId };
  await prisma.legacyReadSnapshot.updateMany({ where: login, data: { expiresAt: new Date(0) } });
  await first.page();
  assert.equal(await prisma.legacyReadSnapshot.count({ where: login }), 1);
  await second.page();
  await second.acknowledge();
  assert.deepEqual(await counts(), [1, 0]);
  await first.acknowledge();
  assert.deepEqual(await counts(), [0, 0]);
});

test("UC12.7 delayed receipts retain later messages, including ties and out-of-order delivery", { skip: !local }, async () => {
  const { prisma } = await import("../../lib/db/prisma");
  const { inboxDirectUnreadCounts } = await import("../../lib/queries/inbox-unread-counts");
  const { markDirectConversationRead } = await import("../../lib/chat/direct-message-read-service");
  const run = randomUUID().slice(0, 12);
  const usernames = ["a", "b", "c"].map(k => `read_${run}_${k}`);
  const created: string[] = [];
  try {
    for (const username of usernames) {
      const account = await prisma.user.create({ data: { username, hashedPassword: "isolated" } });
      created.push(account.id);
    }
    const [reader, sender, other] = created;
    async function chat(peer: string) {
      const [userAId, userBId] = [reader, peer].sort();
      return prisma.connection.create({ data: { userAId, userBId } });
    }
    const first = await chat(sender);
    const second = await chat(other);
    async function counts() {
      const map = await inboxDirectUnreadCounts(reader, [first.id, second.id]);
      return [map.get(first.id) ?? 0, map.get(second.id) ?? 0];
    }
    const control = await prisma.message.create({ data: { connectionId: second.id, senderId: other, body: "Control" } });
    const createdAt = new Date();
    const [early, late] = [randomUUID(), randomUUID()].sort();
    await prisma.message.create({ data: { id: early, createdAt, connectionId: first.id, senderId: sender, body: "Visible" } });
    const visible = await prisma.message.findMany({ where: { connectionId: first.id } });
    assert.equal(visible.length, 1);
    // The device is still showing its snapshot while the incoming message commits.
    await prisma.message.create({ data: { id: late, createdAt, connectionId: first.id, senderId: sender, body: "Unseen" } });
    const before = await counts();
    assert.deepEqual(before, [2, 1]);
    assert.equal(await markDirectConversationRead(first.id, other, early), null);
    assert.equal(await markDirectConversationRead(first.id, reader, control.id), null);
    assert.ok(await markDirectConversationRead(first.id, reader)); // No evidence, no advancement.
    assert.deepEqual(await counts(), before);
    assert.ok(await markDirectConversationRead(first.id, reader, visible[0].id));
    assert.deepEqual(await counts(), [1, 1]);
    await Promise.all([late, early, late, early].map(id => markDirectConversationRead(first.id, reader, id)));
    assert.deepEqual(await counts(), [0, 1]);
    const newest = await prisma.message.create({ data: {
      createdAt: new Date(createdAt.getTime() + 1), connectionId: first.id, senderId: sender, body: "Newest",
    } });
    assert.ok(await markDirectConversationRead(first.id, reader, early));
    assert.deepEqual(await counts(), [1, 1]);
    assert.ok(await markDirectConversationRead(first.id, reader, newest.id));
    assert.deepEqual((await markDirectConversationRead(first.id, reader, late))?.readAt, newest.createdAt);
    assert.deepEqual(await counts(), [0, 1]);

    // A migrated timestamp-only watermark includes all ties at that instant.
    await prisma.connection.update({ where: { id: first.id }, data: first.userAId === reader
      ? { readByAAt: createdAt, readByAMessageId: null }
      : { readByBAt: createdAt, readByBMessageId: null } });
    assert.ok(await markDirectConversationRead(first.id, reader, early));
    assert.deepEqual(await counts(), [1, 1]);
  } finally {
    try {
      await prisma.user.deleteMany({ where: { id: { in: created } } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
