import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../lib/auth/password";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

function localOrigin(baseURL?: string) {
  const url = new URL(baseURL!);
  expect(["127.0.0.1", "localhost"]).toContain(url.hostname);
  return url.origin;
}

// Chromium checks service-worker script TLS separately from ordinary page
// requests. Trust only the local test server's configured ephemeral key.
const certificate = process.env.NODE_EXTRA_CA_CERTS;
const base = process.env.PLAYWRIGHT_BASE_URL;
if (certificate && base && /^https:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(base)) {
  const local = new X509Certificate(readFileSync(certificate));
  if (local.checkIP("127.0.0.1") || local.checkHost("localhost")) {
    const key = local.publicKey.export({ type: "spki", format: "der" });
    const pin = createHash("sha256").update(key).digest("base64");
    test.use({ launchOptions: { args: ["--ignore-certificate-errors-spki-list=" + pin] } });
  }
}

test("Workspace worker serves JavaScript, leaves fetch alone and only opens local workspace destinations", async ({ baseURL, request, context, page }) => {
  const origin = localOrigin(baseURL);
  const response = await request.get("/sw.js", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/javascript/);
  const script = await readFile("public/sw.js", "utf8");
  expect(await response.text()).toBe(script);
  // Register the actual worker only in this isolated browser context. Never
  // request notification permission and never call a push provider here.
  await context.route(url => url.origin !== origin, route => route.abort());
  await page.goto("/web/login?lang=de");
  const scope = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/web/" });
    try {
      const active = await navigator.serviceWorker.ready;
      return active.scope;
    } finally {
      await registration.unregister();
    }
  });
  expect(scope).toBe(origin + "/web/");
  type Click = { notification: { close(): void; data: { url: string } }; waitUntil(action: Promise<void>): void };
  const handlers = new Map<string, (event: Click) => void>();
  const opened: string[] = [];
  const windows: { url: string; focus(): void }[] = [];
  runInNewContext(script, {
    URL,
    self: {
      location: { origin }, registration: { scope: origin + "/web/" },
      addEventListener(name: string, handler: (event: Click) => void) { handlers.set(name, handler); },
      clients: { matchAll: async () => windows, async openWindow(url: string) { opened.push(url); } },
    },
  });
  expect(handlers.has("fetch")).toBe(false);
  const destinations = new Map([
    ["/home", "calendar"], ["/web/calendar", "calendar"], ["/inbox", "messages"],
    ["https://example.invalid", "messages"], ["//example.invalid", "messages"], ["/web/plans", "plans"],
    ["/web/plans?sourceId=qa-Test_1", "plans"],
    ["/web/plans?sourceId=qa-Test_1&weekId=" + "aZ_-".repeat(8), "plans?sourceId=qa-Test_1&weekId=" + "aZ_-".repeat(8)],
    ["/web/plans?sourceId=qa-Test_1&weekId=short", "messages"],
    ["/web/plans?sourceId=" + "a".repeat(129), "messages"],
    ["/web/plans?sourceId=qa&next=example", "messages"], ["/web/plans?sourceId=%2F", "messages"],
    ["/connections/qa_1", "messages?chat=qa_1"], ["/web/messages?chat=qa_2", "messages?chat=qa_2"],
    ["/connections/../admin", "messages"], ["/web/messages?chat=qa&next=example", "messages"],
  ]);
  for (const url of destinations.keys()) {
    const done = new Promise<void>(resolve => handlers.get("notificationclick")!({
      notification: { close() {}, data: { url } }, waitUntil(task) { resolve(task); },
    }));
    await done;
  }
  expect(opened).toEqual([...destinations.values()].map(path => origin + "/web/" + path));

  // An existing Plans tab may still be showing a draft or an unsaved form.
  // A legacy tap must open the list without focusing or changing that tab.
  const list = origin + "/web/plans";
  windows.push({ url: list, focus() { throw new Error("Old draft reused"); } });
  const before = opened.length;
  await new Promise<void>(resolve => handlers.get("notificationclick")!({
    notification: { close() {}, data: { url: "/web/plans?sourceId=qa-Test_1" } },
    waitUntil(task) { resolve(task); },
  }));
  expect(opened.slice(before)).toEqual([list]);
});

