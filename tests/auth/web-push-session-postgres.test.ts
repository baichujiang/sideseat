import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import webpush from "web-push";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
    : original.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const target = url && URL.canParse(url) ? new URL(url) : null;
const local = target && ["postgres:", "postgresql:"].includes(target.protocol)
  && ["localhost", "127.0.0.1"].includes(target.hostname) && target.port && /^\/sideseat_[a-z0-9_]+_test$/.test(target.pathname)
  && [...target.searchParams.keys()].every(key => key === "schema");

function browser(): webpush.PushSubscription {
  return { endpoint: "https://fcm.googleapis.com/fcm/send/qa-" + randomUUID(), keys: { auth: randomUUID(), p256dh: randomUUID() } };
}

async function setup(t: TestContext) {
  const previous = { ...process.env };
  const keys = webpush.generateVAPIDKeys();
  Object.assign(process.env, {
    ACCESS_TOKEN_SECRET: randomUUID(), VAPID_PRIVATE_KEY: keys.privateKey,
    VAPID_PUBLIC_KEY: keys.publicKey, VAPID_SUBJECT: "mailto:test@sideseat.invalid",
  });
  const cookies = new Map<string, string>();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "cookies", async () => ({
    get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
    set: (name: string, value: string) => cookies.set(name, value),
    delete: (name: string) => cookies.delete(name),
  }));
  const sent: string[] = [];
  const ttls: Array<number | undefined> = [];
  const provider: { onSend?: (endpoint: string) => Promise<void> } = {};
  t.mock.method(webpush, "sendNotification", async ({ endpoint }: webpush.PushSubscription, _body: string, options: webpush.RequestOptions) => {
    sent.push(endpoint);
    ttls.push(options.TTL);
    await provider.onSend?.(endpoint);
  });
  const { prisma: db } = await import("../../lib/db/prisma");
  const { createSession } = await import("../../lib/auth/session");
  const { verifyAccessToken } = await import("../../lib/auth/access-token");
  const route = await import("../../app/api/push/subscribe/route");
  const { POST: logout } = await import("../../app/api/auth/logout/route");
  const { notifyPendingUserPush, notifyUserWebPush } = await import("../../lib/push/notify-user");
  const ids = [randomUUID(), randomUUID()];
  t.after(async () => {
    process.env = previous;
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
    assert(ttls.every(ttl => ttl === 0));
  });
  await db.user.createMany({ data: ids.map(id => ({
    id, username: "qa_" + id.slice(0, 12), hashedPassword: "unused", onboardingComplete: true,
  })) });
  let renderedSession = "";
  const login = async (id: string) => {
    const { accessToken } = await createSession(id);
    const identity = await verifyAccessToken(accessToken);
    assert(identity?.binding.kind === "WEB");
    renderedSession = identity.binding.sessionId;
    return { token: accessToken, sessionId: identity.binding.sessionId };
  };
  const sub = browser();
  const send = (method: "POST" | "DELETE" | "PATCH", body: object, bearer?: string, expected = renderedSession) =>
    route[method](new Request("http://localhost/api/push/subscribe", {
      method, body: JSON.stringify(body), headers: {
        "Content-Type": "application/json", ...(bearer && { authorization: "Bearer " + bearer }),
        ...(expected && { "X-SideSeat-Web-Session": expected }),
      },
    }));
  const optIn = (userId: string, device = sub) => send("POST", { userId, ...device });
  const row = () => db.pushSubscription.findUniqueOrThrow({ where: { endpoint: sub.endpoint } });
  const signOut = (userId: string, expected = renderedSession) => logout(new Request("http://localhost/api/auth/logout", {
    method: "POST", headers: { accept: "application/json", "X-SideSeat-User-Id": userId,
      ...(expected && { "X-SideSeat-Web-Session": expected }) },
  }));
  const payload = { title: "Test", body: "Synthetic" };
  const ordinary = (userId: string) => notifyUserWebPush(userId, payload);
  const retry = (userId: string, ...refs: string[]) => notifyPendingUserPush(userId, payload, refs.map(id => "web:" + id));
  return { db, cookies, login, a: ids[0], b: ids[1], sub, send, optIn, row, signOut, sent, provider, ordinary, retry };
}

