import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+_test$/.test(url.pathname)
  && [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));
const options = { skip: !isolated && "requires disposable localhost PostgreSQL" };
// White and black one-pixel PNGs have equal dimensions, MIME type and byte length.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const otherPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function setup(t: TestContext) {
  const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
  const resolve = resolver._resolveFilename;
  t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
    return id === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : resolve.call(this, id, ...args);
  });
  const slot = globalThis as { prisma?: unknown };
  const previous = slot.prisma, env = { ...process.env };
  const actor = randomUUID(), key = randomUUID();
  const root = await mkdtemp(join(tmpdir(), "sideseat-avatar-replay-"));
  const prefix = "https://local.public.blob.vercel-storage.com/avatars/custom/" + actor + "/";
  const counters = new Set<string>();
  const db = new PrismaClient();
  t.after(async () => {
    slot.prisma = previous;
    process.env = env;
    try {
      await db.mediaDeletionJob.deleteMany({ where: { url: { startsWith: prefix } } });
      await db.apiRateLimitCounter.deleteMany({ where: { id: { in: [...counters] } } });
      await db.user.deleteMany({ where: { id: actor } });
    } finally {
      await Promise.all([db.$disconnect(), rm(root, { recursive: true, force: true })]);
    }
  });
  process.env = { ...env, NODE_ENV: "test", MEDIA_LOCAL_STORAGE: "1", MEDIA_LOCAL_DIR: root,
    ACCESS_TOKEN_SECRET: randomUUID(), NEXT_PUBLIC_APP_URL: "http://localhost" };
  delete process.env.VERCEL;
  for (const name of Object.keys(process.env)) {
    if (name.endsWith("BLOB_READ_WRITE_TOKEN") || /^(APNS|VAPID|RESEND)_/.test(name)) delete process.env[name];
  }
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("No external delivery"); });
  t.after(() => { assert.equal(network.mock.callCount(), 0); });
  const headers = new Headers();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => headers);
  const attempts = { uploads: 0, receipts: 0, failReceipt: false, duringUpload: undefined as (() => Promise<void>) | undefined };
  slot.prisma = db.$extends({ query: {
    apiRateLimitCounter: {
      async upsert({ args, query }) {
        counters.add(args.where.id!);
        if (args.create.scope === "media-upload-minute") attempts.uploads++;
        const counter = await query(args);
        if (args.create.scope === "media-upload-day") await attempts.duringUpload?.();
        return counter;
      },
      async deleteMany() { return { count: 0 }; },
    },
    apiIdempotencyRecord: {
      async deleteMany() { return { count: 0 }; },
      async update({ args, query }) {
        const saved = await query(args);
        attempts.receipts++;
        if (attempts.failReceipt) throw new Error("Injected avatar receipt failure");
        return saved;
      },
    },
  } });
  const { localMediaEnabled } = await import("../../lib/media/private-blob");
  assert.equal(localMediaEnabled(), true);
  const { listStoredMedia } = await import("../../lib/media/storage");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { idempotencyRecordId } = await import("../../lib/api/v1/idempotency");
  const { POST } = await import("../../app/api/v1/me/avatar/route");
  const familyId = randomUUID(), expiresAt = new Date(Date.now() + 600_000);
  await db.user.create({ data: {
    id: actor, username: "qa_" + actor.slice(0, 12), nickname: "Initial name", avatarUrl: "p01",
    hashedPassword: "unused", onboardingComplete: true,
    sessions: { create: { tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt } },
  } });
  headers.set("authorization", "Bearer " + (await signAccessToken(actor, { kind: "IOS", familyId })).token);
  const receiptId = idempotencyRecordId("native-profile-avatar-upload", actor, key);
  const post = (bytes = png, language = "en", requestKey: string = key, lookup?: string) => {
    const requestHeaders = new Headers(headers);
    if (lookup !== undefined) requestHeaders.set("Idempotency-Replay-Only", lookup);
    requestHeaders.set("Idempotency-Key", requestKey);
    requestHeaders.set("Accept-Language", language);
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "avatar.png", { type: "image/png" }));
    return POST(new Request("http://localhost/api/v1/me/avatar", { method: "POST", headers: requestHeaders, body: form }));
  };
  const snapshot = async () => ({
    user: await db.user.findUniqueOrThrow({ where: { id: actor }, include: { userLanguages: true } }),
    receipt: await db.apiIdempotencyRecord.findUnique({ where: { id: receiptId } }),
    files: (await listStoredMedia("public")).blobs.map(row => row.url),
    jobs: await db.mediaDeletionJob.findMany({ where: { url: { startsWith: prefix } } }),
  });
  return { actor, db, receiptId, attempts, post, snapshot, prefix };
}