// Exercise the real workspace, cookies, subscription API and PostgreSQL. Only
// browser/provider boundaries are replaced. No notification can leave localhost.
async function mockBrowser(context: BrowserContext, origin: string, endpoint: string, keys: Record<string, string>) {
  await context.route(url => url.origin !== origin, route => route.abort());
  await context.route(origin + "/api/push/vapid-public", route => route.fulfill({
    json: { success: true, data: { publicKey: "ZmFrZQ" } },
  }));
  await context.addInitScript(({ endpoint, keys }) => {
    const count = (name: string) => {
      localStorage.setItem(name, String(Number(localStorage.getItem(name)) + 1));
    };
    const sub = {
      endpoint, toJSON: () => ({ endpoint, keys }),
      async unsubscribe() {
        count("unsubscribe");
        if (!localStorage.getItem("can-remove")) throw new Error("Offline");
        localStorage.setItem("no-sub", "1");
        return true;
      },
    };
    const registration = {
      get scope() { return location.origin + (localStorage.getItem("new-worker") ? "/web/" : "/"); },
      active: {}, pushManager: {
        async getSubscription() { return localStorage.getItem("no-sub") ? null : sub; },
        async subscribe() {
          count("subscribe");
          localStorage.removeItem("no-sub");
          return sub;
        },
      },
    };
    Object.defineProperty(window, "PushManager", { value: class {} });
    Object.defineProperty(window, "Notification", { value: {
      get permission() { return localStorage.getItem("permission") ?? "granted"; },
      async requestPermission() {
        count("prompts");
        const decision = localStorage.getItem("decision") ?? "default";
        localStorage.setItem("permission", decision);
        return decision;
      },
    } });
    Object.defineProperty(navigator, "serviceWorker", { value: {
      async getRegistration() { return localStorage.getItem("no-worker") ? undefined : registration; },
      async register(path: string, options: { scope: string }) {
        count("register");
        localStorage.setItem("path", path);
        localStorage.setItem("scope", options.scope);
        localStorage.removeItem("no-worker");
        return registration;
      },
      ready: Promise.resolve(registration),
      addEventListener() {}, removeEventListener() {},
    } });
  }, { endpoint, keys });
}

