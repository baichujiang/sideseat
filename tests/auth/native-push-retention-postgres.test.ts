import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const originalResolve = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
    : originalResolve.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const target = url && URL.canParse(url) ? new URL(url) : null;
const local = target && ["postgres:", "postgresql:"].includes(target.protocol)
  && ["localhost", "127.0.0.1"].includes(target.hostname) && target.port && /^\/sideseat_[a-z0-9_]+_test$/.test(target.pathname)
  && [...target.searchParams.keys()].every(key => key === "schema");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function fixture(t: TestContext) {
  const { prisma } = await import("../../lib/db/prisma");
  const { saveNativeDevice, revokeNativeDevice } = await import("../../lib/push/native-registration");
  const sessions = await import("../../lib/auth/native-session");
  const users: string[] = [];
  const ids = new Set<string>();
  const phone = { id: randomUUID(), name: "QA", appVersion: "1", platformVersion: "1" };
  t.after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.nativePushRegistration.deleteMany({ where: { id: { in: [...ids] } } });
    await prisma.$disconnect();
  });
  async function account() {
    const user = await prisma.user.create({ data: {
      username: "qa_" + randomUUID().slice(0, 12), nickname: "QA", hashedPassword: "unused", onboardingComplete: true,
    } });
    users.push(user.id);
    return { userId: user.id, ...await sessions.createNativeSession(user.id, phone) };
  }
  function registration(generation = 1) {
    const installationId = randomUUID();
    const id = digest("installation:" + installationId);
    ids.add(id);
    const data = {
      installationId, generation, revocationKey: randomUUID(), token: randomUUID(), deviceId: phone.id, platform: "ios" as const,
    };
    return { id, data };
  }
  function legacy(token = randomUUID()) {
    const data = { revocationKey: randomUUID(), token, deviceId: phone.id, platform: "ios" as const };
    const id = digest(data.token + ":" + digest(data.revocationKey));
    ids.add(id);
    return { id, data };
  }
  const state = (id: string) => prisma.nativePushRegistration.findUniqueOrThrow({ where: { id } });
  async function compacted(id: string, generation: number) {
    const row = await state(id);
    assert(row.revokedAt && row.updatedAt);
    assert.deepEqual(row, {
      id, generation, bindingHash: null, sessionHash: null, revokedAt: row.revokedAt, updatedAt: row.updatedAt,
    });
    return row;
  }
  function save(owner: { userId: string; familyId: string }, data: Parameters<typeof saveNativeDevice>[1]) {
    return saveNativeDevice(owner.userId, data, "QA client", "native", owner.familyId);
  }
  const device = (token: string) => prisma.nativePushDevice.findUnique({ where: { token } });
  return { prisma, sessions, phone, account, registration, legacy, compacted, state, save, device, revokeNativeDevice };
}

test("Account erasure removes push addresses and identity digests without reopening old generations", { skip: !local }, async t => {
  const { prisma, account, registration, legacy, save, state, compacted, revokeNativeDevice } = await fixture(t);
  const { eraseAccountRecords } = await import("../../lib/api/v1/account-service");
  const owner = await account(), next = await account();
  const current = registration(9), old = legacy(), preMigration = legacy();
  assert.equal(await save(owner, current.data), "saved");
  assert.equal(await save(owner, old.data), "saved");
  // Some devices already had a removal key before the generation ledger.
  await prisma.nativePushDevice.create({ data: {
    userId: owner.userId, token: preMigration.data.token, platform: "ios", revocationHash: digest(preMigration.data.revocationKey),
  } });
  const active = await state(current.id);
  assert(active.bindingHash && active.sessionHash && !active.revokedAt);
  const [erased, renewed] = await Promise.all([eraseAccountRecords(owner.userId), save(owner, current.data)]);
  assert(erased.deleted);
  assert(["saved", "unauthorized"].includes(renewed));
  assert.equal(await prisma.nativePushDevice.count({ where: { userId: owner.userId } }), 0);
  await compacted(current.id, 9);
  for (const entry of [old, preMigration]) {
    await compacted(entry.id, 0);
    assert.equal(await save(next, entry.data), "stale");
  }
  assert.equal(await save(owner, current.data), "unauthorized");
  assert.equal(await save(next, { ...current.data, generation: 8 }), "stale");
  assert.equal(await save(next, current.data), "stale");
  assert.equal(await save(next, { ...current.data, generation: 10, revocationKey: randomUUID() }), "saved");
  await revokeNativeDevice(current.data);
  assert.equal((await state(current.id)).revokedAt, null);
});