test("An old settings page cannot use a later browser login or clear its cookie", { skip: !local }, async t => {
  const { cookies, login, a, b } = await setup(t);
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const headers = new Headers();
  t.mock.method(next, "headers", async () => headers);
  const { getSessionUser } = await import("../../lib/auth/session");
  const first = await login(a);
  headers.set("X-SideSeat-Page-Session", first.sessionId);
  assert.equal((await getSessionUser())?.id, a);
  const nextPerson = await login(b);
  const activeCookies = new Map(cookies);
  assert.equal(await getSessionUser(), null);
  assert.deepEqual(cookies, activeCookies);
  headers.set("authorization", "Bearer " + nextPerson.token);
  assert.equal(await getSessionUser(), null);
  headers.set("X-SideSeat-Page-Session", nextPerson.sessionId);
  assert.equal((await getSessionUser())?.id, b);
  headers.delete("authorization");
  await login(b);
  assert.equal(await getSessionUser(), null, "same account still has a different login");
  headers.set("X-SideSeat-Page-Session", "");
  assert.equal(await getSessionUser(), null);
  headers.delete("X-SideSeat-Page-Session");
  assert.equal((await getSessionUser())?.id, b, "a legacy request still works");
});

test("Switching the browser login rejects old tutorial, privacy and support writes without touching the next person", { skip: !local }, async t => {
  const { db, login, a, b } = await setup(t);
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const headers = new Headers({ "content-type": "application/json" });
  t.mock.method(next, "headers", async () => headers);
  const tutorial = await import("../../app/api/v1/me/product-tutorial/dismiss/route");
  const privacy = await import("../../app/api/v1/me/profile/route");
  const feedback = await import("../../app/api/v1/feedback/route");
  // No delivery provider is used by this test, including when a developer
  // has an otherwise configured mailbox in their environment.
  delete process.env.RESEND_API_KEY;
  const previous = await login(a);
  headers.set("X-SideSeat-Page-Session", previous.sessionId);
  const current = await login(b);
  const firstB = await db.user.findUniqueOrThrow({ where: { id: b } });
  const request = (path: string, method: string, body: object, key = randomUUID()) => {
    headers.set("idempotency-key", key);
    return new Request("http://localhost/api/v1/" + path, { method, headers, body: JSON.stringify(body) });
  };
  const draft = { title: "Local test", message: "Private request " + randomUUID() };
  const key = randomUUID();
  const post = () => feedback.POST(request("feedback", "POST", draft, key));
  assert.equal((await tutorial.POST(request("me/product-tutorial/dismiss", "POST", {}))).status, 401);
  assert.equal((await privacy.PATCH(request("me/profile", "PATCH", { hideFromCourseMembers: true }))).status, 401);
  assert.equal((await post()).status, 401);
  const lastB = await db.user.findUniqueOrThrow({ where: { id: b } });
  assert.equal(lastB.productTutorialDismissedAt, firstB.productTutorialDismissedAt);
  assert.equal(lastB.hideFromCourseMembers, firstB.hideFromCourseMembers);
  assert.equal(await db.productFeedback.count({ where: { userId: b } }), 0);

  headers.set("X-SideSeat-Page-Session", current.sessionId);
  assert.equal((await tutorial.POST(request("me/product-tutorial/dismiss", "POST", {}))).status, 200);
  assert.notEqual((await db.user.findUniqueOrThrow({ where: { id: b } })).productTutorialDismissedAt, null);
  const restored = await login(a);
  headers.set("X-SideSeat-Page-Session", restored.sessionId);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: a } })).productTutorialDismissedAt, null);
  assert.equal((await post()).status, 201);
  const repeated = await post();
  assert.equal(repeated.headers.get("idempotency-replayed"), "true");
  const [saved] = await db.productFeedback.findMany({ where: { message: draft.message } });
  assert.equal(saved.userId, a);
  assert.equal(await db.productFeedback.count({ where: { message: draft.message } }), 1);
  await db.productFeedbackComment.create({ data: {
    feedbackId: saved.id, userId: b, body: "old private reply", isOfficial: false,
  } });
  const switched = await login(b);
  headers.set("X-SideSeat-Page-Session", switched.sessionId);
  const otherList = await feedback.GET(new Request("http://localhost/api/v1/feedback", { headers }));
  assert.equal(otherList.status, 200);
  assert.ok(!(await otherList.text()).includes(draft.message));
});

