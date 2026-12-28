"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { Language } from "@/app/support/public-page";
import { useAuthLanguage } from "./auth-language";

export function RecoveryReminderDates({ language, end }: { language: Language; end?: string }) {
  const { t } = useAuthLanguage(language);
  if (!end || !(Date.parse(end) > Date.now())) return null;
  const date = new Date(end).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" });
  return <p className="sw-muted">{t(
    "学校邮箱不会自动用于找回账号。本次提醒将于 " + date + " 结束，之后仍可登录和补绑邮箱。",
    "Your school email is not automatically used for recovery. This reminder ends on " + date + ". You can still sign in and add an address afterwards.",
    "Deine Hochschuladresse dient nicht automatisch zur Wiederherstellung. Diese Erinnerung endet am " + date + ". Du kannst dich auch danach anmelden und eine Adresse hinzufügen.",
  )}</p>;
}

export function RecoveryTransitionNotice({ userId, language }: { userId: string; language: Language }) {
  const { t } = useAuthLanguage(language);
  const pathname = usePathname();
  const section = useSearchParams().get("section");
  const [end, setEnd] = useState<string>();
  const [dismissed, setDismissed] = useState(false);
  const key = "sideseat:recovery-reminder:" + userId;
  const target = pathname === "/web/me" && section === "recovery";
  useEffect(() => {
    const linked = () => setDismissed(true);
    window.addEventListener("sideseat:recovery-linked", linked);
    return () => window.removeEventListener("sideseat:recovery-linked", linked);
  }, []);
  useEffect(() => {
    if (dismissed || target) return;
    try { if (sessionStorage.getItem(key)) return; } catch { /* Storage is optional. */ }
    const controller = new AbortController();
    fetch("/api/profile/recovery-transition", {
      cache: "no-store", credentials: "same-origin", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) return;
      const { data } = await response.json();
      if (!controller.signal.aborted) setEnd(data?.transitionEndsAt);
    }).catch(() => { /* An offline reminder must never interrupt the workspace. */ });
    return () => controller.abort();
  }, [key, dismissed, target]);

  if (dismissed || target || !end || !(Date.parse(end) > Date.now())) return null;
  return <aside lang={language} className="sw-panel" data-testid="recovery-reminder"
    style={{ marginBottom: 20, overflowWrap: "anywhere" }}>
    <h2 className="sw-section-title">{t("保留账号找回方式", "Keep access to your account", "Zugriff auf dein Konto behalten")}</h2>
    <RecoveryReminderDates language={language} end={end} />
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <Link href={{ pathname: "/web/me", query: { section: "recovery", lang: language }, hash: "recovery-email" }}
        className="sw-button sw-primary" style={{ whiteSpace: "normal", minHeight: 44 }}>
        {t("绑定找回邮箱", "Add recovery email", "E-Mail zur Wiederherstellung hinzufügen")}
      </Link>
      <button type="button" className="sw-button sw-soft" style={{ whiteSpace: "normal", minHeight: 44 }}
        onClick={() => {
          setDismissed(true);
          try { sessionStorage.setItem(key, "later"); } catch { /* Hidden until next load. */ }
        }}>
        {t("稍后提醒", "Remind me later", "Später erinnern")}
      </button>
    </div>
  </aside>;
}