test("A legacy key cannot move to another signed-in phone or revoke an upgraded registration", { skip: !local }, async t => {
  const { account, sessions, phone, registration, legacy, save, compacted, device, revokeNativeDevice } = await fixture(t);
  const owner = await account();
  const otherPhone = { ...phone, id: randomUUID() };
  const other = { userId: owner.userId, ...await sessions.createNativeSession(owner.userId, otherPhone) };
  const first = legacy(), next = legacy(first.data.token);
  assert.equal(await save(owner, first.data), "saved");
  assert.equal(await save(other, { ...first.data, deviceId: otherPhone.id }), "stale");
  assert.equal(await save(other, { ...first.data, deviceId: otherPhone.id, token: randomUUID() }), "stale");
  assert.equal((await device(first.data.token))?.sessionFamilyId, owner.familyId);
  const moved = { ...next.data, deviceId: otherPhone.id };
  assert.equal(await save(other, moved), "saved");
  await compacted(first.id, 0);
  const modern = { ...registration().data, ...moved };
  assert.equal(await save(other, modern), "saved");
  await compacted(next.id, 0);
  await revokeNativeDevice(first.data);
  await revokeNativeDevice(moved);
  assert.equal(await save(owner, first.data), "stale");
  assert.equal((await device(first.data.token))?.sessionFamilyId, other.familyId);
  await revokeNativeDevice(modern);
  assert.equal(await save(other, moved), "stale");
});

test("Erasing an old owner cannot revoke a concurrent account switch on the same token and key", { skip: !local }, async t => {
  const { account, registration, save, state, device, revokeNativeDevice } = await fixture(t);
  const { eraseAccountRecords } = await import("../../lib/api/v1/account-service");
  const old = await account(), next = await account();
  const { id, data } = registration();
  assert.equal(await save(old, data), "saved");
  const newData = { ...data, generation: 2 };
  const [erased, registered] = await Promise.all([eraseAccountRecords(old.userId), save(next, newData)]);
  assert(erased.deleted);
  assert.equal(registered, "saved");
  await revokeNativeDevice(data);
  assert.equal((await device(data.token))?.userId, next.userId);
  const current = await state(id);
  assert.equal(current.generation, 2);
  assert.equal(current.revokedAt, null);
  assert.equal(current.sessionHash, digest(next.userId + ":" + next.familyId));
  assert.equal(await save(next, data), "stale");
});

test("A newer removal retires an older address and repeated or late removals cannot change the high-water mark", { skip: !local }, async t => {
  const { prisma, account, registration, save, compacted, device, revokeNativeDevice } = await fixture(t);
  const owner = await account();
  const { id, data } = registration();
  assert.equal(await save(owner, data), "saved");
  const next = { ...data, token: randomUUID(), revocationKey: randomUUID(), generation: 2 };
  await revokeNativeDevice(next);
  assert.equal(await device(data.token), null);
  const deleted = await compacted(id, 2);
  await revokeNativeDevice(data);
  await revokeNativeDevice(next);
  assert.deepEqual(await compacted(id, 2), deleted);
  assert.equal(await save(owner, data), "stale");
  assert.equal(await save(owner, next), "stale");
  const third = { ...next, generation: 3, revocationKey: randomUUID() };
  assert.equal(await save(owner, third), "saved");
  const before = await device(third.token);
  assert(before);
  const fourth = { ...third, generation: 4 };
  assert.equal(await save(owner, fourth), "saved");
  assert.notEqual((await device(third.token))?.id, before.id);
  await revokeNativeDevice(third);
  assert.equal(await save(owner, fourth), "saved");
  // Provider invalidation also goes through the same compaction trigger.
  await prisma.nativePushDevice.delete({ where: { token: fourth.token } });
  await compacted(id, 4);
  assert.equal(await save(owner, fourth), "stale");
});

