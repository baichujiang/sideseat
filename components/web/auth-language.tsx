"use client";
import { useState } from "react";
import type { Language } from "@/app/support/public-page";

export function useAuthLanguage(language: Language, returnTo?: string) {
  const [lang, setLang] = useState(language);
  function t(zh: string, en: string, de: string) {
    return lang === "de" ? de : lang === "en" ? en : zh;
  }
  function change(locale: Language) {
    setLang(locale);
    document.cookie = "sideseat-web-auth-lang=" + locale + "; Path=/web; Max-Age=31536000; SameSite=Lax";
    const url = new URL(window.location.href);
    url.searchParams.set("lang", locale);
    window.history.replaceState(null, "", url);
  }
  const params = new URLSearchParams({ lang });
  if (returnTo) params.set("returnTo", returnTo);
  const picker = (
    <div className="sw-language" role="group" aria-label={t("选择语言", "Language", "Sprache")}>
      {(["de", "en", "zh-CN"] as const).map(locale => (
        <button type="button" lang={locale} aria-pressed={lang === locale}
          key={locale} onClick={() => change(locale)}>
          {locale === "de" ? "Deutsch" : locale === "en" ? "English" : "中文"}
        </button>
      ))}
    </div>
  );
  return { t, lang, picker, params };
}