test("Legacy Web push stays paused until opt-in. Logout stops delivery even when both endpoint cleanups fail", { skip: !local }, async t => {
  const { db, a, sub, send, login, row, optIn, ordinary, retry, sent, signOut } = await setup(t);
  const old = await db.pushSubscription.create({ data: { userId: a, endpoint: sub.endpoint, ...sub.keys } });
  const account = await login(a);
  assert.equal((await (await send("PATCH", sub)).json()).data.saved, false);
  assert.equal((await row()).sessionId, null);
  assert.equal((await send("POST", sub)).status, 400);
  await ordinary(a);
  assert.deepEqual(await retry(a, old.id), []);
  assert.deepEqual(sent, []);

  assert.equal((await optIn(a)).status, 201);
  const active = await row();
  assert.equal(active.sessionId, account.sessionId);
  assert.notEqual(active.id, old.id);
  await ordinary(a);
  assert.deepEqual(await retry(a, old.id), []);
  assert.deepEqual(sent, [sub.endpoint]);

  // Neither DELETE nor PushSubscription.unsubscribe reached its destination.
  // The actual logout endpoint must suffice, including for a queued reminder.
  assert.equal((await signOut(a)).status, 200);
  assert.equal(await db.pushSubscription.count({ where: { userId: a } }), 0);
  assert.equal((await send("POST", { ...sub, userId: a }, account.token)).status, 401);
  await ordinary(a);
  assert.deepEqual(await retry(a, active.id), []);
  assert.deepEqual(sent, [sub.endpoint]);
});

test("A real web login followed by refresh keeps the same cookie, subscription and delivery authorization", { skip: !local }, async t => {
  const { db, cookies, a, sub, row, send, ordinary, sent } = await setup(t);
  const { POST: login } = await import("../../app/api/auth/login/route");
  const { POST: refresh } = await import("../../app/api/auth/refresh/route");
  const { getWebSessionId } = await import("../../lib/auth/session");
  const { hashPassword } = await import("../../lib/auth/password");
  const { REFRESH_COOKIE_NAME } = await import("../../lib/constants/app");
  const password = randomUUID();
  const user = await db.user.update({ where: { id: a }, data: { hashedPassword: await hashPassword(password) } });
  const initial = await login(new Request("http://localhost/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: user.username, password }),
  }));
  assert.equal(initial.status, 200);
  const cookie = cookies.get(REFRESH_COOKIE_NAME);
  assert(cookie);
  const rendered = await getWebSessionId(a);
  assert.equal((await send("POST", { ...sub, userId: a }, (await initial.json()).data.accessToken, rendered)).status, 201);
  const active = await row();
  const refreshed = await refresh();
  assert.equal(refreshed.status, 200);
  assert.equal(cookies.get(REFRESH_COOKIE_NAME), cookie);
  assert.equal(await getWebSessionId(a), rendered);
  assert.equal((await (await send("PATCH", sub, (await refreshed.json()).data.accessToken)).json()).data.saved, true);
  assert.equal((await row()).id, active.id);
  assert.equal((await row()).sessionId, active.sessionId);
  await ordinary(a);
  assert.deepEqual(sent, [sub.endpoint]);
});

test("Replacing a browser login retires only that browser and rejects stale account, cookie and logout requests", { skip: !local }, async t => {
  const { db, cookies, login, a, b, sub, send, optIn, row, signOut, sent, ordinary } = await setup(t);
  const other = browser();
  await login(a);
  assert.equal((await optIn(a, other)).status, 201);
  cookies.clear(); // separate browser
  const first = await login(a);
  assert.equal((await optIn(a)).status, 201);
  const second = await login(b); // a direct switch without first logging out
  assert.equal(await db.session.count({ where: { id: first.sessionId } }), 0);
  await ordinary(a);
  assert.deepEqual(sent, [other.endpoint]);
  assert.equal((await (await send("PATCH", sub)).json()).data.saved, false);
  assert.equal((await optIn(b)).status, 201);

  for (const action of ["POST", "PATCH", "DELETE"] as const) {
    assert.equal((await send(action, { ...sub, userId: a })).status, 409);
    assert.equal((await send(action, { ...sub, userId: b }, first.token)).status, 401);
  }
  assert.equal((await signOut(a)).status, 409);
  assert.equal((await row()).sessionId, second.sessionId);
  assert.equal((await (await send("PATCH", sub, second.token)).json()).data.saved, true);
  await ordinary(b);
  assert.deepEqual(sent, [other.endpoint, sub.endpoint]);
});

