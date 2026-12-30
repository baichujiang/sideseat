import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+_test$/.test(url.pathname)
  && [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));
const options = { skip: !isolated && "requires disposable localhost PostgreSQL" };

async function setup(t: TestContext) {
  const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
  const resolve = resolver._resolveFilename;
  t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
    return id === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : resolve.call(this, id, ...args);
  });
  const slot = globalThis as { prisma?: unknown };
  const previous = slot.prisma, env = { ...process.env };
  const actor = randomUUID();
  const db = new PrismaClient();
  const root = await mkdtemp(join(tmpdir(), "sideseat-avatar-preset-"));
  const urls: string[] = [];
  t.after(async () => {
    slot.prisma = previous;
    process.env = env;
    try {
      await db.mediaDeletionJob.deleteMany({ where: { url: { in: urls } } });
      await db.user.deleteMany({ where: { id: actor } });
    } finally { await Promise.all([db.$disconnect(), rm(root, { recursive: true, force: true })]); }
  });
  process.env = { ...env, NODE_ENV: "test", MEDIA_LOCAL_STORAGE: "1", MEDIA_LOCAL_DIR: root,
    ACCESS_TOKEN_SECRET: randomUUID(), NEXT_PUBLIC_APP_URL: "http://localhost" };
  delete process.env.VERCEL;
  for (const name of Object.keys(process.env)) {
    if (name.endsWith("BLOB_READ_WRITE_TOKEN") || /^(APNS|VAPID|RESEND)_/.test(name)) delete process.env[name];
  }
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("No external delivery"); });
  t.after(() => { assert.equal(network.mock.callCount(), 0); });
  const logs: string[] = [];
  for (const level of ["error", "warn"] as const) {
    t.mock.method(console, level, (...args: unknown[]) => { logs.push(inspect(args)); });
  }
  const cookies = new Map<string, string>();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => new Headers());
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
    set: (name: string, value: string) => cookies.set(name, value),
    delete: (name: string) => cookies.delete(name),
  }));
  const { localMediaEnabled } = await import("../../lib/media/private-blob");
  assert.equal(localMediaEnabled(), true);
  const { putStoredMedia, listStoredMedia } = await import("../../lib/media/storage");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  for (const owner of [actor, randomUUID()]) {
    const stored = await putStoredMedia("public", "avatars/custom/" + owner + "/test.png", png, "image/png");
    urls.push(stored.url);
  }
  const [old, unrelated] = urls;
  const hooks = { queues: 0, failQueue: false, failCleanup: false, beforeLock: undefined as (() => Promise<void>) | undefined };
  const interleave = async () => {
    const step = hooks.beforeLock;
    hooks.beforeLock = undefined;
    await step?.();
  };
  slot.prisma = db.$extends({ query: {
    async $queryRaw({ args, query }) { await interleave(); return query(args); },
    user: {
      async update({ args, query }) { await interleave(); return query(args); },
    },
    mediaDeletionJob: {
      async createMany({ args, query }) {
        hooks.queues++;
        if (hooks.failQueue) throw new Error("Could not queue " + old);
        return query(args);
      },
      async findMany({ args, query }) {
        if (hooks.failCleanup) throw new Error("Could not retrieve " + old);
        return query(args);
      },
    },
  } });
  const { createSession } = await import("../../lib/auth/session");
  const { POST } = await import("../../app/api/profile/avatar/route");
  await db.user.create({ data: {
    id: actor, username: "qa_" + actor.slice(0, 12), avatarUrl: old, hashedPassword: "unused", onboardingComplete: true,
  } });
  await createSession(actor);
  const post = (avatarId = "p08") => POST(new Request("http://localhost/api/profile/avatar", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ avatarId }),
  }));
  const snapshot = async () => ({
    avatar: (await db.user.findUniqueOrThrow({ where: { id: actor } })).avatarUrl,
    jobs: (await db.mediaDeletionJob.findMany({ where: { url: { in: urls } } })).map(row => row.url),
    files: (await listStoredMedia("public")).blobs.map(row => row.url).sort(),
  });
  return { db, actor, old, unrelated, hooks, logs, post, snapshot };
}