async function success(response: Response, replayed = false) {
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("Idempotency-Replayed"), replayed ? "true" : null);
  return (await response.json()).data;
}

test("UC14.8 avatar lookup cannot start an upload for a missing or expired receipt", options, async t => {
  const { db, post, snapshot, receiptId, attempts } = await setup(t);
  const lookup = (bytes = png, header = "true") => post(bytes, "en", undefined, header);
  const missing = async () => {
    const before = await snapshot();
    const uploads = attempts.uploads;
    const result = await lookup();
    assert.equal(result.status, 404);
    const { error } = await result.json();
    assert.equal(error.code, "NOT_FOUND");
    assert.equal(error.field, "Idempotency-Key");
    assert.equal(error.retryable, false);
    assert.deepEqual(await snapshot(), before);
    assert.equal(attempts.uploads, uploads);
  };
  await missing();
  assert.equal((await lookup(png, "false")).status, 422);
  const first = await success(await post());
  assert.deepEqual(await success(await lookup(), true), first);
  assert.equal((await lookup(otherPng)).status, 409);
  await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { expiresAt: new Date(0) } });
  await missing();
  assert.equal(attempts.uploads, 1);
});

test("UC14.8 a missing receipt before commit can be retried with the original key without a second file", options, async t => {
  const { post, snapshot, attempts } = await setup(t);
  let observedMissing = false;
  attempts.duringUpload = async () => {
    // This connection cannot see the first request's uncommitted claim yet.
    const lookup = await post(png, "en", undefined, "true");
    assert.equal(lookup.status, 404);
    assert.equal((await lookup.json()).error.field, "Idempotency-Key");
    observedMissing = true;
  };
  const initial = await success(await post());
  assert.equal(observedMissing, true);
  const before = await snapshot();
  assert.deepEqual(before.files, [initial.avatar.url]);
  // The user explicitly reselects the same image after reviewing the profile.
  assert.deepEqual(await success(await post(), true), initial);
  assert.deepEqual(await snapshot(), before);
  assert.equal(attempts.uploads, 1);
  assert.equal(attempts.receipts, 1);
});

test("UC14.8 avatar upload cannot overwrite a preset chosen while the upload is pending", options, async t => {
  const { actor, db, post, attempts, snapshot } = await setup(t);
  let switched = false;
  // The uploader awaits its day allowance after the route has read the old
  // avatar. Commit another device's edit before the local upload returns.
  attempts.duringUpload = async () => {
    await db.user.update({ where: { id: actor }, data: { avatarUrl: "p08" } });
    switched = true;
  };
  const response = await post();
  assert.equal(switched, true);
  const saved = await snapshot();
  assert.equal(saved.user.avatarUrl, "p08");
  assert.equal(response.status, 409);
  const result = await response.json();
  assert.equal(result.error.code, "STATE_CONFLICT");
  assert.equal(result.data, undefined);
  assert.equal(saved.receipt, null);
  assert.deepEqual(saved.files, []);
  assert.deepEqual(saved.jobs, []);
});

test("UC14.8 avatar receipts store only uploaded media and never a profile snapshot", options, async t => {
  const { post, snapshot, prefix } = await setup(t);
  const first = await success(await post());
  const stored = await snapshot();
  assert.ok(first.avatar.url.startsWith(prefix));
  assert.deepEqual(first.avatar, { url: stored.user.avatarUrl, contentType: "image/png", width: 1, height: 1, byteSize: png.length });
  assert.equal(first.profile.avatarUrl, first.avatar.url);
  assert.deepEqual(stored.receipt?.responseBody, { avatar: first.avatar });
  assert.deepEqual(stored.files, [first.avatar.url]);
});