for (const browserName of ["chromium", "webkit"] as const) {
  test.describe(browserName, () => {
    test("Explicit opt-in, failed cleanup, account switch, stale tab and permission recovery", async ({ baseURL, playwright }, testInfo) => {
      test.setTimeout(150_000);
      assertLocalTestDatabase();
      const origin = localOrigin(baseURL);
      const browser = await playwright[browserName].launch();
      const context = await browser.newContext({
        baseURL, ignoreHTTPSErrors: true, locale: "de-DE",
        viewport: { width: 320, height: 780 }, serviceWorkers: "block",
      });
      const page = await context.newPage();
      expect(browser.browserType().name()).toBe(browserName);
      const endpoint = "https://fcm.googleapis.com/fcm/send/qa-" + randomUUID();
      const keys = { p256dh: randomUUID(), auth: randomUUID() };
      const db = new PrismaClient();
      const a = randomUUID(), b = randomUUID();
      const password = "local-" + randomUUID();
      const row = () => db.pushSubscription.findUnique({ where: { endpoint } });
      const login = async (id: string) => {
        const response = await page.request.post("/api/auth/login", {
          data: { identifier: id + "@example.invalid", password }, maxRedirects: 0,
        });
        expect(response.status()).toBe(200);
        expect((await response.json()).data.userId).toBe(id);
        return db.session.findFirstOrThrow({ where: { userId: id }, orderBy: { createdAt: "desc" } });
      };
      const stored = (name: string) => page.evaluate(name => localStorage.getItem(name), name);
      const panel = page.locator("#web-push");
      const unavailableOnce = () => page.route("**/api/push/vapid-public", route =>
        route.fulfill({ json: { success: true, data: { publicKey: null } } }), { times: 1 });
      const button = (name: string) => panel.getByRole("button", { name, exact: true });
      const mutations: string[] = [];
      context.on("request", r => {
        if (r.url().endsWith("/api/push/subscribe") && r.method() !== "PATCH") mutations.push(r.method());
      });
      try {
        await mockBrowser(context, origin, endpoint, keys);
        const hashedPassword = await hashPassword(password);
        await db.user.createMany({ data: [a, b].map(id => ({
          id, username: "qa_" + id.slice(0, 10), email: id + "@example.invalid",
          hashedPassword, emailVerifiedAt: new Date(), onboardingComplete: true,
        })) });
        const legacy = await db.pushSubscription.create({ data: { userId: a, endpoint, ...keys } });
        const first = await login(a);
        await unavailableOnce();
        await page.goto("/web/me?lang=de");
        await page.getByRole("button", { name: "Konto und Mitgliedschaft" }).click();
        await expect(panel).toContainText("Pausiert. Benachrichtigungen sind zurzeit nicht verfügbar.");
        await expect(button("Erneut aktivieren")).toHaveCount(0);
        await button("Erneut prüfen").click();
        await expect(button("Erneut aktivieren")).toBeVisible();
        expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await panel.screenshot({ path: testInfo.outputPath("paused-de.png"), animations: "disabled" });
        expect(await row()).toEqual(legacy);
        expect(mutations).toEqual([]);
        expect(await stored("register")).toBeNull();
        await button("Erneut aktivieren").click();
        await expect(panel).toContainText("Für diese Sitzung aktiv");
        expect(await stored("scope")).toBe(origin + "/");
        expect(await stored("prompts")).toBeNull();
        expect(await stored("subscribe")).toBeNull();
        expect(await row()).toMatchObject({ userId: a, sessionId: first.id });
        expect((await row())?.id).not.toBe(legacy.id);

        await page.route("**/api/push/subscribe", route =>
          route.request().method() === "DELETE" ? route.abort() : route.continue());
        await page.getByRole("button", { name: "Abmelden", exact: true }).click();
        await expect(page).toHaveURL(/\/web\/login/);
        // An unconfirmed DELETE might hide a switched account. Leave the local
        // subscription alone, even though its session must no longer deliver.
        expect(await stored("unsubscribe")).toBeNull();
        expect(mutations).toEqual(["POST", "DELETE"]);
        expect(await row()).toBeNull();
        expect(await db.session.count({ where: { id: first.id } })).toBe(0);
        await page.unroute("**/api/push/subscribe");

        const returned = await login(a);
        await page.goto("/web/me?section=recovery&lang=de");
        await expect(panel).toContainText("Pausiert");
        expect(await row()).toBeNull();
        await button("Erneut aktivieren").click();
        await expect(panel).toContainText("Für diese Sitzung aktiv");
        expect(await row()).toMatchObject({ userId: a, sessionId: returned.id });
        await page.route("**/api/auth/logout", route => route.abort(), { times: 1 });
        // The server can confirm removal here, but the browser refuses
        // unsubscribe. Neither a fresh session nor a different user may renew.
        await page.getByRole("button", { name: "Abmelden", exact: true }).click();
        await expect(page).toHaveURL(/\/web\/login/);
        expect(await stored("unsubscribe")).toBe("1");
        expect(await row()).toBeNull();
        expect(await db.session.count({ where: { id: returned.id } })).toBe(0);
        const second = await login(b);
        await page.goto("/web/me?section=recovery&lang=en");
        await expect(panel).toContainText("Paused.");
        expect(await row()).toBeNull();
        expect(mutations).toEqual(["POST", "DELETE", "POST", "DELETE"]);
        await button("Enable again").click();
        await expect(panel).toContainText("On for this session.");
        expect(await row()).toMatchObject({ userId: b, sessionId: second.id });
        const other = await context.newPage();
        await other.goto("/web/me?section=recovery&lang=zh-CN");
        const otherPanel = other.locator("#web-push");
        await expect(otherPanel).toContainText("已为本次登录开启");
        await other.bringToFront();
        const current = await login(a);
        expect(await db.session.count({ where: { id: second.id } })).toBe(0);
        expect(await row()).toBeNull();
        // Simulate A opting in on a separate page before the old B tab acts.
        const newConsent = await page.request.post("/api/push/subscribe", {
          data: { endpoint, keys, userId: a }, maxRedirects: 0,
          headers: { "X-SideSeat-Web-Session": current.id },
        });
        expect(newConsent.status()).toBe(201);
        const binding = await row();
        expect(binding).toMatchObject({ userId: a, sessionId: current.id });
        // No page navigation in the old tab. The cookie has changed under it.
        await otherPanel.getByRole("button", { name: "关闭通知" }).click();
        await expect(otherPanel).toContainText("登录状态已变更");
        expect(await stored("unsubscribe")).toBe("1");
        expect(await row()).toEqual(binding);
        await other.route("**/api/push/subscribe", route =>
          route.request().method() === "DELETE" ? route.abort() : route.continue());
        await other.getByRole("button", { name: "退出登录", exact: true }).click();
        await expect(other.getByTestId("workspace-closed")).toBeVisible();
        await expect(otherPanel).toHaveCount(0);
        await other.getByTestId("workspace-closed").getByRole("button").click();
        await other.goto("/web/me?section=recovery&lang=zh-CN");
        await expect(otherPanel).toContainText("已为本次登录开启");
        expect((await row())?.id).toBe(binding?.id);
        expect(await db.session.count({ where: { userId: a } })).toBe(1);
        expect(await stored("unsubscribe")).toBe("1");
        await other.close();

        await page.goto("/web/me?section=recovery&lang=en");
        await expect(panel).toContainText("On for this session.");
        expect(await row()).toMatchObject({ userId: a });
        await db.pushSubscription.update({ where: { endpoint }, data: { leaseExpiresAt: new Date(0) } });
        await page.reload();
        await expect(panel).toContainText("Paused.");
        expect((await row())?.leaseExpiresAt.getTime()).toBe(0);
        await button("Enable again").click();
        await expect(panel).toContainText("On for this session.");
        await page.evaluate(() => localStorage.setItem("can-remove", "1"));
        await page.route("**/api/push/subscribe", route => route.fulfill({ status: 503 }), { times: 1 });
        await button("Turn off").click();
        await expect(panel).toContainText("Could not confirm");
        expect(await row()).toMatchObject({ userId: a });
        await button("Check again").click();
        await button("Turn off").click();
        await expect(panel).toContainText("Off.");
        expect(await row()).toBeNull();

        await page.evaluate(() => {
          localStorage.setItem("no-worker", "1");
          localStorage.setItem("new-worker", "1");
          localStorage.setItem("permission", "default");
        });
        await unavailableOnce();
        await page.reload();
        await expect(panel).toContainText("temporarily unavailable");
        await button("Check again").click();
        expect(await stored("prompts")).toBeNull();
        await button("Enable").click();
        await expect(panel).toContainText("Permission not granted");
        expect(await stored("prompts")).toBe("1");
        await page.evaluate(() => localStorage.setItem("decision", "denied"));
        await button("Enable").click();
        await expect(panel).toContainText("Notifications are blocked");
        expect(await row()).toBeNull();
        await page.evaluate(() => localStorage.setItem("permission", "granted"));
        await button("Check again").click();
        await button("Enable").click();
        await expect(panel).toContainText("On for this session.");
        expect(await stored("scope")).toBe("/web/");
        expect(await stored("path")).toBe("/sw.js");
        expect(await stored("subscribe")).toBe("1");
        expect(await stored("prompts")).toBe("2");
        expect(await row()).toMatchObject({ userId: a });

        // A disabled provider must not look active. Existing consent can
        // still be removed without enabling the provider first.
        await unavailableOnce();
        await page.reload();
        await expect(panel).toContainText("delivery is unavailable");
        await page.route("**/api/push/vapid-public", route => route.abort("timedout"), { times: 1 });
        await page.reload();
        await expect(panel).toContainText("delivery is unavailable");
        await button("Turn off").click();
        await expect(panel).toContainText("temporarily unavailable");
        expect(await row()).toBeNull();

        await button("Check again").click();
        await expect(button("Enable")).toBeVisible();
        await login(b);
        await button("Enable").click();
        await expect(panel).toContainText("Your sign-in has changed");
        expect(await row()).toBeNull();

        await page.reload();
        await expect(button("Enable again")).toBeVisible();
        const latest = await login(b);
        await button("Enable again").click();
        await expect(panel).toContainText("Your sign-in has changed");
        expect(await row()).toBeNull();
        await page.getByRole("button", { name: "Sign out", exact: true }).click();
        await expect(page.getByTestId("workspace-closed")).toBeVisible();
        await expect(panel).toHaveCount(0);
        await page.goto("/web/me?section=recovery&lang=en");
        await expect(button("Enable again")).toBeVisible();
        expect(await db.session.count({ where: { id: latest.id } })).toBe(1);
        await button("Enable again").click();
        await expect(panel).toContainText("On for this session.");
        expect(await row()).toMatchObject({ userId: b, sessionId: latest.id });
        await button("Turn off").click();
        await expect(panel).toContainText("Off.");
        const active = await context.newPage();
        await active.goto("/web/me?section=recovery&lang=en");
        await expect(active.locator("#web-push")).toContainText("Off.");
        await active.getByRole("button", { name: "Sign out", exact: true }).click();
        await expect(active).toHaveURL(/\/web\/login/);
        await expect(page.getByTestId("workspace-closed")).toBeVisible();
        await expect(panel).toHaveCount(0);
      } finally {
        await browser.close();
        await db.user.deleteMany({ where: { id: { in: [a, b] } } });
        await db.$disconnect();
      }
    });
  });
}

