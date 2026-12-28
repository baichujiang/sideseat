import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const originalResolve = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : originalResolve.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const target = url && URL.canParse(url) ? new URL(url) : null;
const local = target && ["postgres:", "postgresql:"].includes(target.protocol)
  && ["localhost", "127.0.0.1"].includes(target.hostname) && target.port && /^\/sideseat_[a-z0-9_]+$/.test(target.pathname)
  && [...target.searchParams.keys()].every(key => key === "schema");
const webPushRow = (userId: string) => ({
  userId, endpoint: "https://example.invalid/push/" + randomUUID(), p256dh: randomUUID(), auth: randomUUID(),
});

test("Transition summary returns anonymous counts for pre-existing non-guests only", { skip: !local }, async t => {
  const { prisma } = await import("../../lib/db/prisma");
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const start = "2001-01-01T00:00:00.000Z";
  const earlier = new Date(Date.parse(start) - 1);
  const summary = () => JSON.parse(execFileSync(process.execPath, [
    "--import", "tsx", "scripts/recovery-transition.ts", "summary",
  ], {
    encoding: "utf8", env: {
      ...process.env, RECOVERY_TRANSITION_START_AT: start, RECOVERY_TRANSITION_DAYS: "30",
    },
  }));
  const baseline = summary();
  t.after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });
  await prisma.user.createMany({ data: ids.map((id, i) => ({
    id, username: id.slice(0, 15), hashedPassword: "unused", createdAt: i === 3 ? new Date(start) : earlier,
    isGuest: i === 2, email: id + "@example.invalid", emailVerifiedAt: earlier,
    recoveryEmail: i === 1 ? "verified-" + id + "@example.invalid" : null,
    recoveryEmailVerifiedAt: i === 1 ? earlier : null,
  })) });
  assert.deepEqual(summary(), {
    phase: "ended", start, end: "2001-01-31T00:00:00.000Z",
    total: baseline.total + 2, verified: baseline.verified + 1, unbound: baseline.unbound + 1,
  });
});

test("Recovery requires a separate proof and survives school changes without carrying codes across owners", { skip: !local }, async t => {
  const { prisma } = await import("../../lib/db/prisma");
  const { emailOtpKey, hashEmailOtp, verifyEmailOtp } = await import("../../lib/auth/email-otp");
  const { bindRecoveryEmail, recoveryAccount } = await import("../../lib/auth/recovery-email");
  const { mirrorSchoolVerificationToUser, upsertSchoolVerificationState, schoolAddressTaken } = await import("../../lib/verification/school-state");
  const id = randomUUID();
  const other = randomUUID();
  const email = id + "@example.invalid";
  const next = other + "@example.invalid";
  const schoolEmail = "school-" + email;
  t.after(async () => {
    await prisma.emailOtpChallenge.deleteMany({ where: { email: { in: [email, next].map(emailOtpKey) } } });
    await prisma.user.deleteMany({ where: { id: { in: [id, other] } } });
    await prisma.$disconnect();
  });
  const a = await prisma.user.create({ data: {
    id, username: id.slice(0, 15), email: schoolEmail, emailVerifiedAt: new Date(), hashedPassword: "unused",
  } });
  const b = await prisma.user.create({ data: { id: other, username: other.slice(0, 15), hashedPassword: "unused" } });
  assert.equal(await recoveryAccount(schoolEmail), null);
  async function issue(owner: Pick<typeof a, "id" | "hashedPassword" | "recoveryEmailVerifiedAt">,
    address: string, purpose: "bind_recovery" | "reset_password") {
    await prisma.emailOtpChallenge.create({ data: {
      email: emailOtpKey(address), purpose, codeHash: hashEmailOtp(address, "123456", purpose, owner),
      expiresAt: new Date(Date.now() + 60_000),
    } });
  }
  await issue(a, email, "bind_recovery");
  assert.equal(await bindRecoveryEmail(b, email, "123456"), false);
  assert.equal(await bindRecoveryEmail(a, email, "654321"), false);
  assert.equal(await recoveryAccount(email), null);
  assert.equal(await bindRecoveryEmail(a, email, "123456"), true);
  const old = await recoveryAccount(email);
  assert(old);
  await issue(old, email, "reset_password");
  await upsertSchoolVerificationState(prisma, id, "original", {
    email: "verified-" + email, emailVerifiedAt: new Date(), studentVerificationStatus: "VERIFIED",
  });
  await upsertSchoolVerificationState(prisma, id, "pending", { email: next, emailVerifiedAt: null });
  for (const school of ["original", "new", "pending", "original"]) {
    await mirrorSchoolVerificationToUser(prisma, id, school);
    assert.deepEqual(await recoveryAccount(email), old);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).email, schoolEmail);
    assert.equal(await recoveryAccount(next), null);
    assert.equal(await schoolAddressTaken(prisma, "verified-" + email, other), true);
  }
  await issue(old, next, "bind_recovery");
  assert.deepEqual(await recoveryAccount(email), old);
  assert.equal(await bindRecoveryEmail(old, next, "123456"), true);
  assert.equal(await recoveryAccount(email), null);
  await issue(b, email, "bind_recovery");
  assert.equal(await bindRecoveryEmail(b, email, "123456"), true);
  const current = await recoveryAccount(email);
  assert(current && current.id === other);
  assert.equal(await verifyEmailOtp(email, "123456", "reset_password", current), false);
  const moved = await recoveryAccount(next);
  assert(moved);
  await issue(moved, next, "reset_password");
  assert.equal(await verifyEmailOtp(next, "123456", "reset_password", { ...moved, hashedPassword: "changed" }), false);
  const used = await Promise.all([1, 2].map(() => verifyEmailOtp(next, "123456", "reset_password", moved)));
  assert.equal(used.filter(Boolean).length, 1);
});

