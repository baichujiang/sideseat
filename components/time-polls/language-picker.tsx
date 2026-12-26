"use client";

import { POLL_LOCALE_COOKIE } from "@/lib/time-polls/browser-types";
import type { PollLanguage } from "@/lib/time-polls/poll-language";

export function LanguagePicker({ language, setLanguage }: {
  language: PollLanguage; setLanguage: (language: PollLanguage) => void;
}) {
  return <select value={language}
    className="min-h-11 max-w-[6.5rem] cursor-pointer bg-transparent text-xs"
    aria-label={language === "de" ? "Sprache" : language === "zh-CN" ? "选择语言" : "Language"}
    onChange={event => {
      const next = event.target.value as PollLanguage;
      setLanguage(next);
      // The recovery and public plan pages must remember the same preference.
      for (const path of ["/time-polls", "/time-poll-recovery"]) {
        document.cookie = POLL_LOCALE_COOKIE + "=" + next + "; Path=" + path + "; Max-Age=31536000; SameSite=Lax";
      }
    }}>
    <option value="de" lang="de">Deutsch</option>
    <option value="en" lang="en">English</option>
    <option value="zh-CN" lang="zh-CN">中文</option>
  </select>;
}