test("UC14.8 avatar preset remains saved when immediate cleanup cannot read the committed job", options, async t => {
  const { old, unrelated, hooks, logs, post, snapshot } = await setup(t);
  hooks.failCleanup = true;
  const response = await post();
  assert.deepEqual(await snapshot(), { avatar: "p08", jobs: [old], files: [old, unrelated].sort() });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, data: { avatarId: "p08" } });
  assert.ok(logs.length);
  assert.ok(!logs.join(" ").includes(old));
  hooks.failCleanup = false;
  const { processMediaDeletionJobs } = await import("../../lib/media/lifecycle");
  await processMediaDeletionJobs({ urls: [old] });
  assert.deepEqual(await snapshot(), { avatar: "p08", jobs: [], files: [unrelated] });
});

test("UC14.8 avatar preset rolls back if the old photo cannot be queued", options, async t => {
  const { old, hooks, logs, post, snapshot } = await setup(t);
  const initial = await snapshot();
  hooks.failQueue = true;
  const response = await post();
  assert.equal(response.status, 400);
  assert.equal((await response.json()).success, false);
  assert.deepEqual(await snapshot(), initial);
  assert.ok(!logs.join(" ").includes(old));
});

test("UC14.8 avatar preset cleans the custom photo committed just before its write lock", options, async t => {
  const { actor, db, hooks, old, unrelated, post, snapshot } = await setup(t);
  await db.user.update({ where: { id: actor }, data: { avatarUrl: "p01" } });
  // Another connection commits an upload between authentication and the first
  // locking operation. An unlocked earlier SELECT would still report p01.
  hooks.beforeLock = async () => {
    await db.user.update({ where: { id: actor }, data: { avatarUrl: old } });
  };
  assert.equal((await post()).status, 200);
  assert.equal(hooks.beforeLock, undefined);
  assert.deepEqual(await snapshot(), { avatar: "p08", jobs: [], files: [unrelated] });
});

test("UC14.8 avatar preset does not claim another account's custom photo for cleanup", options, async t => {
  const { actor, db, hooks, old, unrelated, post, snapshot } = await setup(t);
  await db.user.update({ where: { id: actor }, data: { avatarUrl: unrelated } });
  assert.equal((await post()).status, 200);
  assert.equal(hooks.queues, 0);
  assert.deepEqual(await snapshot(), { avatar: "p08", jobs: [], files: [old, unrelated].sort() });
});

test("UC14.8 avatar preset keeps a photo still referenced by another profile field", options, async t => {
  const { actor, db, old, unrelated, post, snapshot } = await setup(t);
  await db.userLifePhoto.create({ data: { userId: actor, url: old, sortOrder: 0 } });
  assert.equal((await post()).status, 200);
  assert.deepEqual(await snapshot(), { avatar: "p08", jobs: [], files: [old, unrelated].sort() });
});

test("UC14.8 avatar preset simultaneous choices queue the replaced custom photo once", options, async t => {
  const { hooks, unrelated, post, snapshot } = await setup(t);
  const choices = ["p08", "p09"];
  const replies = await Promise.all(choices.map(id => post(id)));
  assert.deepEqual(replies.map(response => response.status), [200, 200]);
  const final = await snapshot();
  assert.ok(final.avatar && choices.includes(final.avatar));
  assert.equal(hooks.queues, 1);
  assert.deepEqual(final.jobs, []);
  assert.deepEqual(final.files, [unrelated]);
});

test("UC14.8 avatar preset tolerates an already missing old photo and a repeated save", options, async t => {
  const { old, unrelated, hooks, post, snapshot } = await setup(t);
  const { deleteStoredMedia } = await import("../../lib/media/storage");
  await deleteStoredMedia("public", old);
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200);
  assert.equal(hooks.queues, 1);
  assert.deepEqual(await snapshot(), { avatar: "p08", jobs: [], files: [unrelated] });
});

test("UC14.8 avatar preset replaces a legacy inline image without a storage job", options, async t => {
  const { actor, db, hooks, old, unrelated, logs, post, snapshot } = await setup(t);
  const inline = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  await db.user.update({ where: { id: actor }, data: { avatarUrl: inline } });
  hooks.failCleanup = true;
  assert.equal((await post()).status, 200);
  assert.equal(hooks.queues, 0);
  assert.deepEqual(logs, []);
  assert.deepEqual(await snapshot(), { avatar: "p08", jobs: [], files: [old, unrelated].sort() });
});