const recover = test.extend<{
  engine: "chromium" | "webkit";
  push: {
    page: Page;
    card: Locator;
    action: (name: string) => Locator;
    changes: string[];
    bound: () => Promise<boolean>;
    login: () => Promise<void>;
  };
}>({
  engine: ["chromium", { option: true }],
  push: async ({ baseURL, playwright, engine }, runCase) => {
    assertLocalTestDatabase();
    const url = new URL(process.env.DATABASE_URL!);
    expect(["postgres:", "postgresql:"]).toContain(url.protocol);
    expect(url.pathname).toMatch(/_test$/);
    expect([...url.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k))).toBe(true);
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(process.env.VERCEL).toBeFalsy();
    const origin = localOrigin(baseURL);
    const browser = await playwright[engine].launch();
    const db = new PrismaClient();
    const email = randomUUID() + "@example.invalid";
    const password = "local-" + randomUUID();
    try {
      const context = await browser.newContext({
        baseURL, ignoreHTTPSErrors: true, serviceWorkers: "block", locale: "en-US",
        viewport: { width: 390, height: 844 },
      });
      const endpoint = "https://fcm.googleapis.com/fcm/send/qa-" + randomUUID();
      await mockBrowser(context, origin, endpoint, { p256dh: randomUUID(), auth: randomUUID() });
      await context.addInitScript(() => {
        const observed = new EventTarget();
        window.addEventListener("qa-notification-permission", () => observed.dispatchEvent(new Event("change")));
        Object.defineProperty(navigator, "permissions", { value: {
          async query({ name }: PermissionDescriptor) {
            if (name !== "notifications") throw new Error("Unsupported permission");
            return observed;
          },
        } });
      });
      const page = await context.newPage();
      const { id } = await db.user.create({ data: {
        username: "qa_" + randomUUID().slice(0, 10), email,
        hashedPassword: await hashPassword(password), emailVerifiedAt: new Date(), onboardingComplete: true,
      } });
      const login = async () => {
        const response = await page.request.post("/api/auth/login", {
          data: { identifier: email, password }, maxRedirects: 0,
        });
        expect(response.status()).toBe(200);
        expect((await response.json()).data.userId).toBe(id);
      };
      const card = page.locator("#web-push");
      const action = (name: string) => card.getByRole("button", { name, exact: true });
      const changes: string[] = [];
      page.on("request", r => {
        if (r.url() === origin + "/api/push/subscribe" && r.method() !== "PATCH") changes.push(r.method());
      });
      await login();
      await page.goto("/web/me?section=recovery&lang=en");
      await expect(action("Enable again")).toBeVisible();
      const bound = async () => !!await db.pushSubscription.count({ where: { userId: id, endpoint } });
      await runCase({ page, card, action, changes, bound, login });
    } finally {
      try {
        await browser.close();
        await db.user.deleteMany({ where: { email } });
      } finally { await db.$disconnect(); }
    }
  },
});