test("A stale page cannot enable, renew, remove or log out after the same account signs in again", { skip: !local }, async t => {
  const { login, a, b, sub, send, signOut, row, optIn } = await setup(t);
  const { getWebSessionId } = await import("../../lib/auth/session");
  assert.equal(await getWebSessionId(a), "");
  const old = await login(a);
  assert.equal(await getWebSessionId(a), old.sessionId);
  assert.equal(await getWebSessionId(b), "");
  const fresh = await login(a);
  assert.notEqual(fresh.sessionId, old.sessionId);
  assert.equal((await optIn(a)).status, 201);
  const current = await row();
  for (const action of ["POST", "DELETE", "PATCH"] as const) {
    assert.equal((await send(action, { ...sub, userId: a }, undefined, old.sessionId)).status, 409);
    assert.equal((await send(action, { ...sub, userId: a }, undefined, "")).status, 409);
  }
  assert.equal((await signOut(a, old.sessionId)).status, 409);
  assert.equal((await signOut(a, "")).status, 409);
  assert.equal(await getWebSessionId(a), fresh.sessionId);
  assert.deepEqual(await row(), current);
  assert.equal((await signOut(a)).status, 200);
  assert.equal(await getWebSessionId(a), "");
});

test("Same-account reactivation isolates older logins, pending reminders and delayed provider receipts", { skip: !local }, async t => {
  const { db, cookies, login, a, sub, send, optIn, row, provider, sent, ordinary, retry } = await setup(t);
  const first = await login(a);
  assert.equal((await optIn(a)).status, 201);
  const initial = await row();
  cookies.clear(); // simulate two simultaneously valid web sessions
  const second = await login(a);
  assert.equal((await (await send("PATCH", sub)).json()).data.saved, false);
  assert.equal((await send("POST", { ...sub, userId: a }, first.token)).status, 401);
  assert.equal((await optIn(a)).status, 201);
  const replacement = await row();
  assert.equal(replacement.sessionId, second.sessionId);
  assert.notEqual(initial.id, replacement.id);
  const freshCookies = new Map(cookies);
  cookies.clear();
  assert.equal((await send("DELETE", sub, first.token, first.sessionId)).status, 200);
  assert.equal((await (await send("PATCH", sub, first.token, first.sessionId)).json()).data.saved, false);
  assert.equal((await row()).id, replacement.id);
  assert.deepEqual(await retry(a, initial.id), []);
  assert.deepEqual(sent, []);

  freshCookies.forEach((value, key) => cookies.set(key, value));
  provider.onSend = async endpoint => {
    await optIn(a);
    throw new webpush.WebPushError("old binding", 410, {}, "", endpoint);
  };
  await ordinary(a);
  const renewed = await row();
  assert.notEqual(renewed.id, replacement.id);
  assert.deepEqual(await retry(a, replacement.id), []);
  assert.deepEqual(sent, [sub.endpoint]);
  provider.onSend = async endpoint => { throw new webpush.WebPushError("gone", 404, {}, "", endpoint); };
  assert.deepEqual(await retry(a, renewed.id), []);
  assert.deepEqual(sent, [sub.endpoint, sub.endpoint]);
  assert.equal(await db.pushSubscription.count({ where: { id: renewed.id } }), 0);
});

