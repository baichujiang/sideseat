"use client";
import Link from "next/link";
import type { Route } from "next";
import { announceWorkspaceChange } from "@/lib/auth/workspace-change";
import { useState, type FormEvent } from "react";
import { ArrowRight } from "lucide-react";
import type { Language } from "@/app/support/public-page";
import { schoolOptions } from "@/lib/constants/schools";
import { WebApiError, webRequest } from "@/lib/web/client";
import { setAccessToken } from "@/lib/auth/client-access-token";
import { ErrorNotice, Field } from "./ui";
import { WebBrand } from "./web-brand";
import { PasswordField } from "./password-field";
import { useAuthLanguage } from "./auth-language";

export function WebSignup({ language, returnTo }: { language: Language; returnTo?: string }) {
  const { t, lang, picker, params } = useAuthLanguage(language, returnTo);
  const [studentStatus, setStudentStatus] = useState("CURRENT_STUDENT");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<number>();
  const year = new Date().getFullYear();
  const error = status === undefined ? "" : status === 409
    ? t("该用户名已被使用。", "Username already taken.", "Dieser Benutzername ist bereits vergeben.")
    : status === 422 ? t("请检查昵称、用户名和学业信息。", "Check your name, username and study details.", "Prüfe deinen Namen, Benutzernamen und deine Studienangaben.")
    : t("无法确认是否已创建账号。再次注册前请先尝试登录。", "We couldn’t confirm account creation. Try signing in before registering again.", "Die Kontoerstellung konnte nicht bestätigt werden. Versuche dich zuerst anzumelden.");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setStatus(undefined);
    const form = new FormData(event.currentTarget);
    try {
      await webRequest("/api/auth/signup", "POST", {
        displayName: form.get("displayName"),
        username: form.get("username"),
        password: form.get("password"),
        school: form.get("school"),
        studentStatus,
        degreeLevel: form.get("degreeLevel"),
        ...(studentStatus === "ALUMNI" ? { graduationYear: Number(form.get("graduationYear")) }
          : { semester: Number(form.get("semester")) }),
      });
      setAccessToken(null);
      announceWorkspaceChange();
      window.location.replace(returnTo ?? "/web/me");
    } catch (cause) {
      setStatus(cause instanceof WebApiError ? cause.status : 503);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="sw-signup" lang={lang}>
      <Link href={("/web/login?" + params) as Route} className="sw-brand"><WebBrand /></Link>
      {picker}
      <h1>{t("从这里，认识同路的人。", "Create a SideSeat account", "SideSeat-Konto erstellen")}</h1>
      <p className="sw-subtitle" style={{ marginBottom: 25 }}>
        {t("已有 iPhone 账号？直接登录，就能接着使用原来的资料。", "Already using SideSeat on iPhone? Sign in to keep your profile.", "Du nutzt SideSeat schon auf dem iPhone? Melde dich mit deinem Konto an.")}
      </p>
      <form onSubmit={event => void submit(event)}>
        <Field label={t("大家怎么称呼你？", "Display name", "Anzeigename")}>
          <input name="displayName" autoComplete="nickname" minLength={2} maxLength={32} required />
        </Field>
        <Field label={t("登录用户名", "Username", "Benutzername")} hint={t("2–32 位字母、数字、下划线或短横线。", "2–32 letters, digits, underscores or hyphens.", "2–32 Buchstaben (A–Z), Ziffern, Unterstriche oder Bindestriche.")}>
          <input name="username" autoComplete="username" autoCapitalize="none" pattern="[A-Za-z0-9_\-]{2,32}" required />
        </Field>
        <PasswordField language={lang} label={t("密码（至少 8 位）", "Password (min. 8 characters)", "Passwort (mind. 8 Zeichen)")} name="password" autoComplete="new-password" minLength={8} required />
        <div className="sw-form-row">
          <Field label={t("学校", "University", "Hochschule")}>
            <select name="school">
              {schoolOptions.map(school => <option key={school.value} value={school.value}>{school.shortLabel}</option>)}
            </select>
          </Field>
          <Field label={t("学位", "Degree", "Abschluss")}>
            <select name="degreeLevel">
              <option value="BACHELOR">{t("本科", "Bachelor", "Bachelor")}</option>
              <option value="MASTER">{t("硕士", "Master", "Master")}</option>
              <option value="OTHER">{t("其他", "Other", "Sonstiger")}</option>
            </select>
          </Field>
        </div>
        <Field label={t("学籍身份", "Student status", "Studienstatus")}>
          <select name="studentStatus" value={studentStatus} onChange={event => setStudentStatus(event.target.value)}>
            <option value="CURRENT_STUDENT">{t("在读", "Current student", "Im Studium")}</option>
            <option value="EXCHANGE_STUDENT">{t("交换生", "Exchange student", "Im Austauschstudium")}</option>
            <option value="ALUMNI">{t("校友", "Alumni", "Studium abgeschlossen")}</option>
          </select>
        </Field>
        {studentStatus === "ALUMNI" ? (
          <Field key="year" label={t("毕业年份", "Graduation year", "Abschlussjahr")}>
            <input name="graduationYear" type="number" min={year - 80} max={year + 1} required />
          </Field>
        ) : (
          <Field key="semester" label={t("当前学期", "Current semester", "Aktuelles Semester")}>
            <input name="semester" type="number" min={1} max={20} defaultValue={1} required />
          </Field>
        )}
        <ErrorNotice message={error} />
        <button className="sw-button sw-primary" style={{ width: "100%" }} disabled={busy}>
          {busy ? t("创建中…", "Creating…", "Wird erstellt…") : t("创建 SideSeat 账号", "Create account", "Konto erstellen")}
          <ArrowRight size={15} />
        </button>
      </form>
      <p>
        {t("已有账号？", "Already registered? ", "Bereits registriert? ")}
        <Link href={("/web/login?" + params) as Route}>{t("登录", "Sign in", "Anmelden")}</Link>
      </p>
      <p className="sw-muted">{t("创建账号后，可在「我 → 账号与会员」设置找回邮箱。", "After sign-up, add an optional recovery email under Me → Account.", "Nach der Anmeldung kannst du im Profil unter Konto eine Wiederherstellungsadresse hinterlegen.")}</p>
    </main>
  );
}
