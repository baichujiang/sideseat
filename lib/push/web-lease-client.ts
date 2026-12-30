"use client";

import { urlBase64ToUint8Array } from "./url-base64";

type BrowserSession = { id: string; webSessionId: string };

export class WebPushSessionChanged extends Error {}

export function supportsWebPush() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

// Requests belong to the account that rendered this tab. Never refresh or retry
// the request under a different account if the shared cookie changes.
async function updateBinding(
  method: "POST" | "PATCH" | "DELETE",
  sub: PushSubscription,
  account?: BrowserSession,
  signal?: AbortSignal,
) {
  if (account && !account.webSessionId) throw new WebPushSessionChanged();
  const response = await fetch("/api/push/subscribe", {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(account && { "X-SideSeat-Web-Session": account.webSessionId }) },
    body: JSON.stringify({ ...(method === "DELETE" ? { endpoint: sub.endpoint } : sub.toJSON()), userId: account?.id }),
    keepalive: method === "DELETE",
    signal: signal ?? AbortSignal.timeout(10000),
  });
  if (response.status === 401 || response.status === 409) throw new WebPushSessionChanged();
  if (!response.ok) throw new Error("Push update not confirmed");
  const { data } = await response.json();
  if (method === "DELETE" ? data?.removed !== true : typeof data?.saved !== "boolean") {
    throw new Error("Push response not recognized");
  }
  return method === "DELETE" || data.saved;
}

// Foreground renewal never prompts, creates a new subscription or transfers
// consent. Server session, account and both current browser keys must match.
export async function renewWebPush(registration: ServiceWorkerRegistration, account?: BrowserSession) {
  const sub = await registration.pushManager?.getSubscription();
  if (!sub || Notification.permission !== "granted") return false;
  return updateBinding("PATCH", sub, account);
}

function permissionProblem() {
  const permission = Notification.permission;
  return permission === "granted" ? null : permission === "denied" ? "blocked" as const : "dismissed" as const;
}

async function currentSubscription() {
  const registration = await navigator.serviceWorker.getRegistration();
  return registration?.pushManager?.getSubscription();
}

export async function checkWebPush(account: BrowserSession) {
  if (!supportsWebPush()) return "unsupported";
  if (permissionProblem() === "blocked") return "blocked";
  const sub = await currentSubscription();
  if (permissionProblem() === "blocked") return "blocked";
  if (!sub) return "off";
  if (permissionProblem()) return "paused";
  const saved = await updateBinding("PATCH", sub, account);
  // A response only confirms the endpoint and keys that started this check.
  // The browser may have revoked permission or replaced the subscription.
  if (permissionProblem() === "blocked") return "blocked";
  const current = await currentSubscription();
  if (permissionProblem() === "blocked") return "blocked";
  if (!current) return "off";
  if (!saved || permissionProblem() || current.endpoint !== sub.endpoint) return "paused";
  const previousKeys = sub.toJSON().keys, keys = current.toJSON().keys;
  return keys?.auth === previousKeys?.auth && keys?.p256dh === previousKeys?.p256dh ? "on" : "paused";
}

// Serialize changes to the browser's one shared endpoint across tabs where
// Web Locks are available. The server independently checks session ownership.
function withEndpointLock<T>(task: () => Promise<T>) {
  return navigator.locks ? navigator.locks.request("sideseat-web-push", task) : task();
}

export async function enableWebPush(account: BrowserSession, publicKey: string) {
  if (!account.webSessionId) throw new WebPushSessionChanged();
  const permission = Notification.permission === "default"
    ? await Notification.requestPermission() : Notification.permission;
  if (permission !== "granted") return permission === "denied" ? "blocked" : "dismissed";
  return withEndpointLock(async () => {
    // Retain a legacy root registration with its existing endpoint. New
    // registrations only cover the workspace and have no fetch handler.
    const previous = await navigator.serviceWorker.getRegistration();
    const beforeRegistration = permissionProblem();
    if (beforeRegistration) return beforeRegistration;
    const registration = await navigator.serviceWorker.register("/sw.js", {
      scope: previous?.scope ?? (location.pathname.startsWith("/web/") ? "/web/" : "/"),
      updateViaCache: "none",
    });
    if (!registration.active) {
      // ready never rejects when worker activation fails.
      const timeout = AbortSignal.timeout(10000);
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) => timeout.addEventListener("abort", () => reject(timeout.reason), { once: true })),
      ]);
    }
    const existing = await registration.pushManager.getSubscription();
    const beforeSubscribe = permissionProblem();
    if (beforeSubscribe) return beforeSubscribe;
    const sub = existing ?? await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: new Uint8Array(urlBase64ToUint8Array(publicKey)),
    });
    const beforeSave = permissionProblem();
    if (beforeSave) return beforeSave;
    if (!await updateBinding("POST", sub, account)) throw new Error("Push subscription not saved");
    return permissionProblem() ?? "on" as const;
  });
}

// Never unsubscribe a shared browser until DELETE has verified this tab's
// account. A network failure might conceal a switch to another account. The
// logout transaction independently revokes the departing session's binding.
export function disableWebPush(account?: BrowserSession, logoutSignal?: AbortSignal) {
  return withEndpointLock(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const sub = await registration?.pushManager?.getSubscription();
    if (!sub || logoutSignal?.aborted) return;
    await updateBinding("DELETE", sub, account, logoutSignal);
    if (!logoutSignal?.aborted) await sub.unsubscribe().catch(() => false);
  });
}

export async function releaseWebPush(account?: BrowserSession) {
  if (!account?.webSessionId || !("serviceWorker" in navigator)) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1200);
  try {
    await Promise.race([
      disableWebPush(account, controller.signal).catch(() => {}),
      new Promise(resolve => controller.signal.addEventListener("abort", resolve, { once: true })),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