// Deliver a real local response only after the user has left the old state.
async function holdBinding(page: Page, method: "POST" | "PATCH") {
  let resume!: () => void, committed!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const ready = new Promise<void>(resolve => { committed = resolve; });
  const origin = new URL(page.url()).origin;
  await page.route(origin + "/api/push/subscribe", async route => {
    expect(route.request().method()).toBe(method);
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.ok()).toBe(true);
    committed();
    await wait;
    await route.fulfill({ response });
  }, { times: 1 });
  return { ready, resume };
}

for (const engine of ["chromium", "webkit"] as const) {
  recover.describe(engine + " UC07.8", () => {
    recover.use({ engine });

    recover("same-tab permission changes refresh on focus without prompting or opting in", async ({ push }) => {
      const { page, card, action, changes, bound } = push;
      const focus = (permission: NotificationPermission) => page.evaluate(value => {
        localStorage.setItem("permission", value);
        window.dispatchEvent(new Event("focus"));
      }, permission);
      await focus("denied");
      await expect(card).toContainText("Notifications are blocked.");
      await focus("granted");
      await expect(action("Enable again")).toBeVisible();
      // A permissions event can arrive without a page lifecycle transition.
      await page.evaluate(() => {
        localStorage.setItem("permission", "denied");
        window.dispatchEvent(new Event("qa-notification-permission"));
      });
      await expect(card).toContainText("Notifications are blocked.");
      await focus("granted");
      await expect(action("Enable again")).toBeVisible();
      // The click may beat either notification of the change.
      await page.evaluate(() => localStorage.setItem("permission", "denied"));
      await action("Enable again").click();
      await expect(card).toContainText("Notifications are blocked.");
      expect(await page.evaluate(() => localStorage.getItem("prompts"))).toBeNull();
      expect(changes).toEqual([]);
      expect(await bound()).toBe(false);
    });

    recover("permission removed during service worker registration prevents subscribing", async ({ push }) => {
      const { page, card, action, changes, bound } = push;
      await page.evaluate(() => {
        localStorage.setItem("no-sub", "1");
        const worker = navigator.serviceWorker;
        const register = worker.register.bind(worker);
        worker.register = async (...args) => {
          const result = await register(...args);
          localStorage.setItem("permission", "denied");
          return result;
        };
      });
      await action("Enable again").click();
      await expect(card).toContainText("Notifications are blocked.");
      expect(await page.evaluate(() => localStorage.getItem("subscribe"))).toBeNull();
      expect(await bound()).toBe(false);
      expect(changes).toEqual([]);
    });

    recover("an older opt-in response cannot restore On after permission was revoked", async ({ push }) => {
      const { page, card, action, changes } = push;
      const held = await holdBinding(page, "POST");
      try {
        await action("Enable again").click();
        await held.ready;
        await page.evaluate(() => {
          localStorage.setItem("permission", "denied");
          document.dispatchEvent(new Event("visibilitychange"));
        });
      } finally { held.resume(); }
      await expect(card).toHaveAttribute("aria-busy", "false");
      await expect(card).toContainText("Notifications are blocked.");
      expect(changes.filter(m => m === "POST")).toHaveLength(1);
    });

    recover("a previous login's delayed success is not consent for a fresh login", async ({ push }) => {
      const { page, card, action, changes, login, bound } = push;
      const held = await holdBinding(page, "POST");
      try {
        await action("Enable again").click();
        await held.ready;
        expect(await bound()).toBe(true);
        await login();
        expect(await bound()).toBe(false);
      } finally { held.resume(); }
      await expect(card).toContainText("Your sign-in has changed.");
      await action("Reload").click();
      await expect(action("Enable again")).toBeVisible();
      expect(changes).toEqual(["POST"]);
      expect(await bound()).toBe(false);
    });

    recover("a delayed renewal cannot report On after the browser dropped its subscription", async ({ push }) => {
      const { page, card, action, changes } = push;
      await action("Enable again").click();
      await expect(action("Turn off")).toBeVisible();
      const held = await holdBinding(page, "PATCH");
      try {
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await held.ready;
        await page.evaluate(() => localStorage.setItem("no-sub", "1"));
      } finally { held.resume(); }
      await expect(card).toContainText("Off.");
      await expect(action("Enable")).toBeVisible();
      expect(changes).toEqual(["POST"]);
      expect(await page.evaluate(() => localStorage.getItem("subscribe"))).toBeNull();
    });

    recover("a failed browser unsubscribe is paused immediately and after reload", async ({ push }) => {
      const { page, card, action, changes, bound } = push;
      await action("Enable again").click();
      await expect(action("Turn off")).toBeVisible();
      await action("Turn off").click();
      await expect(card).toContainText("Paused.");
      expect(await bound()).toBe(false);
      await page.reload();
      await expect(action("Enable again")).toBeVisible();
      expect(changes).toEqual(["POST", "DELETE"]);
      expect(await page.evaluate(() => localStorage.getItem("unsubscribe"))).toBe("1");
    });
  });
}
