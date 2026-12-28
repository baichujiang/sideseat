"use client";

// Foreground renewal never prompts, creates a new subscription or transfers
// consent. Server ownership and both current browser keys must still match.
export async function renewWebPush(registration: ServiceWorkerRegistration) {
  const sub = await registration.pushManager?.getSubscription();
  if (!sub) return false;
  const response = await fetch("/api/push/subscribe", {
    method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sub.toJSON()),
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result?.data?.saved === true;
}

// Disable the browser endpoint itself even if the server is unreachable.
// Never block local sign-out on a delayed notification provider.
export async function releaseWebPush() {
  if (!("serviceWorker" in navigator)) return;
  const release = async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const sub = await registration?.pushManager?.getSubscription();
    if (!sub) return;
    await Promise.allSettled([
      sub.unsubscribe(),
      fetch("/api/push/subscribe", {
        method: "DELETE", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }), keepalive: true,
      }),
    ]);
  };
  await Promise.race([release().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1200))]);
}