test("Native refresh keeps a binding but replacement, logout and remote removal compact only the affected family", { skip: !local }, async t => {
  const { account, registration, save, compacted, phone, sessions, device } = await fixture(t);
  const owner = await account(), first = registration(), second = registration();
  const otherPhone = { ...phone, id: randomUUID() };
  const other = { userId: owner.userId, ...await sessions.createNativeSession(owner.userId, otherPhone) };
  assert.equal(await save(owner, first.data), "saved");
  const otherData = { ...second.data, deviceId: otherPhone.id };
  assert.equal(await save(owner, otherData), "unauthorized");
  assert.equal(await save(other, otherData), "saved");
  const rotated = await sessions.rotateNativeSession(owner.refreshToken, phone);
  assert(rotated.ok);
  assert.equal(await save(owner, first.data), "saved");
  const login = { userId: owner.userId, ...await sessions.createNativeSession(owner.userId, phone) };
  await compacted(first.id, 1);
  assert.equal(await device(first.data.token), null);
  assert.equal(await save(owner, first.data), "unauthorized");
  assert.equal(await save(login, first.data), "stale");
  const renewed = { ...first.data, generation: 2, revocationKey: randomUUID() };
  assert.equal(await save(login, renewed), "saved");
  await sessions.revokeNativeSession(rotated.credentials.refreshToken, renewed.token);
  assert.equal((await device(renewed.token))?.sessionFamilyId, login.familyId);
  await sessions.revokeNativeSession(login.refreshToken);
  await compacted(first.id, 2);
  assert.equal(await device(renewed.token), null);
  assert.equal((await device(otherData.token))?.sessionFamilyId, other.familyId);
  assert(await sessions.revokeNativeDeviceSession(owner.userId, other.familyId));
  await compacted(second.id, 1);
  assert.equal(await device(otherData.token), null);
});

test("Native registration rejects a bearer for another phone even if both devices are signed in", { skip: !local }, async t => {
  const { account, phone, sessions, registration } = await fixture(t);
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { POST } = await import("../../app/api/v1/push/devices/route");
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const owner = await account();
  const second = await sessions.createNativeSession(owner.userId, { ...phone, id: randomUUID() });
  const headers = new Headers({ "content-type": "application/json" });
  t.mock.method(next, "headers", async () => headers);
  const { data } = registration();
  async function post(familyId: string) {
    const { token } = await signAccessToken(owner.userId, { kind: "IOS", familyId });
    headers.set("authorization", "Bearer " + token);
    return POST(new Request("http://localhost/api/v1/push/devices", { method: "POST", headers, body: JSON.stringify(data) }));
  }
  assert.equal((await post(second.familyId)).status, 401);
  assert.equal((await post(owner.familyId)).status, 201);
});