test("Verified mailbox resets only its owner, clears old sessions and push devices, and returns a usable login name", { skip: !local }, async t => {
  process.env.ACCESS_TOKEN_SECRET = randomUUID();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const headers = new Headers({ "content-type": "application/json", authorization: "Bearer invalid" });
  t.mock.method(next, "headers", async () => headers);
  const cookies = new Map<string, string>();
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
    set: (name: string, value: string) => cookies.set(name, value),
    delete: (name: string) => cookies.delete(name),
  }));
  const { prisma } = await import("../../lib/db/prisma");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { hashEmailOtp, emailOtpKey } = await import("../../lib/auth/email-otp");
  const { verifyPassword } = await import("../../lib/auth/password");
  const route = await import("../../app/api/profile/recovery-email/route");
  const notice = await import("../../app/api/profile/recovery-transition/route");
  const { recoveryMigrationDate } = await import("../../lib/auth/recovery-transition");
  const migration = await recoveryMigrationDate(prisma);
  assert.ok(migration && migration <= new Date(), "The successful recovery migration determines the default campaign start");
  const start = Date.now() - 10_000;
  for (const [key, value] of Object.entries({
    RECOVERY_TRANSITION_START_AT: new Date(start).toISOString(), RECOVERY_TRANSITION_DAYS: "30",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous == null) delete process.env[key]; else process.env[key] = previous; });
  }
  const reset = await import("../../app/api/auth/forgot-password/reset/route");
  const email = randomUUID() + "@example.invalid";
  const user = await prisma.user.create({ data: {
    username: randomUUID().slice(0, 15), hashedPassword: "unused",
    sessions: { create: { tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } },
  } });
  t.after(async () => {
    await prisma.emailOtpChallenge.deleteMany({ where: { email: emailOtpKey(email) } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    await prisma.$disconnect();
  });
  const old = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
  await prisma.nativePushDevice.create({ data: { userId: user.id, platform: "ios", token: randomUUID() } });
  await prisma.pushSubscription.create({ data: webPushRow(user.id) });
  const request = (body: object) => new Request("http://localhost", { method: "POST", headers, body: JSON.stringify(body) });
  assert.equal((await route.GET()).status, 401);
  assert.equal((await notice.GET()).status, 401);
  headers.set("authorization", "Bearer " + (await signAccessToken(user.id, { kind: "WEB", sessionId: old.id })).token);
  assert.deepEqual((await (await route.GET()).json()).data, { email: null });
  assert.deepEqual((await (await notice.GET()).json()).data, { transitionEndsAt: null });
  await prisma.user.update({ where: { id: user.id }, data: { createdAt: new Date(start - 1) } });
  const transitionEndsAt = new Date(start + 30 * 86_400_000).toISOString();
  const reminder = await notice.GET();
  assert.equal(reminder.headers.get("cache-control"), "private, no-store");
  assert.deepEqual((await reminder.json()).data, { transitionEndsAt });
  assert.deepEqual((await (await route.GET()).json()).data, { email: null, transitionEndsAt });
  assert.deepEqual(await prisma.session.findUnique({ where: { id: old.id } }), old);
  assert.equal(await prisma.nativePushDevice.count({ where: { userId: user.id } }), 1);
  assert.equal(await prisma.pushSubscription.count({ where: { userId: user.id } }), 1);
  const code = "123456";
  const password = "new-" + randomUUID();
  const payload = { email, code, password, confirmPassword: password };
  const unknown = await reset.POST(request(payload));
  assert.equal(unknown.status, 400);
  const issue = async (purpose: "bind_recovery" | "reset_password") => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    await prisma.emailOtpChallenge.create({ data: {
      email: emailOtpKey(email), purpose, codeHash: hashEmailOtp(email, code, purpose, owner),
      expiresAt: new Date(Date.now() + 60_000),
    } });
  };
  await issue("bind_recovery");
  assert.equal((await route.PATCH(request({ email, code }))).status, 200);
  assert.deepEqual((await (await route.GET()).json()).data, { email });
  assert.deepEqual((await (await notice.GET()).json()).data, { transitionEndsAt: null });
  assert.deepEqual(await prisma.session.findUnique({ where: { id: old.id } }), old);
  await issue("reset_password");
  const wrong = await reset.POST(request({ ...payload, code: "654321" }));
  assert.equal(wrong.status, unknown.status);
  assert.deepEqual(await wrong.json(), await unknown.json());
  assert.equal(await prisma.pushSubscription.count({ where: { userId: user.id } }), 1);
  assert.equal((await route.GET()).status, 200);
  const { createNativeSession } = await import("../../lib/auth/native-session");
  const phone = await createNativeSession(user.id, { id: randomUUID(), name: "test", appVersion: "1", platformVersion: "17" });
  const phoneAccess = await signAccessToken(user.id, { kind: "IOS", familyId: phone.familyId });
  const response = await reset.POST(request(payload));
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.username, user.username);
  assert.equal(data.userId, user.id);
  assert.equal((await route.GET()).status, 401);
  headers.set("authorization", "Bearer " + phoneAccess.token);
  assert.equal((await route.GET()).status, 401);
  headers.set("authorization", "Bearer " + data.accessToken);
  assert.equal((await route.GET()).status, 200);
  assert.equal(await prisma.session.findUnique({ where: { id: old.id } }), null);
  assert.equal(await prisma.nativePushDevice.count({ where: { userId: user.id } }), 0);
  assert.equal(await prisma.pushSubscription.count({ where: { userId: user.id } }), 0);
  const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(updated.email, null);
  assert.equal(await verifyPassword(password, updated.hashedPassword), true);
  assert.equal((await reset.POST(request(payload))).status, 400);
});

