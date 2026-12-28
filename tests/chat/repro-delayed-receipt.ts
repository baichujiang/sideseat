/**
 * UC12.7 diagnostic. Run explicitly with tsx in the isolated local social test DB.
 * The final assertion fails until the receipt can name the last visible message.
 * No contact, push, WebSocket, or account services are invoked.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("a delayed receipt must not erase a later, unseen message", async () => {
  const uri = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(uri.protocol, "postgresql:");
  assert.equal(uri.hostname, "127.0.0.1");
  assert.equal(uri.port, process.env.LOCAL_PG_PORT);
  assert.equal(uri.pathname, "/sideseat_social_test");
  assert.equal(uri.search, "?schema=public");
  assert.equal(process.env.LOCAL_TEST_DB_NAME, "sideseat_social_test");
  assert.equal(process.env.DATABASE_URL_UNPOOLED, process.env.DATABASE_URL);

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
    await prisma.message.create({ data: { connectionId: second.id, senderId: other, body: "Control" } });
    await prisma.message.create({ data: { connectionId: first.id, senderId: sender, body: "Visible" } });
    const visible = await prisma.message.findMany({ where: { connectionId: first.id } });
    assert.equal(visible.length, 1);
    // The device is still showing its snapshot while the incoming message commits.
    await prisma.message.create({ data: { connectionId: first.id, senderId: sender, body: "Unseen" } });
    const before = await counts();
    assert.deepEqual(before, [2, 1]);
    assert.equal(await markDirectConversationRead(first.id, other), null);
    assert.deepEqual(await counts(), before);
    assert.ok(await markDirectConversationRead(first.id, reader));
    const after = await counts();
    const expected = [1, 1];
    console.log(JSON.stringify({ visible: visible.length, before, after, expected }));
    assert.equal(after[1], 1, "the other chat must stay unread");
    assert.deepEqual(after, expected, "the unseen message must stay unread");
  } finally {
    try {
      await prisma.user.deleteMany({ where: { id: { in: created } } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
