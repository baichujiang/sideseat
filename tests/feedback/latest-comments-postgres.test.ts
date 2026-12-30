import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function (request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
    : original.call(this, request, ...args);
};
const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
const isolated = url && ["localhost", "127.0.0.1"].includes(url.hostname) &&
  url.pathname.endsWith("_test") && [...url.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k));

test("UC14.10 reopening a long support conversation keeps the latest official and personal replies in order", {
  skip: !isolated && "requires disposable local PostgreSQL",
}, async t => {
  const { getFeedbackPost } = await import("../../lib/api/v1/feedback-service");
  const db = new PrismaClient();
  const [viewer, team, peer] = ["viewer", "team", "peer"].map(role => ({
    id: randomUUID(), username: role + randomUUID().slice(0, 8), email: null,
  }));
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: [viewer.id, team.id, peer.id] } } });
    await db.$disconnect();
  });
  await db.user.createMany({ data: [viewer, team, peer].map(account => ({ ...account, hashedPassword: "unused" })) });
  const { id: feedbackId } = await db.productFeedback.create({ data: { userId: viewer.id, message: "Local report" } });
  const now = Date.now(), prefix = randomUUID();
  const comments = Array.from({ length: 53 }, (_, index) => ({
    id: prefix + String(index).padStart(3, "0"), feedbackId,
    userId: index === 51 ? team.id : viewer.id, isOfficial: index === 51,
    body: "reply " + index, createdAt: new Date(now + Math.floor(index / 2) * 1000),
  }));
  // Insert ties in reverse order. A comment excluded from the visible thread
  // must not use a slot or move the boundary of the visible count.
  await db.productFeedbackComment.createMany({ data: [...comments].reverse() });
  await db.productFeedbackComment.create({ data: {
    userId: peer.id, feedbackId, body: "old peer reply", createdAt: new Date(now + 60000),
  } });
  const { post } = await getFeedbackPost({ viewer, feedbackId });
  assert.equal(post.commentCount, 53);
  assert.equal(post.comments.length, 50);
  assert.equal(post.comments.at(-1)?.body, "reply 52");
  assert.equal(post.comments.at(-2)?.isOfficial, true);
  assert.deepEqual(post.comments.map(comment => comment.id), comments.slice(-50).map(comment => comment.id));
});