test("A still-valid prior account cannot renew or remove a new account's opt-in or deliver a delayed retry", { skip: !local }, async t => {
  const { cookies, login, a, b, sub, send, optIn, row, provider, sent, ordinary, retry } = await setup(t);
  const previous = await login(a);
  assert.equal((await optIn(a)).status, 201);
  const old = await row();
  const errors = t.mock.method(console, "error", () => {});
  provider.onSend = async () => { throw new Error("temporary delivery failure"); };
  assert.deepEqual(await retry(a, old.id), ["web:" + old.id]);
  assert.deepEqual(errors.mock.calls.map(call => call.arguments), [["Web push failed", 1]]);
  provider.onSend = undefined;

  cookies.clear();
  const next = await login(b);
  assert.equal((await (await send("PATCH", sub)).json()).data.saved, false);
  assert.equal((await optIn(b)).status, 201);
  cookies.clear();
  assert.equal((await (await send("PATCH", sub, previous.token, previous.sessionId)).json()).data.saved, false);
  assert.equal((await send("DELETE", sub, previous.token, previous.sessionId)).status, 200);
  assert.equal((await row()).sessionId, next.sessionId);
  assert.deepEqual(await retry(a, old.id), []);
  await ordinary(a);
  assert.deepEqual(sent, [sub.endpoint]);
  await ordinary(b);
  assert.deepEqual(sent, [sub.endpoint, sub.endpoint]);
});

test("Legacy cookies need a live completed account, and a rejected replacement preserves the original binding", { skip: !local }, async t => {
  const { db, cookies, login, a, b, sub, send, optIn, row, ordinary, retry, sent } = await setup(t);
  const { REFRESH_COOKIE_NAME, LEGACY_SESSION_COOKIE_NAME } = await import("../../lib/constants/app");
  const { createSession, LoginInvalidated } = await import("../../lib/auth/session");
  const owner = await login(a);
  cookies.set(LEGACY_SESSION_COOKIE_NAME, cookies.get(REFRESH_COOKIE_NAME)!);
  cookies.delete(REFRESH_COOKIE_NAME);
  assert.equal((await optIn(a)).status, 201);
  const current = await row();
  await assert.rejects(createSession(b, "incorrect hash"), LoginInvalidated);
  assert.equal((await row()).sessionId, owner.sessionId);
  for (const data of [{ isGuest: true }, { isGuest: false, onboardingComplete: false }]) {
    await db.user.update({ where: { id: a }, data });
    assert.equal((await optIn(a)).status, 401);
    assert.equal((await send("PATCH", sub)).status, 401);
    await ordinary(a);
    assert.deepEqual(await retry(a, current.id), []);
  }
  await db.user.update({ where: { id: a }, data: { onboardingComplete: true } });
  assert.equal((await (await send("PATCH", sub)).json()).data.saved, true);
  await db.session.update({ where: { id: owner.sessionId }, data: { expiresAt: new Date(0) } });
  assert.equal((await optIn(a)).status, 401);
  assert.equal((await send("PATCH", sub, owner.token)).status, 401);
  await ordinary(a);
  assert.deepEqual(await retry(a, current.id), []);
  assert.deepEqual(sent, []);
});

test("Web delivery and retry require a current WEB session owned by the recipient", { skip: !local }, async t => {
  const { db, login, a, b, sub, optIn, row, send, ordinary, retry, sent } = await setup(t);
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const owner = await login(a);
  const familyId = randomUUID();
  const native = await signAccessToken(a, { kind: "IOS", familyId });
  assert.equal((await send("POST", { ...sub, userId: a }, native.token)).status, 401);
  assert.equal((await send("POST", { ...sub, userId: a }, "invalid")).status, 401);
  assert.equal((await optIn(a)).status, 201);
  const current = await row();
  const valid = { userId: a, expiresAt: new Date(Date.now() + 300_000) };
  const invalid = await Promise.all([
    { ...valid, userId: b }, { ...valid, expiresAt: new Date(0) }, { ...valid, revokedAt: new Date() },
    { ...valid, clientKind: "IOS" as const, familyId, familyExpiresAt: valid.expiresAt },
  ].map(async data => {
    const session = await db.session.create({ data: { ...data, tokenHash: randomUUID() } });
    const other = browser();
    return db.pushSubscription.create({ data: { userId: a, sessionId: session.id, endpoint: other.endpoint, ...other.keys } });
  }));
  await ordinary(a);
  assert.deepEqual(await retry(a, ...invalid.map(item => item.id)), []);
  assert.deepEqual(sent, [sub.endpoint]);
  await db.pushSubscription.update({ where: { id: current.id }, data: { leaseExpiresAt: new Date(0) } });
  assert.equal((await (await send("PATCH", sub)).json()).data.saved, false);
  assert.equal((await optIn(a)).status, 201);
  const next = await row();
  await db.session.update({ where: { id: owner.sessionId }, data: { revokedAt: new Date() } });
  assert.equal((await optIn(a)).status, 401);
  assert.equal((await send("PATCH", sub)).status, 401);
  await ordinary(a);
  assert.deepEqual(await retry(a, next.id), []);
  assert.deepEqual(sent, [sub.endpoint]);
});

