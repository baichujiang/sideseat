/* SideSeat — PWA shell + push; updates wait for user “Update now” before skipWaiting.
 * API / navigations / RSC fetches bypass HTTP cache so old SW + disk cache don’t pin stale data. */

self.addEventListener("install", () => {
  /* Intentionally no skipWaiting — client posts SKIP_WAITING after user confirms. */
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

function shouldBypassHttpCache(request) {
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (request.method !== "GET" && request.method !== "HEAD") return true;
  if (url.pathname.startsWith("/api/")) return true;
  if (request.mode === "navigate") return true;
  if (request.headers.get("RSC") === "1") return true;
  if (request.headers.get("Next-Router-Prefetch")) return true;
  return false;
}

// A new workspace registration is push-only. Leave all its requests to the browser.
if (new URL(self.registration.scope).pathname === "/") self.addEventListener("fetch", (event) => {
  const { request } = event;
  const opts = shouldBypassHttpCache(request) ? { cache: "no-store" } : {};
  event.respondWith(fetch(request, opts));
});

self.addEventListener("push", (event) => {
  let payload = { title: "SideSeat", body: "", url: "/home" };
  try {
    const text = event.data?.text();
    if (text) {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object") {
        payload = {
          title: typeof parsed.title === "string" ? parsed.title : payload.title,
          body: typeof parsed.body === "string" ? parsed.body : "",
          url: typeof parsed.url === "string" ? parsed.url : "/home",
        };
      }
    }
  } catch {
    /* ignore malformed payload */
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body || "Open SideSeat",
      data: { url: payload.url },
      icon: "/icons/app-icon.png",
      badge: "/icons/app-icon.png",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Only forward a complete reminder pair. Source-only notifications predate
  // week matching, so they can navigate to the list but never select a draft.
  const path = event.notification?.data?.url;
  const raw = typeof path === "string" ? path : "";
  const plan = /^\/web\/plans\?sourceId=([A-Za-z0-9_-]{1,128})(?:&weekId=([A-Za-z0-9_-]{32}))?$/.exec(raw);
  const chat = /^(?:\/connections\/|\/web\/messages\?chat=)([A-Za-z0-9_-]{1,128})$/.exec(raw);
  const destination = plan ? (plan[2] ? "/web/plans?sourceId=" + plan[1] + "&weekId=" + plan[2] : "/web/plans")
    : chat ? "/web/messages?chat=" + chat[1]
    : path === "/home" || path === "/web/calendar" ? "/web/calendar"
    : path === "/web/plans" || path === "/web/together" ? path : "/web/messages";
  const target = new URL(destination, self.location.origin).href;
  // A plan window may have removed the reminder query while its previous
  // draft is still open. Focusing it would silently retain that selection.
  if (plan) {
    event.waitUntil(self.clients.openWindow(target));
    return;
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const current = windows.find(client => client.url === target);
      return current ? current.focus() : self.clients.openWindow(target);
    }),
  );
});