test("Concurrent school confirmations never assign the same verified school address to two owners", { skip: !local }, async t => {
  const { prisma } = await import("../../lib/db/prisma");
  const { GET } = await import("../../app/api/student-verification/verify/route");
  const email = randomUUID() + "@example.invalid";
  const identities = [randomUUID(), randomUUID()];
  t.after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: identities } } });
    await prisma.$disconnect();
  });
  const requests = [];
  for (const id of identities) {
    const token = randomUUID();
    await prisma.user.create({ data: {
      id, username: id.slice(0, 15), hashedPassword: "unused", school: "TUM",
      schoolEmailVerifications: { create: {
        token: createHash("sha256").update(token).digest("hex"), school: "TUM", email, expiresAt: new Date(Date.now() + 60_000),
      } },
    } });
    requests.push(new Request("http://localhost/api/student-verification/verify?token=" + token));
  }
  const responses = await Promise.all(requests.map(request => GET(request)));
  assert.equal(responses.filter(reply => reply.headers.get("location")?.endsWith("verification=success")).length, 1);
  const where = { id: { in: identities } };
  assert.equal(await prisma.user.count({ where: { ...where, verifiedStudent: true } }), 1);
  assert.equal(await prisma.user.count({ where: { ...where, email: null, recoveryEmail: null } }), 2);
});