test("A simultaneous browser logout and explicit opt-in cannot leave any active registration", { skip: !local }, async t => {
  const { db, login, a, sub, send, signOut } = await setup(t);
  for (let attempt = 0; attempt < 4; attempt++) {
    const { token } = await login(a);
    const [post, logout] = await Promise.all([
      send("POST", { ...sub, userId: a }, token), signOut(a),
    ]);
    assert([201, 401].includes(post.status));
    assert.equal(logout.status, 200);
    assert.equal(await db.pushSubscription.count({ where: { userId: a } }), 0);
  }
});

test("Only approved HTTPS push destinations can register, renew or reach the provider. Old addresses remain removable", { skip: !local }, async t => {
  const { db, login, a, sub, optIn, send, ordinary, retry, sent } = await setup(t);
  const { sessionId } = await login(a);
  const path = "/qa-" + randomUUID();
  for (const host of ["fcm.googleapis.com", "web.push.apple.com:443", "updates.push.services.mozilla.com", "wns2.notify.windows.com"]) {
    const subscription = { ...sub, endpoint: "https://" + host + path };
    assert.equal((await optIn(a, subscription)).status, 201);
    assert.equal((await (await send("PATCH", subscription)).json()).data.saved, true);
    assert.equal((await send("DELETE", { endpoint: subscription.endpoint })).status, 200);
  }
  const previous = "https://retired-provider.invalid" + path;
  const legacy = await db.pushSubscription.create({ data: {
    userId: a, sessionId, endpoint: previous, ...sub.keys,
  } });
  for (const endpoint of [
    previous, "http://fcm.googleapis.com" + path, "https://web.push.apple.com:444" + path,
    "https://example.invalid@fcm.googleapis.com" + path, "https://fcm.googleapis.com@example.invalid" + path,
    "https://fcm.googleapis.com.invalid" + path, "https://fakepush.services.mozilla.com" + path,
    "https://updates.push.services.mozilla.com.invalid" + path, "https://badnotify.windows.com" + path,
    "https://web.push.apple.com" + path + "#fragment", sub.endpoint + "x".repeat(2048),
  ]) {
    const device = { ...sub, endpoint };
    assert.equal((await optIn(a, device)).status, 400);
    assert.equal((await (await send("PATCH", device)).json()).data.saved, false);
  }
  for (const invalid of [{ auth: "x".repeat(1000) }, { p256dh: "x".repeat(1000) }]) {
    const device = { ...sub, keys: { ...sub.keys, ...invalid } };
    assert.equal((await optIn(a, device)).status, 400);
    assert.equal((await (await send("PATCH", device)).json()).data.saved, false);
  }
  assert.deepEqual(await db.pushSubscription.findMany({ where: { userId: a } }), [legacy]);
  await ordinary(a);
  assert.deepEqual(await retry(a, legacy.id), []);
  assert.deepEqual(sent, []);
  assert.equal((await send("DELETE", { userId: a, endpoint: previous })).status, 200);
  await db.pushSubscription.create({ data: { userId: a, endpoint: previous, ...sub.keys } });
  assert.equal((await send("DELETE", { userId: a, endpoint: previous })).status, 200);
  assert.equal(await db.pushSubscription.count({ where: { userId: a } }), 0);
});

test("A partial VAPID configuration cannot advertise a usable web push key", async () => {
  const previous = { ...process.env };
  try {
    const { GET } = await import("../../app/api/push/vapid-public/route");
    Object.assign(process.env, { VAPID_SUBJECT: "mailto:test@sideseat.invalid", VAPID_PUBLIC_KEY: "test", VAPID_PRIVATE_KEY: "" });
    assert.equal((await GET().json()).data.publicKey, null);
    process.env.VAPID_PRIVATE_KEY = "test";
    assert.equal((await GET().json()).data.publicKey, "test");
  } finally {
    process.env = previous;
  }
});