test("UC14.8 avatar duplicate requests share one upload and another image conflicts with that key", options, async t => {
  const { post, attempts, snapshot } = await setup(t);
  const responses = await Promise.all([post(), post(), post()]);
  const originals = responses.filter(r => !r.headers.has("Idempotency-Replayed"));
  assert.equal(originals.length, 1);
  const first = await success(originals[0]);
  for (const replay of responses.filter(r => r !== originals[0])) {
    assert.deepEqual(await success(replay, true), first);
  }
  const before = await snapshot();
  assert.deepEqual(before.files, [first.avatar.url]);
  const changed = await post(otherPng);
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error.code, "IDEMPOTENCY_CONFLICT");
  assert.deepEqual(await success(await post(), true), first);
  assert.deepEqual(await snapshot(), before);
  assert.equal(attempts.uploads, 1);
  assert.equal(attempts.receipts, 1);
});

test("UC14.8 avatar receipt failure rolls back the profile, removes only the failed file and permits a retry", options, async t => {
  const { post, attempts, snapshot } = await setup(t);
  const previous = await success(await post(otherPng, "en", randomUUID()));
  const initial = await snapshot();
  assert.deepEqual(initial.files, [previous.avatar.url]);
  assert.equal(initial.receipt, null);
  attempts.failReceipt = true;
  const failed = await post();
  assert.equal(failed.status, 500);
  assert.equal(attempts.receipts, 2);
  assert.equal(attempts.uploads, 2);
  assert.deepEqual(await snapshot(), initial);

  attempts.failReceipt = false;
  const next = await success(await post());
  assert.notEqual(next.avatar.url, previous.avatar.url);
  const recovered = await snapshot();
  assert.equal(recovered.user.avatarUrl, next.avatar.url);
  assert.deepEqual(recovered.files, [next.avatar.url]);
  assert.deepEqual(recovered.jobs, []);
  assert.deepEqual(await success(await post(), true), next);
  assert.deepEqual(await snapshot(), recovered);
  assert.equal(attempts.uploads, 3);
});

for (const format of ["current", "legacy"] as const) {
  for (const change of ["edited profile", "replaced avatar"] as const) {
    test(`UC14.8 avatar replay with ${format} receipt after another device ${change}`, options, async t => {
      const { actor, db, receiptId, attempts, post, snapshot } = await setup(t);
      const first = await success(await post());
      if (format === "legacy") {
        await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { responseBody: first } });
      }
      await db.user.update({ where: { id: actor }, data: {
        nickname: "Updated name", bio: "New bio", userLanguages: { create: { tag: "GERMAN", proficiency: "FLUENT" } },
        ...(change === "replaced avatar" ? { avatarUrl: "p08" } : {}),
      } });
      const before = await snapshot();
      const response = await post(png, "zh-CN");
      if (change === "replaced avatar") {
        assert.equal(response.status, 409);
        const result = await response.json();
        assert.equal(result.error.code, "STATE_CONFLICT");
        assert.equal(result.data, undefined);
        assert.ok(!JSON.stringify(result).includes(first.avatar.url));
        assert.ok(!JSON.stringify(result).includes(first.profile.nickname));
      } else {
        const replay = await success(response, true);
        assert.deepEqual(replay.avatar, first.avatar);
        assert.equal(replay.profile.avatarUrl, first.avatar.url);
        assert.equal(replay.profile.nickname, "Updated name");
        assert.equal(replay.profile.displayName, "Updated name");
        assert.equal(replay.profile.tagline, "New bio");
        assert.equal(replay.profile.locale, "zh-CN");
        assert.deepEqual(replay.profile.languages, [{ tag: "GERMAN", proficiency: "FLUENT" }]);
      }
      assert.deepEqual(await snapshot(), before);
      assert.equal(attempts.uploads, 1);
    });
  }
}