test("Web password change keeps only the active browser, revokes push, and rejects stale concurrent changes", { skip: !local }, async t => {
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const { REFRESH_COOKIE_NAME } = await import("../../lib/constants/app");
  const { prisma } = await import("../../lib/db/prisma");
  const { hashPassword, verifyPassword } = await import("../../lib/auth/password");
  const { changePasswordAndRevokeOtherSessions } = await import("../../lib/auth/session");
  const { PATCH } = await import("../../app/api/profile/password/route");
  const token = randomUUID();
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const headers = new Headers();
  t.mock.method(next, "headers", async () => headers);
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => name === REFRESH_COOKIE_NAME ? { value: token } : undefined,
  }));
  const currentPassword = "old-" + randomUUID();
  const password = "new-" + randomUUID();
  const expiresAt = new Date(Date.now() + 120_000);
  const user = await prisma.user.create({ data: {
    username: randomUUID().slice(0, 15), hashedPassword: await hashPassword(currentPassword),
    sessions: { create: [
      { tokenHash, expiresAt },
      { tokenHash: randomUUID(), expiresAt },
      { tokenHash: randomUUID(), expiresAt, clientKind: "IOS" },
    ] },
  } });
  t.after(async () => {
    await prisma.user.deleteMany({ where: { id: user.id } });
    await prisma.$disconnect();
  });
  const where = { userId: user.id };
  await prisma.nativePushDevice.create({ data: { ...where, platform: "ios", token: randomUUID() } });
  await prisma.pushSubscription.create({ data: webPushRow(user.id) });
  const { getSessionUser } = await import("../../lib/auth/session");
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { createNativeSession } = await import("../../lib/auth/native-session");
  const phone = await createNativeSession(user.id, { id: randomUUID(), name: "test", appVersion: "1", platformVersion: "17" });
  const browsers = await prisma.session.findMany({ where: { userId: user.id, clientKind: "WEB" } });
  const browserAccess = async (current: boolean) => (await signAccessToken(user.id, {
    kind: "WEB", sessionId: browsers.find(browser => (browser.tokenHash === tokenHash) === current)!.id,
  })).token;
  const retained = await browserAccess(true);
  const removed = [await browserAccess(false), (await signAccessToken(user.id, { kind: "IOS", familyId: phone.familyId })).token];
  for (const access of [retained, ...removed]) {
    headers.set("authorization", "Bearer " + access);
    assert.equal((await getSessionUser())?.id, user.id);
  }
  headers.delete("authorization");
  const response = await PATCH(new Request("http://localhost/api/profile/password", {
    method: "PATCH", body: JSON.stringify({ currentPassword, password, confirmPassword: password }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await prisma.session.findMany({ where, select: { tokenHash: true } }), [{ tokenHash }]);
  for (const access of removed) {
    headers.set("authorization", "Bearer " + access);
    assert.equal(await getSessionUser(), null, "an invalid bearer must not fall through to the current cookie");
  }
  headers.set("authorization", "Bearer " + retained);
  assert.equal((await getSessionUser())?.id, user.id);
  headers.delete("authorization");
  assert.equal((await getSessionUser())?.id, user.id);
  assert.equal(await prisma.nativePushDevice.count({ where }), 0);
  assert.equal(await prisma.pushSubscription.count({ where }), 0);
  // A stale request must not overwrite the new password or delete a subsequent login.
  await prisma.session.create({ data: { ...where, tokenHash: randomUUID(), clientKind: "IOS", expiresAt } });
  await prisma.nativePushDevice.create({ data: { ...where, token: randomUUID(), platform: "ios" } });
  await prisma.pushSubscription.create({ data: webPushRow(user.id) });
  await assert.rejects(changePasswordAndRevokeOtherSessions(user.id, user.hashedPassword, "stale"), { code: "P2025" });
  assert.equal(await prisma.session.count({ where }), 2);
  assert.equal(await prisma.nativePushDevice.count({ where }), 1);
  assert.equal(await prisma.pushSubscription.count({ where }), 1);
  const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(await verifyPassword(password, updated.hashedPassword), true);
});
