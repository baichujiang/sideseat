import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+_test$/.test(url.pathname)
  && [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));

// Each step can run in a different database session in production. Switch the
// transaction-local zone on one connection so the test cannot affect other clients.
for (const [createdIn, instant, replayedIn, renewedIn] of [
  ["UTC", "2026-01-15T04:32:46.123Z", "Europe/Berlin", "America/New_York"],
  ["Europe/Berlin", "2026-01-15T04:32:46.321Z", "America/New_York", "UTC"],
  ["Europe/Berlin", "2026-07-15T04:32:46.789Z", "Asia/Kathmandu", "America/New_York"],
  ["America/New_York", "2026-07-15T02:01:03.456Z", "UTC", "Europe/Berlin"],
  ["Asia/Kathmandu", "2026-01-15T20:01:03.654Z", "Europe/Berlin", "UTC"],
  // An elapsed 24 hours spans a clock change in Berlin in both directions.
  ["Europe/Berlin", "2026-03-28T01:15:00.001Z", "UTC", "Europe/Berlin"],
  ["Europe/Berlin", "2026-10-24T01:15:00.999Z", "UTC", "Europe/Berlin"],
] as const) {
  test(`idempotency expiry in ${createdIn} at ${instant}, replay in ${replayedIn}, renew in ${renewedIn}`, {
    skip: !isolated && "requires disposable localhost PostgreSQL",
  }, async t => {
    const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
    const resolve = resolver._resolveFilename;
    t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
      return id === "server-only" ? fileURLToPath(new URL("./server-only-test-stub.cjs", import.meta.url))
        : resolve.call(this, id, ...args);
    });
    const { claimIdempotency, completeIdempotency, hashIdempotencyRequest } = await import("../../lib/api/v1/idempotency");
    const db = new PrismaClient();
    t.after(() => db.$disconnect());
    const actorId = randomUUID();
    const username = "qa_tz_" + actorId.slice(0, 12);
    const command = {
      actorId, scope: "test-timezone-" + randomUUID(), key: randomUUID(),
      requestHash: hashIdempotencyRequest({ title: "Test session" }),
    };
    const ttl = 86_400_000;
    const created = new Date(instant);
    const expiry = new Date(+created + ttl);
    await db.$transaction(async tx => {
      const setZone = async (zone: string) => {
        const [row] = await tx.$queryRaw<{ zone: string }[]>`SELECT set_config('TimeZone', ${zone}, true) AS zone`;
        assert.equal(row.zone, zone);
      };
      await tx.user.create({ data: { id: actorId, username, hashedPassword: "unused" } });
      await setZone(createdIn);
      const first = await claimIdempotency(tx, { ...command, now: created });
      assert.equal(first.kind, "owner");
      const read = () => tx.apiIdempotencyRecord.findUniqueOrThrow({ where: { id: first.recordId } });
      const initial = await read();
      assert.equal(initial.createdAt.toISOString(), instant);
      assert.equal(initial.updatedAt.toISOString(), instant);
      assert.equal(+initial.expiresAt, +expiry);
      const response = { status: 201, body: { pollId: randomUUID() } };
      await completeIdempotency(tx, first, response);
      const committed = await read();

      await setZone(replayedIn);
      const before = await claimIdempotency(tx, { ...command, now: new Date(+expiry - 1) });
      assert.deepEqual(before, { kind: "replay", ...response });
      assert.deepEqual(await read(), committed);

      await setZone(renewedIn);
      const atExpiry = await claimIdempotency(tx, { ...command, now: expiry });
      assert.deepEqual(atExpiry, first);
      const renewed = await read();
      assert.equal(+renewed.createdAt, +expiry);
      assert.equal(+renewed.updatedAt, +expiry);
      assert.equal(+renewed.expiresAt, +expiry + ttl);
      assert.equal(renewed.responseBody, null);
      assert.equal(renewed.responseStatus, null);

      // On success delete only the synthetic owner and its cascaded receipt.
      // A failure rolls back the entire fixture and all local settings.
      await tx.user.delete({ where: { id: actorId, username } });
      assert.equal(await tx.apiIdempotencyRecord.count({ where: { id: first.recordId } }), 0);
    });
  });
}
