import { setAccessToken } from "./client-access-token";

// Cross-tab notices carry a random change marker, never a user or session ID.
const changeKey = "sideseat:web:login-change";
const staleEvent = "sideseat:workspace-stale";

function clearPrivateDrafts(owner?: string) {
  try {
    const prefixes = ["sideseat:web:availability:", "sideseat:web:choices:v1:"];
    for (const k of Object.keys(localStorage)) {
      const match = owner
        ? k === "sideseat:web:activity-create:v1:" + encodeURIComponent(owner) ||
          prefixes.some(prefix => k.startsWith(prefix + owner + ":"))
        : k.startsWith("sideseat:web:activity-create:v1:") || prefixes.some(prefix => k.startsWith(prefix));
      if (match) localStorage.removeItem(k);
    }
  } catch { /* Storage can be unavailable in private browsing. */ }
}

export function announceWorkspaceChange() {
  clearPrivateDrafts();
  const marker = crypto.randomUUID();
  try { localStorage.setItem(changeKey, marker); } catch { /* Broadcast still works. */ }
  try {
    const channel = new BroadcastChannel(changeKey);
    channel.postMessage(marker);
    channel.close();
  } catch { /* Storage events and the foreground check are independent. */ }
}

export function closeStaleWorkspace() {
  window.dispatchEvent(new Event(staleEvent));
}

export type WorkspaceStatus = "open" | "checking" | "retry" | "closed";
export function observeWorkspace(owner: string, session: string, show: (status: WorkspaceStatus) => void) {
  let stopped = false;
  let verifying: AbortController | undefined;
  let channel: BroadcastChannel | undefined;
  const root = document.querySelector<HTMLElement>("[data-sideseat-session]");
  const mask = () => { if (root) root.style.display = "none"; };
  const suspend = () => {
    mask();
    // A check started before pagehide cannot vouch for a restored tab.
    verifying?.abort();
    verifying = undefined;
  };
  const dispose = () => {
    stopped = true;
    verifying?.abort();
    channel?.close();
    window.removeEventListener(staleEvent, recheck);
    window.removeEventListener("storage", storage);
    window.removeEventListener("focus", verify);
    window.removeEventListener("online", verify);
    window.removeEventListener("pagehide", suspend);
    window.removeEventListener("pageshow", restored);
    document.removeEventListener("visibilitychange", visible);
  };
  const discard = () => {
    if (stopped) return;
    mask();
    dispose();
    setAccessToken(null);
    clearPrivateDrafts(owner);
    try { sessionStorage.removeItem("sideseat:recovery-reminder:" + owner); } catch { /* Optional. */ }
    show("closed");
  };
  // Check the cookie independently on return from a suspended tab, from
  // back/forward cache or when the other page cannot send a notification.
  const verify = async () => {
    if (stopped || verifying) return;
    const controller = new AbortController();
    verifying = controller;
    if (root?.style.display === "none") show("checking");
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch("/api/auth/workspace", {
        method: "HEAD", cache: "no-store", credentials: "same-origin", redirect: "error",
        headers: { "X-SideSeat-Page-Session": session }, signal: controller.signal,
      });
      if (stopped || verifying !== controller) return;
      if (response.status === 409) discard();
      else if (response.status === 204) {
        root?.style.removeProperty("display");
        show("open");
      } else {
        mask();
        show("retry");
      }
    } catch {
      if (!stopped && verifying === controller) {
        mask();
        show("retry");
      }
    } finally {
      clearTimeout(timeout);
      if (verifying === controller) verifying = undefined;
    }
  };
  // An API 401 alone may reflect an unavailable database. Hide immediately
  // but keep both the mounted editor and saved drafts until HEAD confirms.
  function recheck() {
    if (root?.style.display !== "none") suspend();
    void verify();
  }
  function visible() { if (document.visibilityState === "visible") void verify(); }
  function restored(event: PageTransitionEvent) { if (event.persisted) recheck(); }
  function storage(event: StorageEvent) { if (event.key === changeKey && event.newValue) discard(); }
  window.addEventListener(staleEvent, recheck);
  window.addEventListener("storage", storage);
  window.addEventListener("focus", verify);
  window.addEventListener("online", verify);
  window.addEventListener("pagehide", suspend);
  window.addEventListener("pageshow", restored);
  document.addEventListener("visibilitychange", visible);
  try {
    channel = new BroadcastChannel(changeKey);
    channel.onmessage = discard;
  } catch { /* Some WebViews have no BroadcastChannel. */ }
  return dispose;
}
