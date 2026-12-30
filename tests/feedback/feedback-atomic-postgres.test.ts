import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.endsWith("_test") &&
  [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));

test("UC14.10 feedback and replies roll back with failed receipts and notify once on retry", {
  skip: !isolated && "requires disposable local PostgreSQL",
}, async t => {
  const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
  const resolve = resolver._resolveFilename;
  const slot = globalThis as { prisma?: unknown };
  const previous = slot.prisma, env = { ...process.env };
  const db = new PrismaClient();
  const userId = randomUUID();
  t.after(async () => {
    resolver._resolveFilename = resolve;
    slot.prisma = previous;
    process.env = env;
    try { await db.user.deleteMany({ where: { id: userId } }); }
    finally { await db.$disconnect(); }
  });
  resolver._resolveFilename = function (id, ...args) {
    return id === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : resolve.call(this, id, ...args);
  };
  Object.assign(process.env, {
    ACCESS_TOKEN_SECRET: randomUUID(), RESEND_API_KEY: "local-only",
    FEEDBACK_TO_EMAIL: "support@example.invalid", EMAIL_FROM: "test@example.invalid",
  });
  const cookies = new Map<string, string>();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => new Headers());
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
    set: (name: string, value: string) => cookies.set(name, value),
    delete: (name: string) => cookies.delete(name),
  }));
  const events: string[] = [];
  t.mock.method(globalThis, "fetch", async () => {
    events.push("mail");
    return Response.json({ id: "local-only" });
  });
  t.mock.method(console, "error", () => {});

  // Fail the real receipt update inside the route's transaction. No database
  // triggers, shared schema changes or deletion of other fixtures' receipts.
  let failReceipt = true;
  slot.prisma = db.$extends({ query: {
    apiIdempotencyRecord: {
      async deleteMany() { return { count: 0 }; },
      async update({ args, query }) {
        if (failReceipt) {
          events.push("failure");
          throw new Error("Injected receipt failure");
        }
        const receipt = await query(args);
        events.push("receipt");
        return receipt;
      },
    },
  } });
  const { createSession } = await import("../../lib/auth/session");
  const { POST: create } = await import("../../app/api/v1/feedback/route");
  const { POST: reply } = await import("../../app/api/v1/feedback/[feedbackId]/comments/route");
  await db.user.create({ data: {
    id: userId, username: "qa_" + userId.slice(0, 10), hashedPassword: "unused", onboardingComplete: true,
  } });
  await createSession(userId);
  const request = (path: string, key: string, body: object) => new Request("http://localhost/api/v1/feedback" + path, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body),
  });
  const key = randomUUID();
  const post = (message = "Local support request") => create(request("", key, { message }));
  const posts = () => db.productFeedback.count({ where: { userId } });
  assert.equal((await post()).status, 500);
  assert.equal(await posts(), 0);
  assert.deepEqual(events, ["failure"]);
  failReceipt = false;
  const created = await post();
  assert.equal(created.status, 201);
  const feedbackId: string = (await created.json()).data.id;
  const replay = await post();
  assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
  assert.equal((await replay.json()).data.id, feedbackId);
  assert.equal((await post("Different local request")).status, 409);
  assert.equal(await posts(), 1);
  assert.deepEqual(events, ["failure", "receipt", "mail"]);

  const replyKey = randomUUID();
  const comment = () => reply(request("/" + feedbackId + "/comments", replyKey, { body: "A local follow-up" }),
    { params: Promise.resolve({ feedbackId }) });
  const replies = () => db.productFeedbackComment.count({ where: { feedbackId } });
  const initial = new Date(Date.now() - 60_000);
  const where = { id: feedbackId };
  await db.productFeedback.update({ where, data: { updatedAt: initial } });
  failReceipt = true;
  assert.equal((await comment()).status, 500);
  assert.equal(await replies(), 0);
  assert.deepEqual((await db.productFeedback.findUniqueOrThrow({ where })).updatedAt, initial);
  failReceipt = false;
  const sent = await comment();
  assert.equal(sent.status, 201);
  const repeated = await comment();
  assert.equal(repeated.headers.get("Idempotency-Replayed"), "true");
  assert.equal((await repeated.json()).data.comment.id, (await sent.json()).data.comment.id);
  assert.equal(await replies(), 1);
  assert.ok((await db.productFeedback.findUniqueOrThrow({ where })).updatedAt > initial);
  assert.deepEqual(events, ["failure", "receipt", "mail", "failure", "receipt"]);
});