test("Only a native bearer can bind or drop an iOS address, even for an older phone with no device id", { skip: !local }, async t => {
  const { account, phone, sessions, device, legacy } = await fixture(t);
  const { createSession } = await import("../../lib/auth/session");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { saveNativeDevice } = await import("../../lib/push/native-registration");
  const route = await import("../../app/api/v1/push/devices/route");
  const capacitor = await import("../../app/api/push/native-register/route");
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const headers = new Headers({ "content-type": "application/json" });
  const cookies = new Map<string, string>();
  t.mock.method(next, "headers", async () => headers);
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
    set: (name: string, value: string) => cookies.set(name, value),
    delete: (name: string) => cookies.delete(name),
  }));
  const owner = await account();
  const newer = await sessions.createNativeSession(owner.userId, { ...phone, id: randomUUID() });
  const browser = await createSession(owner.userId);
  const bearer = async (familyId: string) => {
    const { token } = await signAccessToken(owner.userId, { kind: "IOS", familyId });
    headers.set("authorization", "Bearer " + token);
  };
  const data = { token: randomUUID(), platform: "ios" as const };
  const send = (method: "POST" | "DELETE", body: object = data) => route[method](new Request("http://localhost/api/v1/push/devices", {
    method, headers, body: JSON.stringify(body),
  }));
  assert.equal(await saveNativeDevice(owner.userId, data, "QA client", "native"), "unauthorized");
  assert.equal((await send("POST")).status, 401); // valid browser cookie
  headers.set("authorization", "Bearer " + browser.accessToken);
  assert.equal((await send("POST")).status, 401);
  assert.equal(await device(data.token), null);
  const shell = { token: randomUUID(), platform: "ios" };
  assert.equal((await capacitor.POST(new Request("http://localhost/api/push/native-register", {
    method: "POST", headers, body: JSON.stringify(shell),
  }))).status, 201);
  assert.equal((await device(shell.token))?.userId, owner.userId);

  await bearer(owner.familyId);
  assert.equal((await send("POST")).status, 201);
  assert.equal((await device(data.token))?.sessionFamilyId, owner.familyId);
  const keyed = legacy().data;
  assert.equal((await send("POST", { ...keyed, deviceId: undefined })).status, 201);
  assert.equal((await device(keyed.token))?.sessionFamilyId, owner.familyId);
  headers.set("authorization", "Bearer " + browser.accessToken);
  const fromShell = (method: "POST" | "DELETE", body: object) => capacitor[method](new Request("http://localhost/api/push/native-register", {
    method, headers, body: JSON.stringify(body),
  }));
  assert.equal((await fromShell("POST", data)).status, 409);
  assert.equal((await fromShell("DELETE", data)).status, 200);
  assert.equal((await device(data.token))?.sessionFamilyId, owner.familyId);
  assert.equal((await fromShell("DELETE", shell)).status, 200);
  assert.equal(await device(shell.token), null);
  assert.equal((await send("DELETE")).status, 401);
  headers.delete("authorization");
  assert.equal((await send("DELETE")).status, 401);
  await bearer(newer.familyId);
  assert.equal((await send("DELETE")).status, 200);
  assert.equal((await device(data.token))?.sessionFamilyId, owner.familyId);
  await sessions.revokeNativeSession(owner.refreshToken);
  assert.equal(await device(data.token), null);
  assert.equal(await device(keyed.token), null);
  await bearer(owner.familyId);
  assert.equal((await send("POST")).status, 401);
  assert.equal(await device(data.token), null);
});

test("Expired native and web addresses are pruned in batches without racing a renewal or forgetting a revocation", { skip: !local }, async t => {
  const { prisma, account, registration, save, compacted, device } = await fixture(t);
  const { cleanupExpiredPushAddresses } = await import("../../lib/push/retention");
  const owner = await account(), expired = registration(), renewing = registration();
  assert.equal(await save(owner, expired.data), "saved");
  assert.equal(await save(owner, renewing.data), "saved");
  // Use a historical cutoff to avoid touching other test suites' leases.
  const cutoff = new Date("1900-01-01T00:00:00Z");
  const where = { userId: owner.userId };
  await prisma.nativePushDevice.updateMany({ where, data: { leaseExpiresAt: cutoff } });
  await prisma.pushSubscription.createMany({ data: Array.from({ length: 502 }, (_, index) => ({
    ...where, endpoint: "https://push.invalid/" + randomUUID(), p256dh: randomUUID(), auth: randomUUID(),
    leaseExpiresAt: index === 501 ? new Date(Date.now() + 86_400_000) : cutoff,
  })) });
  await prisma.$transaction(async tx => {
    // The address is still expired to the cleanup snapshot but locked by the
    // renewal. SKIP LOCKED lets the cleanup finish without waiting for us.
    await tx.nativePushDevice.update({
      where: { token: renewing.data.token }, data: { leaseExpiresAt: new Date(Date.now() + 86_400_000) },
    });
    assert.deepEqual(await cleanupExpiredPushAddresses(cutoff), {
      expiredNativeDevices: 1, expiredPushSubscriptions: 501, pushCleanupHasMore: false,
    });
  });
  assert.equal(await device(expired.data.token), null);
  assert(await device(renewing.data.token));
  assert.equal(await prisma.pushSubscription.count({ where }), 1);
  await compacted(expired.id, 1);
  assert.equal(await save(owner, expired.data), "stale");
  assert.equal(await save(owner, renewing.data), "saved");
  assert.deepEqual(await cleanupExpiredPushAddresses(cutoff), {
    expiredNativeDevices: 0, expiredPushSubscriptions: 0, pushCleanupHasMore: false,
  });
});
