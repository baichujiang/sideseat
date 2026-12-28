"use client";
import Link from "next/link";
import type { Route } from "next";
import { announceWorkspaceChange } from "@/lib/auth/workspace-change";
import { useState, type FormEvent } from "react";
import { ArrowRight, BookOpen, Coffee, ShieldCheck, Sparkles, UsersRound } from "lucide-react";
import type { Language } from "@/app/support/public-page";
import { setAccessToken } from "@/lib/auth/client-access-token";
import { webRequest, WebApiError } from "@/lib/web/client";
import { ErrorNotice, Field } from "./ui";
import { WebBrand } from "./web-brand";
import { PasswordField } from "./password-field";
import { useAuthLanguage } from "./auth-language";

export function WebLogin({ returnTo, language, localPreview = false }: {
  returnTo?: string;
  language: Language;
  localPreview?: boolean;
}) {
  const { t, lang, picker, params } = useAuthLanguage(language, returnTo);
  const [mode, setMode] = useState<"login" | "email" | "reset">("login");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<number>();
  const [requests, setRequests] = useState(0);
  const reset = mode === "reset";
  const login = mode === "login";
  const invalid = t("请检查填写内容。", "Check your details.", "Prüfe deine Eingaben.");
  const error = status === undefined ? "" : status === 401
    ? localPreview
      ? t("本地预览账号或密码不匹配。手机端账号请前往正式版登录。", "Check your local test credentials. For an iPhone account, use the live site.", "Prüfe die lokalen Testdaten. Für dein iPhone-Konto nutze die offizielle Website.")
      : t("账号或密码不匹配，请检查后重试。", "Check your username and password.", "Prüfe deinen Benutzernamen und dein Passwort.")
    : status === 422 ? invalid
    : status === 400 && reset ? t("验证码无效或已过期。", "Code invalid or expired.", "Code ungültig oder abgelaufen.")
    : status === 409 ? t("两次输入的密码不一致。", "Passwords do not match.", "Die Passwörter stimmen nicht überein.")
    : t("服务暂时不可用，请稍后重试。", "Service unavailable. Try again later.", "Dienst nicht verfügbar. Versuche es später erneut.");

  function change(next: typeof mode) {
    setStatus(undefined);
    setMode(next);
  }
  async function submit(event: FormEvent<HTMLFormElement>, resend = false) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const password = form.get("password");
    setBusy(true);
    setStatus(undefined);
    try {
      if (login) {
        await webRequest("/api/auth/login", "POST", { identifier: form.get("identifier"), password });
      } else if (!reset || resend) {
        await webRequest("/api/auth/forgot-password/send-otp", "POST", { email });
        setRequests(n => n + 1);
        setMode("reset");
        return;
      } else {
        const confirmPassword = form.get("confirmPassword");
        if (password !== confirmPassword) { setStatus(409); return; }
        await webRequest("/api/auth/forgot-password/reset", "POST", { email, code: form.get("code"), password, confirmPassword });
      }
      setAccessToken(null);
      announceWorkspaceChange();
      window.location.replace(returnTo ?? "/web/together");
    } catch (cause) {
      setStatus(cause instanceof WebApiError ? cause.status : 503);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="sw-login" lang={lang}>
      <section className="sw-login-story">
        <Link href="/web" className="sw-brand"><WebBrand /></Link>
        <div className="sw-login-copy">
          <p className="sw-eyebrow">{t("少刷一会儿，多见一面。", "LESS SCROLLING. MORE LIVING.", "WENIGER SCROLLEN. MEHR ERLEBEN.")}</p>
          <h1>{t("想做的事，", "Make plans.", "Pläne machen.")}<br />{t("找个人一起。", "Meet in person.", "Leute treffen.")}</h1>
          <p>{t("一起自习，喝杯咖啡，找个大家都有空的时间。", "Find time to study or grab a coffee together.", "Findet Zeit zum Lernen oder für einen Kaffee.")}</p>
          <div className="sw-login-illustration" aria-hidden>
            <div className="sw-coffee-circle"><Coffee size={65} strokeWidth={1.3} /></div>
            <div className="sw-story-chip chip-one"><BookOpen size={20} />{t("图书馆，一起？", "Library?", "In die Bib?")}<span>→</span></div>
            <div className="sw-story-chip chip-two"><UsersRound size={20} />{t("刚好都有空", "Both free", "Beide haben Zeit")}<span>✓</span></div>
            <Sparkles className="sw-story-star" size={45} strokeWidth={1} />
            <span className="sw-story-dot" />
          </div>
        </div>
        <span className="sw-login-footnote">{t("从共同的校园，走向真实的见面。", "Meet people on your campus.", "Lerne Leute auf deinem Campus kennen.")}</span>
      </section>
      <section className="sw-login-form">
        <div>
          {picker}
          <h2>{login ? t("欢迎回来。", "Welcome back", "Willkommen zurück") : t("重置密码", "Reset password", "Passwort zurücksetzen")}</h2>
          {localPreview && <div className="sw-login-preview" role="note">
            <strong>{t("本地界面预览", "Local preview", "Lokale Vorschau")}</strong>
            <p>{t("这里使用独立测试账号。", "Test accounts only. ", "Nur für Testkonten. ")}
              <a href={"https://www.sideseat.de/web/login?" + params} target="_blank" rel="noreferrer">
                {t("手机端账号去正式版登录 ↗", "Sign in with an iPhone account ↗", "Mit iPhone-Konto anmelden ↗")}
              </a>
            </p>
          </div>}
          {!login && <p className="sw-subtitle">{t("请输入已确认的找回邮箱。仅验证校邮不能找回密码。", "Use your verified recovery email. School verification alone is not enough.", "Gib deine bestätigte Wiederherstellungsadresse ein. Die Hochschulverifizierung allein reicht nicht aus.")}</p>}
          <form key={mode} onSubmit={event => void submit(event, (event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "resend")}>
            {login ? <>
              <Field label={t("用户名或邮箱", "Username or email", "Benutzername oder E-Mail")}>
                <input name="identifier" autoComplete="username" autoCapitalize="none" required />
              </Field>
              <PasswordField language={lang} label={t("密码", "Password", "Passwort")} name="password" autoComplete="current-password" required />
              <button type="button" className="sw-forgot" disabled={busy} onClick={() => change("email")}>
                {t("忘记密码？", "Forgot password?", "Passwort vergessen?")}
              </button>
            </> : <>
              <Field label={t("找回邮箱", "Recovery email", "Wiederherstellungsadresse")}>
                <input type="email" autoComplete="email" autoCapitalize="none" name="email" required readOnly={reset}
                  value={email} onChange={event => setEmail(event.target.value)} />
              </Field>
              {reset && <>
                <p key={requests} role="status">{t("如果该地址已绑定，请查收验证码。", "If this address is verified for recovery, check your inbox for a code.", "Wenn diese Adresse zur Wiederherstellung bestätigt ist, sieh in deinem Posteingang nach dem Code.")}</p>
                <Field label={t("六位验证码", "6-digit code", "6-stelliger Code")}>
                  <input autoComplete="one-time-code" name="code" required inputMode="numeric" pattern="[0-9]{6}" />
                </Field>
                <PasswordField language={lang} label={t("新密码（至少 8 位）", "New password (min. 8 characters)", "Neues Passwort (mind. 8 Zeichen)")} name="password" autoComplete="new-password" minLength={8} required />
                <PasswordField language={lang} label={t("确认新密码", "Confirm password", "Passwort bestätigen")} name="confirmPassword" autoComplete="new-password" required />
              </>}
            </>}
            <ErrorNotice message={error} />
            <button type="submit" className="sw-button sw-primary" disabled={busy}>
              {busy ? t("处理中…", "Please wait…", "Bitte warten…") : reset ? t("重置并登录", "Reset and sign in", "Zurücksetzen und anmelden")
                : !login ? t("发送验证码", "Request code", "Code anfordern")
                : localPreview ? t("进入预览", "Sign in to preview", "Zur Vorschau anmelden") : t("登录 SideSeat", "Sign in", "Anmelden")}
              <ArrowRight size={18} />
            </button>
            {reset && <>
              <button className="sw-forgot" type="submit" name="resend" formNoValidate disabled={busy}>{t("重新发送", "Resend code", "Code erneut anfordern")}</button>
              <button className="sw-forgot" type="button" disabled={busy} onClick={() => change("email")}>{t("更正邮箱地址", "Change email address", "E-Mail-Adresse ändern")}</button>
            </>}
          </form>
          {login ? <>
            <p className="sw-auth-switch">
              {t("第一次来？", "New here?", "Neu hier?")}
              <Link href={("/web/signup?" + params) as Route}>{localPreview ? t("创建预览账号", "Create test account", "Testkonto erstellen") : t("创建账号", "Create account", "Konto erstellen")}</Link>
            </p>
            <p className="sw-login-trust">
              <ShieldCheck size={16} />
              {localPreview ? t("这里使用演示数据，正式账号和数据不受影响。", "Your live account is separate.", "Dein echtes Konto bleibt unverändert.") : t("一个账号，手机与网页共用你的计划和日历。", "One account for your plans and calendar on iPhone and web.", "Deine Pläne und dein Kalender auf dem iPhone und im Web.")}
            </p>
          </> : <>
            <button className="sw-forgot" type="button" disabled={busy} onClick={() => change("login")}>{t("返回登录", "Back to sign in", "Zurück zur Anmeldung")}</button>
            <Link href={("/support?lang=" + lang) as Route} className="sw-forgot">
              {t("未绑定找回邮箱或无法收信？查看帮助", "No recovery email or lost access? Get help", "Keine Wiederherstellungsadresse oder kein Zugriff? Hilfe erhalten")}
            </Link>
          </>}
          <div className="sw-login-links">
            <Link href={("/privacy?lang=" + lang) as Route}>{t("隐私政策", "Privacy", "Datenschutz")}</Link>
            <Link href={("/support?lang=" + lang) as Route}>{t("帮助与支持", "Support", "Hilfe")}</Link>
            <a href="sideseat://home">{t("打开 iPhone App ↗", "Open iPhone app ↗", "iPhone-App öffnen ↗")}</a>
          </div>
        </div>
      </section>
    </main>
  );
}
