"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useWebResource, webRequest, WebApiError } from "@/lib/web/client";
import { ErrorNotice, Field } from "./ui";
import type { Language } from "@/app/support/public-page";
import { useAuthLanguage } from "./auth-language";
import { PasswordField } from "./password-field";
import { RecoveryReminderDates } from "./recovery-transition";

const path = "/api/profile/recovery-email";
export function RecoveryEmail({ language }: { language: Language }) {
  const { t } = useAuthLanguage(language);
  const title = t("找回邮箱", "Recovery email", "E-Mail zur Kontowiederherstellung");
  const { data, error, reload } = useWebResource<{ email: string | null; transitionEndsAt?: string }>(path, 60_000);
  useEffect(() => {
    if (window.location.hash === "#recovery-email") {
      document.getElementById("recovery-email")?.focus();
    }
  }, []);
  const [address, setAddress] = useState("");
  const [lastEmail, setLastEmail] = useState("");
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    setBusy(true);
    setIssue("");
    try {
      if (!address) {
        const email = String(form.get("email")).trim();
        await webRequest(path, "POST", { email, currentPassword: form.get("currentPassword") });
        setLastEmail(email);
        setAddress(email);
      } else {
        await webRequest(path, "PATCH", { email: address, code: form.get("code") });
        window.dispatchEvent(new Event("sideseat:recovery-linked"));
        setAddress("");
        setLastEmail("");
        reload();
      }
      element.reset();
    } catch (cause) {
      const status = cause instanceof WebApiError ? cause.status : 503;
      setIssue(status === 403 ? t("请检查当前密码。", "Check your current password.", "Prüfe dein aktuelles Passwort.") : status === 400 ? t("验证码无效或已过期，请重新获取。", "This code is invalid or expired. Request a new one.", "Dieser Code ist ungültig oder abgelaufen. Fordere einen neuen an.")
        : status === 409 ? t("此地址不可用，请换一个邮箱。", "This address is unavailable. Use another one.", "Diese Adresse ist nicht verfügbar. Verwende eine andere.") : status === 429 ? t("操作频繁，请稍后重试。", "Too many attempts. Try again later.", "Zu viele Versuche. Versuche es später erneut.")
        : status === 422 ? t("请检查填写内容。", "Check your entries.", "Prüfe deine Eingaben.") : t("暂时无法更新找回邮箱，请检查网络后重试。", "Update not confirmed. Check your connection and reload before trying again.", "Änderung nicht bestätigt. Prüfe deine Verbindung und lade die Seite vor einem neuen Versuch neu."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section lang={language} id="recovery-email" tabIndex={-1} aria-label={title}>
      <h3 className="sw-section-title">{t("找回邮箱（选填）", "Recovery email (optional)", "Konto wiederherstellen (optional)")}</h3>
      <p className="sw-muted">{t("建议使用毕业后仍能收信的邮箱。验证成功后才启用新地址，登录方式和学校认证不变。", "Use an address you can access after graduation. Only the verified address can reset your password. Sign-in and student verification stay the same.", "Nutze eine Adresse, die du nach dem Studium noch erreichst. Erst nach der Bestätigung kannst du damit dein Passwort zurücksetzen. Anmeldung und Hochschulnachweis bleiben unverändert.")}</p>
      {error ? <ErrorNotice message={t("无法读取当前找回邮箱。", "Could not load your recovery email.", "Die E-Mail-Adresse konnte nicht geladen werden.")} retry={reload} retryLabel={t("重试", "Try again", "Erneut versuchen")} /> : data && <>
        <p role="status">{data.email ? t("已确认的找回邮箱为 ", "Verified recovery email is ", "Bestätigte E-Mail zur Wiederherstellung ist ") + data.email : t("尚未绑定找回邮箱。", "No recovery email linked.", "Noch keine E-Mail zur Wiederherstellung hinterlegt.")}</p>
        {!data.email && <>
          <RecoveryReminderDates language={language} end={data.transitionEndsAt} />
          <p className="sw-muted">{t(
            "如果已经忘记密码，请保持当前登录。无法核实账号归属时，客服不能重置密码。",
            "If you forgot your password, stay signed in. Support cannot reset your password without proof of ownership.",
            "Wenn du dein Passwort vergessen hast, bleib angemeldet. Ohne Nachweis, dass das Konto dir gehört, kann der Support dein Passwort nicht zurücksetzen.",
          )} <a href={"/support?lang=" + language}>{t("获取帮助", "Get help", "Hilfe erhalten")}</a></p>
        </>}
        <form key={address ? "check" : "send"} onSubmit={submit} aria-busy={busy}>
          {address ? <>
            <Field label={t("请填写发送至 " + address + " 的六位验证码", "Enter the six-digit code sent to " + address, "Gib den sechsstelligen Code für " + address + " ein")}>
              <input name="code" disabled={busy} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required />
            </Field>
            <button type="button" className="sw-button sw-soft" disabled={busy}
              onClick={() => { setAddress(""); setIssue(""); }}>{t("更正邮箱或重新获取验证码", "Change address or request another code", "Adresse ändern oder neuen Code anfordern")}</button>
          </> : <>
            <Field label={title}><input name="email" disabled={busy} type="email" defaultValue={lastEmail} autoComplete="email" required /></Field>
            <PasswordField language={language} label={t("确认当前密码", "Confirm your current password", "Aktuelles Passwort bestätigen")} name="currentPassword" disabled={busy} autoComplete="current-password" required />
          </>}
          <ErrorNotice message={issue} />
          <button type="submit" className="sw-button sw-primary" disabled={busy}>
            {address ? t("确认找回邮箱", "Verify recovery email", "E-Mail bestätigen") : t("发送验证码", "Send code", "Code senden")}
          </button>
        </form>
      </>}
    </section>
  );
}
