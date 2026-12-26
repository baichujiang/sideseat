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
const local = url && ["localhost", "127.0.0.1"].includes(url.hostname) &&
  [...url.searchParams.keys()].every(key => key === "schema" || key === "connection_limit");

test("erasure removes owned V1 and V2 receipts, including pending writes, without touching another account", { skip: !local }, async t => {
  const { claimIdempotency, completeIdempotency, hashIdempotencyRequest } = await import("../../lib/api/v1/idempotency");
  const { runAtomicActionCoordinationCommand } = await import("../../lib/v2/action-coordination/command");
  const db = new PrismaClient();
  const names = [0, 1].map(() => "test_receipt_" + randomUUID().slice(0, 12));
  const records: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { username: { in: names } } });
    await db.apiIdempotencyRecord.deleteMany({ where: { id: { in: records } } });
    await db.$disconnect();
  });
  const [actor, peer] = await Promise.all(names.map(username =>
    db.user.create({ data: { username, hashedPassword: "isolated" }, select: { id: true } })));
  const key = randomUUID();
  const profile = { scope: "native-profile-update", key, requestHash: hashIdempotencyRequest({ nickname: "private" }) };
  const claim = async (actorId: string, scope = profile.scope, requestHash = profile.requestHash) => {
    const result = await claimIdempotency(db, { actorId, scope, requestHash, key });
    assert.equal(result.kind, "owner");
    records.push(result.recordId);
    return result;
  };
  const [first, pending, separate] = await Promise.all([
    claim(actor.id), claim(actor.id, "native-direct-message:" + randomUUID()), claim(peer.id),
  ]);
  await completeIdempotency(db, first, { status: 200, body: { nickname: "private" } });
  await completeIdempotency(db, separate, { status: 200, body: { nickname: "other" } });
  const request = { actorId: actor.id, idempotencyKey: key,
    operation: { method: "POST" as const, operationId: "createActionInterest" },
    canonicalResource: { kind: "ACTION", id: randomUUID() } };
  const command = await runAtomicActionCoordinationCommand({
    request,
    execute: async () => ({ status: 201, body: { title: "sensitive title" } }),
  }, { db });
  assert.equal(command.kind, "executed");
  records.push(command.identity.recordId);
  // Model an old writer. Replaying a live receipt must retain its expiry
  // and associate any refreshed private response with the current account.
  const legacy = await db.apiIdempotencyRecord.update({
    where: { id: command.identity.recordId }, data: { ownerKey: null },
  });
  const replay = await runAtomicActionCoordinationCommand<{ title: string }>({
    request, execute: async () => assert.fail("legacy request executed twice"),
    refreshReplay: async () => ({ status: 201, body: { title: "refreshed title" } }),
  }, { db });
  assert.equal(replay.kind, "replayed");
  const refreshed = await db.apiIdempotencyRecord.findUniqueOrThrow({ where: { id: command.identity.recordId } });
  assert.deepEqual(refreshed.responseBody, { title: "refreshed title" });
  assert.deepEqual(refreshed.expiresAt, legacy.expiresAt);
  const deletion = await claim(actor.id, "native-account-delete", hashIdempotencyRequest({ confirmed: true }));
  const privateIDs = [first.recordId, pending.recordId, command.identity.recordId];
  assert.equal(await db.apiIdempotencyRecord.count({ where: { id: { in: privateIDs }, owner: { userId: actor.id } } }), 3);
  await db.user.delete({ where: { id: actor.id } });
  await completeIdempotency(db, deletion, { status: 200, body: { deleted: true } });
  assert.equal(await db.apiIdempotencyRecord.count({ where: { id: { in: privateIDs } } }), 0);
  assert.equal(await db.apiIdempotencyOwner.count({ where: { userId: actor.id } }), 0);
  await assert.rejects(completeIdempotency(db, pending, { status: 201, body: { body: "late message" } }), { code: "P2025" });
  assert.deepEqual(await claimIdempotency(db, { ...profile, actorId: peer.id }),
    { kind: "replay", status: 200, body: { nickname: "other" } });
  assert.deepEqual(await claimIdempotency(db, { actorId: actor.id, scope: "native-account-delete", key, requestHash: deletion.requestHash }),
    { kind: "replay", status: 200, body: { deleted: true } });
});

test("daily retention clears expired legacy receipts while protecting the active replay window", { skip: !local }, async t => {
  const { GET } = await import("../../app/api/cron/chat-realtime-retention/route");
  const db = new PrismaClient();
  const globalDb = globalThis as { prisma?: unknown };
  const previous = globalDb.prisma;
  const env = { ...process.env };
  const ids = [randomUUID(), randomUUID()];
  t.after(async () => {
    globalDb.prisma = previous;
    process.env = env;
    await db.apiIdempotencyRecord.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  await db.apiIdempotencyRecord.createMany({ data: ids.map((id, i) => ({
    id, scope: "legacy", requestHash: "fixture", responseBody: { nickname: "legacy" }, responseStatus: 200,
    expiresAt: new Date(Date.now() + (i ? 86_400_000 : -1_000)),
  })) });
  // Keep the cron's real expiry query confined to these two fixtures. Never
  // purge chat history or call an external monitor from this database test.
  globalDb.prisma = db.$extends({ query: {
    async $queryRaw() { return []; },
    apiIdempotencyRecord: { deleteMany({ args, query }) {
      return query({ ...args, where: { ...args.where, id: { in: ids } } });
    } },
  } });
  const secret = randomUUID();
  process.env.CRON_SECRET = secret;
  delete process.env.CRON_MONITOR_URLS;
  delete process.env.CRON_MONITOR_URL;
  const endpoint = "http://localhost/api/cron/chat-realtime-retention";
  assert.equal((await GET(new Request(endpoint))).status, 401);
  assert.equal(await db.apiIdempotencyRecord.count({ where: { id: { in: ids } } }), 2);
  assert.equal((await GET(new Request(endpoint, { headers: { authorization: "Bearer " + secret } }))).status, 200);
  const remaining = await db.apiIdempotencyRecord.findMany({ where: { id: { in: ids } }, select: { id: true } });
  assert.deepEqual(remaining, [{ id: ids[1] }]);
});
