"use client";
import { pollText, type PollLanguage } from "@/lib/time-polls/poll-language";

import { useState, useSyncExternalStore } from "react";
import { getPublicSupportEmail } from "@/lib/constants/support";

function watchHiddenPlans(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener("sideseat:hidden-plans", refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener("sideseat:hidden-plans", refresh);
  };
}

// This browser preference is deliberately independent of the private link,
// the guest credential, and attendance. It never writes to the shared plan.
export function useHiddenPlan(reference?: string) {
  const key = reference && "sideseat:hidden-plan:" + reference;
  const [override, setOverride] = useState<{ key: string; hidden: boolean } | null>(null);
  const stored = useSyncExternalStore(watchHiddenPlans, () => {
    try { return !!key && localStorage.getItem(key) === "1"; }
    catch { return false; }
  }, () => false);
  function setHidden(hidden: boolean) {
    if (!key) return;
    try {
      if (hidden) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
      setOverride(null);
      // The browser's storage event only reaches other tabs.
      window.dispatchEvent(new Event("sideseat:hidden-plans"));
    } catch { setOverride({ key, hidden }); }
  }
  return { hidden: override && override.key === key ? override.hidden : stored, setHidden };
}

export function PlanSafety({ reference, language, hide, owner = false }: {
  reference?: string; language: PollLanguage; hide?: () => void; owner?: boolean;
}) {
  const t = pollText(language);
  const email = getPublicSupportEmail();
  const subject = (owner ? t("反馈 SideSeat 计划 ", "SideSeat plan feedback ") : t("举报 SideSeat 计划 ", "Report SideSeat plan ")) + reference;
  const support = "/support?lang=" + language;
  return <footer className="mt-7 text-xs text-muted-foreground">
    <div className="flex flex-wrap gap-x-5">
      <a className="py-3" href={"/privacy?lang=" + language} rel="noreferrer" referrerPolicy="no-referrer">{t("隐私", "Privacy")}</a>
      <a className="py-3" href={support} rel="noreferrer" referrerPolicy="no-referrer">{t("帮助", "Support")}</a>
    </div>
    {reference ? <details className="max-w-lg">
      <summary className="cursor-pointer py-3 font-medium text-foreground">
        {owner ? t("反馈计划问题", "Get help with this plan") : hide ? t("举报或隐藏此计划", "Report or hide this plan") : t("举报此计划", "Report this plan")}
      </summary>
      <p className="leading-5">{t("请向客服简述问题并附上计划编号。不要发送私人链接、聊天内容或个人资料。发送邮件后，客服会看到你的邮件地址。", "Describe the issue to support and include the plan reference. Leave out private links, chats and personal details. Support will see your email address if you send an email.")}</p>
      <p className="my-2">{t("计划编号 ", "Plan reference ")}<code className="select-all break-all">{reference}</code></p>
      <a className="inline-block py-3 font-semibold underline" href={email ? "mailto:" + email + "?subject=" + encodeURIComponent(subject) : support} rel="noreferrer" referrerPolicy="no-referrer">
        {email && !owner ? t("写邮件举报", "Report by email") : t("联系支持", "Contact support")}
      </a>
      {hide ? <>
        <p className="mt-2 leading-5">{t("仅在此浏览器隐藏，不会撤回回复或取消参加。清除浏览器数据后计划会重新显示。", "Hiding only affects this browser. Your replies and attendance stay unchanged. Clearing browser data makes the plan visible again.")}</p>
        <button type="button" className="py-3 font-semibold text-foreground" onClick={hide}>{t("在此浏览器隐藏", "Hide in this browser")}</button>
      </> : null}
    </details> : null}
  </footer>;
}
