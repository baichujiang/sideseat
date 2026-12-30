"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Language } from "@/app/support/public-page";
import {
  checkWebPush, disableWebPush, enableWebPush, WebPushSessionChanged,
} from "@/lib/push/web-lease-client";
import { useAuthLanguage } from "./auth-language";
import { useWebUser } from "./web-shell";

type Status = Awaited<ReturnType<typeof checkWebPush>> | "checking" | "dismissed" | "unavailable" | "pausedUnavailable" | "boundUnavailable" | "stale" | "failed";

function displayStatus(current: Status, key: string | null): Status {
  if (current === "on" || current === "paused" || current === "off") {
    if (Notification.permission === "denied") return "blocked";
    if (current === "on" && Notification.permission !== "granted") current = "paused";
    if (!key) return current === "on" ? "boundUnavailable" : current === "paused" ? "pausedUnavailable" : "unavailable";
  }
  return current;
}

function failureStatus(error: unknown): Status {
  if (error instanceof WebPushSessionChanged) return "stale";
  if (typeof Notification !== "undefined" && Notification.permission === "denied") return "blocked";
  return "failed";
}

export function WebPushSettings({ language }: { language: Language }) {
  const { t } = useAuthLanguage(language);
  const user = useWebUser();
  const [status, setStatus] = useState<Status>("checking");
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changing = useRef(false);
  const signedOut = useRef(false);
  const generation = useRef(0);
  const invalidate = useCallback(() => ++generation.current, []);
  const channel = useRef<BroadcastChannel | null>(null);
  const check = useCallback(async () => {
    if (!user.onboardingComplete || changing.current) return;
    if (signedOut.current || !user.webSessionId) return setStatus("stale");
    const run = invalidate();
    try {
      const current = await checkWebPush(user);
      if (run !== generation.current) return;
      if (current === "paused" || current === "off" || current === "on") {
        let publicKey: string | null = null;
        try {
          const response = await fetch("/api/push/vapid-public", {
            cache: "no-store", signal: AbortSignal.timeout(10000),
          });
          if (response.ok) publicKey = (await response.json()).data?.publicKey ?? null;
        } catch {
          // A configuration timeout must never hide an existing opt-out.
        }
        if (run !== generation.current) return;
        setKey(publicKey);
        setStatus(displayStatus(current, publicKey));
        return;
      }
      setStatus(current);
    } catch (error) {
      if (run === generation.current) setStatus(failureStatus(error));
    }
  }, [user, invalidate]);

  useEffect(() => {
    void check();
    const visible = () => { if (!document.hidden) void check(); };
    let stopped = false;
    let permission: PermissionStatus | undefined;
    // Site settings can change without hiding the tab. Some browsers expose
    // a permission event, others only restore focus to the existing window.
    void (async () => {
      try {
        const observed = await navigator.permissions?.query({ name: "notifications" });
        if (stopped || !observed) return;
        permission = observed;
        observed.addEventListener("change", visible);
      } catch { /* Focus and manual checks remain available. */ }
    })();
    try {
      channel.current = new BroadcastChannel("sideseat-web-push");
      channel.current.onmessage = event => {
        if (event.data === "signed-out") {
          signedOut.current = true;
          invalidate();
          setStatus("stale");
        } else void check();
      };
    } catch { /* Cross-tab broadcasts are optional in restricted browsers. */ }
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", visible);
    window.addEventListener("online", visible);
    window.addEventListener("sideseat:push-check", check);
    return () => {
      stopped = true;
      invalidate();
      permission?.removeEventListener("change", visible);
      channel.current?.close();
      channel.current = null;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
      window.removeEventListener("pageshow", visible);
      window.removeEventListener("online", visible);
      window.removeEventListener("sideseat:push-check", check);
    };
  }, [check, invalidate]);

  const canDisable = status === "on" || status === "boundUnavailable";
  async function change() {
    if (changing.current) return;
    if (status === "stale") return window.location.reload();
    if (!canDisable && !(key && ["off", "paused", "dismissed"].includes(status))) {
      setStatus("checking");
      return check();
    }
    invalidate();
    changing.current = true;
    setBusy(true);
    try {
      if (canDisable) await disableWebPush(user);
      else if (key) {
        const result = await enableWebPush(user, key);
        if (result !== "on") { setStatus(result); return; }
      }
      try { channel.current?.postMessage("changed"); } catch { /* Foreground checks remain active. */ }
      // A server-side opt-out can succeed while the browser keeps its endpoint.
      // An opt-in may belong to a login that ended while awaiting the response.
      if (!signedOut.current) setStatus(displayStatus(await checkWebPush(user), key));
    } catch (error) {
      setStatus(failureStatus(error));
    } finally {
      changing.current = false;
      if (signedOut.current) setStatus("stale");
      setBusy(false);
    }
  }

  if (!user.onboardingComplete) return null;
  const title = t("浏览器通知", "Browser notifications", "Browser-Benachrichtigungen");
  const hints: Record<Status, string> = {
    checking: t("正在检查…", "Checking…", "Wird geprüft…"),
    off: t("通知已关闭。只在私人设备上开启，退出登录后会停止发送。", "Off. Enable only on a private device. Signing out stops delivery.", "Aus. Nur auf privaten Geräten aktivieren. Beim Abmelden endet der Versand."),
    on: t("已为本次登录开启。退出登录后会停止发送。", "On for this session. Signing out stops delivery.", "Für diese Sitzung aktiv. Beim Abmelden endet der Versand."),
    paused: t("通知已暂停。要为当前账号接收通知，请在私人设备上重新开启。", "Paused. Enable again on a private device to receive notifications for this account.", "Pausiert. Aktiviere sie auf einem privaten Gerät erneut, um Nachrichten für dieses Konto zu erhalten."),
    blocked: t("浏览器已阻止通知。请在网站设置中允许后重试。", "Notifications are blocked. Allow them in site settings, then check again.", "Benachrichtigungen sind blockiert. Erlaube sie in den Website-Einstellungen und prüfe erneut."),
    dismissed: t("尚未允许通知。你可以稍后再试。", "Permission not granted. You can try again later.", "Keine Erlaubnis erteilt. Du kannst es später erneut versuchen."),
    unavailable: t("暂时无法开启通知。请稍后再试。", "Notifications are temporarily unavailable. Try again later.", "Benachrichtigungen sind zurzeit nicht verfügbar. Versuche es später erneut."),
    pausedUnavailable: t("通知已暂停。暂时无法重新开启，请稍后再试。", "Paused. Notifications are temporarily unavailable. Try again later.", "Pausiert. Benachrichtigungen sind zurzeit nicht verfügbar. Versuche es später erneut."),
    boundUnavailable: t("本次登录已登记，但暂时无法发送通知。仍可关闭通知。", "Registered for this session, but delivery is unavailable. You can still turn notifications off.", "Für diese Sitzung registriert. Der Versand ist zurzeit nicht verfügbar. Du kannst Benachrichtigungen weiterhin deaktivieren."),
    unsupported: t("此浏览器不支持通知。你仍可在消息页查看提醒。", "This browser does not support notifications. You can still check Messages.", "Dieser Browser unterstützt keine Benachrichtigungen. Sieh in deinen Nachrichten nach."),
    stale: t("登录状态已变更，请刷新页面。", "Your sign-in has changed. Reload this page.", "Deine Anmeldung hat sich geändert. Lade die Seite neu."),
    failed: t("无法确认通知状态。请检查网络后重试。", "Could not confirm notification status. Check your connection and try again.", "Status nicht bestätigt. Prüfe deine Verbindung und versuche es erneut."),
  };
  return (
    <>
      <div className="sw-line" />
      <section id="web-push" lang={language} aria-label={title} aria-busy={busy} style={{ overflowWrap: "anywhere" }}>
        <h2 className="sw-section-title">{title}</h2>
        <p role="status" style={{ fontSize: 13, lineHeight: 1.6 }}>{hints[status]}</p>
        {status !== "checking" && status !== "unsupported" && (
          <button type="button" className="sw-button sw-soft" disabled={busy} onClick={change}
            style={{ marginTop: 12, whiteSpace: "normal" }}>
            {busy ? t("正在更新…", "Updating…", "Wird aktualisiert…")
              : canDisable ? t("关闭通知", "Turn off", "Deaktivieren")
              : status === "stale" ? t("刷新页面", "Reload", "Neu laden")
              : status === "paused" ? t("重新开启", "Enable again", "Erneut aktivieren")
              : status === "off" || status === "dismissed" ? t("开启通知", "Enable", "Aktivieren")
              : t("重新检查", "Check again", "Erneut prüfen")}
          </button>
        )}
      </section>
    </>
  );
}
