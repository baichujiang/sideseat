import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const url = process.env.DATABASE_URL;
const target = url && URL.canParse(url) ? new URL(url) : null;
const local = target && ["postgres:", "postgresql:"].includes(target.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && target.port && /^\/sideseat_[a-z0-9_]+_test$/.test(target.pathname)
  && [...target.searchParams.keys()].every(key => key === "schema");

for (const kind of ["TEXT", "LOCATION", "quoted text", "missing row"] as const) {
  test("UC12.3/6 retry never restores a retracted " + kind, { skip: !local && "requires disposable localhost PostgreSQL" }, async t => {
    const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
    const resolve = resolver._resolveFilename;
    t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
      return id === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
        : resolve.call(this, id, ...args);
    });
    const headers = new Headers({ "content-type": "application/json" });
    const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
    const server = createRequire(import.meta.url)("next/server") as typeof import("next/server");
    t.mock.method(next, "headers", async () => headers);
    const schedule = t.mock.method(server, "after", () => {});
    const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("No external delivery"); });
    const { prisma } = await import("../../lib/db/prisma");
    const { signAccessToken } = await import("../../lib/auth/access-token");
    const route = await import("../../app/api/v1/connections/[connectionId]/messages/route");
    const ids: string[] = [];
    let connectionId = "";
    t.after(async () => {
      try {
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
        if (connectionId) {
          await prisma.chatRealtimeEvent.deleteMany({ where: { conversationId: connectionId } });
          await prisma.apiIdempotencyRecord.deleteMany({ where: { scope: "native-direct-message:" + connectionId } });
        }
      } finally { await prisma.$disconnect(); }
    });
    for (let i = 0; i < 2; i++) {
      const { id } = await prisma.user.create({ data: {
        username: "qa_retry_" + randomUUID().slice(0, 10), hashedPassword: "isolated", onboardingComplete: true,
      } });
      ids.push(id);
    }
    const [actor, peer] = ids.sort();
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + 600_000);
    await prisma.session.create({ data: {
      userId: actor, tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt,
    } });
    headers.set("authorization", "Bearer " + (await signAccessToken(actor, { kind: "IOS", familyId })).token);
    connectionId = (await prisma.connection.create({ data: { userAId: actor, userBId: peer } })).id;
    const params = Promise.resolve({ connectionId });
    const address = "http://localhost/api/v1/connections/" + connectionId + "/messages";
    const quote = kind === "quoted text"
      ? await prisma.message.create({ data: { connectionId, senderId: peer, body: "Original quotation" } })
      : null;
    const body = kind === "LOCATION"
      ? { type: kind, locationLat: 48, locationLng: 11, locationName: "Original pin", body: "Meet here" }
      : { type: "TEXT", body: "Same text", replyToId: quote?.id };
    const send = (key: string, payload: object = body) => route.POST(new Request(address, {
      method: "POST", headers: new Headers([...headers, ["idempotency-key", key]]), body: JSON.stringify(payload),
    }), { params });
    const key = "local-" + randomUUID();
    const first = await send(key);
    assert.equal(first.status, 201);
    const original = (await first.json()).data;
    const sameText = await send("local-" + randomUUID());
    assert.equal(sameText.status, 201);
    const other = (await sameText.json()).data;
    assert.notEqual(other.id, original.id);
    const duplicate = await send(key);
    assert.equal(duplicate.status, 201);
    assert.deepEqual((await duplicate.json()).data, original);
    assert.equal((await send(key, { ...body, body: "changed" })).status, 409);

    if (kind === "missing row") await prisma.message.delete({ where: { id: original.id } });
    else await prisma.message.update({ where: { id: quote?.id ?? original.id }, data: { deletedAt: new Date() } });
    const count = () => prisma.chatRealtimeEvent.count({ where: { conversationId: connectionId } });
    const events = await count();
    const retry = await send(key);
    if (kind === "missing row") {
      assert.equal(retry.status, 404);
      assert.equal((await retry.json()).data, undefined);
    } else {
      assert.equal(retry.status, 201);
      assert.equal(retry.headers.get("Idempotency-Replayed"), "true");
      const saved = (await retry.json()).data;
      assert.equal(saved.id, original.id);
      if (quote) {
        assert.equal(saved.body, "Same text");
        assert.equal(saved.replyTo.id, quote.id);
        assert.equal(saved.replyTo.body, null);
        assert.ok(saved.replyTo.deletedAt);
      } else {
        assert.equal(saved.body, null);
        assert.equal(saved.location, null);
        assert.ok(saved.deletedAt);
        assert.equal((await send("local-" + randomUUID())).status, 403, "withdrawal does not reset the two-message limit");
      }
    }
    await prisma.connection.update({ where: { id: connectionId }, data: { status: "ENDED", endedAt: new Date() } });
    assert.equal((await send(key)).status, 404);
    assert.equal((await prisma.message.findUniqueOrThrow({ where: { id: other.id } })).deletedAt, null);
    assert.equal(await count(), events);
    assert.equal(schedule.mock.callCount(), 2);
    assert.equal(network.mock.callCount(), 0);
  });
}
