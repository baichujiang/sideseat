"use client";
import { pollText, pollError, pollConnectionError, type PollLanguage } from "@/lib/time-polls/poll-language";
import { LanguagePicker } from "./language-picker";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CalendarDays, Check, CheckCircle2, Circle, Clock3, Loader2, MapPin, Pencil, Users, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InvitationTimetable } from "@/components/time-polls/invitation-timetable";
import { AvailabilityEditor } from "@/components/time-polls/availability-editor";
import { ActivityIdeas } from "@/components/time-polls/activity-ideas";
import { useSharedTimePoll } from "@/components/time-polls/use-shared-time-poll";
import { CollaborativeSharedPlan } from "@/components/time-polls/collaborative-shared-plan";
import { PlanSafety, useHiddenPlan } from "./plan-safety";
import styles from "./shared-time-poll.module.css";
import { invitationAccess, pollClock, pollDate } from "@/lib/time-polls/browser-types";

export function SharedTimePoll({ token, language: initialLanguage, recoveryPage = false }: { token: string; language: PollLanguage; recoveryPage?: boolean }) {
  const [language, setLanguage] = useState(initialLanguage);
  const t = pollText(language);
  const zh = language === "zh-CN";
  const state = useSharedTimePoll(token);
  const { poll, error, busy, saving, saved, selected, editingName, switchingParticipant, resumed } = state;
  const [name, setName] = useState("");
  const [nameRequired, setNameRequired] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const [copiedRecoveryID, setCopiedRecoveryID] = useState<string | null>(null);
  const table = useRef<HTMLElement>(null);
  const collecting = poll?.phase === "COLLECTING";
  const fixedTime = poll?.planningMode === "FIXED" && !!poll.chosenStart && !!poll.chosenEnd;
  const choosingActivity = collecting && poll?.activitySelection?.isOpen === true;
  const closed = poll?.phase === "CANCELLED" || poll?.phase === "EXPIRED" || (poll?.phase === "CONFIRMED" && !!poll.chosenStart && Date.parse(poll.chosenStart) <= Date.now());
  const { mine, open, target, remaining, full: fullForViewer, included } = poll ? invitationAccess(poll, switchingParticipant)
    : { mine: undefined, open: false, target: null, remaining: null, full: false, included: false };
  const accepted = poll?.invitations.filter((person) => person.selected && person.status === "ACCEPTED").length ?? 0;
  const fullMessage = t("当前名额已满，请联系发起人。", "This plan is full. Contact the organizer.");
  const people = collecting || (poll?.phase === "EXPIRED" && !poll.chosenStart) ? poll.participants : poll?.invitations;
  const editorPoll = poll && switchingParticipant ? { ...poll, viewerId: null, mySlotIds: [], didRespond: false, participants: poll.participants.map((person) => ({ ...person, isMe: false })) } : poll;
  const disabled = busy || saving;
  const needsName = !poll?.viewerId || switchingParticipant;
  const choosingName = editingName;
  const compactEntry = false;
  const nameInput = useRef<HTMLInputElement>(null);
  const requireName = () => { if (!needsName || name.trim()) return true; setNameRequired(true); nameInput.current?.focus(); return false; };
  const viewerId = poll?.viewerId;
  const recoveryCopied = !!viewerId && copiedRecoveryID === viewerId;
  useEffect(() => {
    if ((collecting || poll?.phase === "INVITING") && viewerId && !choosingName && poll?.didRespond) table.current?.scrollIntoView({ block: "start" });
  }, [collecting, viewerId, choosingName, poll?.phase, poll?.invitationVersion, poll?.didRespond]);
  const errorText = pollError(language, error);
  const editing = collecting && !fixedTime && !closed && !choosingName;
  const replying = (poll?.phase === "INVITING" || poll?.phase === "CONFIRMED") && !closed && included && !choosingName;
  const selectedSlots = poll?.slots.filter((slot) => selected.includes(slot.id)) ?? [];
  const selectedDays = new Set(selectedSlots.map((slot) => slot.date)).size;
  const selectedHours = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(selectedSlots.reduce((sum, slot) => sum + (Date.parse(slot.end) - Date.parse(slot.start)) / 3600000, 0));
  const failed = state.submissionFailed && !saving;
  const failureHint = error === pollConnectionError
    ? t("选择仍保留，请联网后重试。", "Your choices are kept. Reconnect and try again.")
    : t("选择仍保留，请重试", "Your choices are kept. Please retry.");
  const saveTitle = saving ? t("提交中…", "Submitting…") : failed ? t("提交失败", "Couldn't submit") : poll?.didRespond && saved
    ? poll.mySlotIds.length ? t("已提交空闲", "Availability submitted") : t("这些时间都不行", "None of these times work")
    : state.restoredDraft ? t("已恢复草稿 · 未提交", "Draft restored · not submitted") : t("未提交", "Not submitted");
  const formatWindow = (start: string, end: string) => {
    const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: poll!.timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const first = formatter.format(new Date(start)), last = formatter.format(new Date(end));
    return pollDate(first, language) + " · " + pollClock(start, poll!.timeZone) + "–" + (first === last ? "" : pollDate(last, language) + " · ") + pollClock(end, poll!.timeZone);
  };

  const { hidden, setHidden } = useHiddenPlan(poll?.supportReference);
  if (hidden && poll) return <main className="mx-auto max-w-lg px-5 py-12" lang={language}>
    <LanguagePicker language={language} setLanguage={setLanguage} />
    <h1 className="text-xl font-semibold">{t("已在此浏览器隐藏此计划", "Plan hidden in this browser")}</h1>
    <button type="button" className="py-4 underline" onClick={() => setHidden(false)}>{t("重新显示计划", "Show plan again")}</button>
    <PlanSafety language={language} reference={poll.supportReference} />
  </main>;
  if (poll?.collaboration) return <CollaborativeSharedPlan token={token} state={state} language={language} setLanguage={setLanguage} recoveryPage={recoveryPage} hide={() => setHidden(true)} />;

  return <main lang={language} className={styles.page + " min-h-dvh px-4 pt-4 sm:px-6 " + (editing || replying ? "pb-60" : "pb-12")}>
    <div className={"mx-auto " + (compactEntry ? "max-w-[720px]" : "max-w-4xl lg:max-w-[1440px]")}>
      <header className={styles.header + " mb-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"}>
        <Link href="/ios" className="flex items-center gap-2 font-semibold"><Image src="/icons/app-icon.png" width={30} height={30} alt="" className="rounded-lg" />SideSeat</Link>
        <div className={styles.headerActions + " flex flex-wrap items-center justify-end gap-1.5"}>
          <LanguagePicker language={language} setLanguage={setLanguage} />
          {!recoveryPage ? <a href={"sideseat://time-polls/" + encodeURIComponent(token)} aria-label={t("打开 App", "Open app")} className={styles.actionLink + " inline-flex min-h-11 items-center gap-1 text-sm"}><span>{language === "de" ? <>App<span className={styles.openVerb}> öffnen</span></> : <><span className={styles.openVerb}>{zh ? "打开 " : "Open "}</span>App</>}</span><ArrowUpRight className="h-3.5 w-3.5" aria-hidden /></a> : null}
          {!recoveryPage ? <Link href={`/web/plans/${encodeURIComponent(token)}`} aria-label={t("用账号参与", "Sign in to participate")} className={styles.actionLink + " inline-flex min-h-11 items-center gap-1 text-sm"}>{t("用账号参与", "Sign in")}<ArrowUpRight className="h-3.5 w-3.5" aria-hidden /></Link> : null}
        </div>
      </header>
      {!poll ? <section className="rounded-2xl border bg-background p-6" aria-live="polite">
        <h1 className="text-2xl font-semibold">{error ? t("暂时无法打开计划", "Plan unavailable") : t("正在打开计划…", "Opening your plan…")}</h1>
        {error ? <p className="mt-3 text-sm text-muted-foreground">{errorText}</p> : null}
      </section> : <>
        <section className="mb-5 border-b pb-5" aria-label={t("计划信息", "Plan details")}>
          <h1 className="break-words text-2xl font-semibold leading-snug tracking-tight sm:text-3xl">{poll.title}</h1>
          {collecting && !fixedTime ? <>
            <div className="mt-3" data-testid="plan-collection-metadata">
              <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                <p className="flex items-start gap-2" data-testid="time-poll-date-range"><CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 break-words">{pollDate(poll.dates[0], language) + (poll.dates.length > 1 ? " – " + pollDate(poll.dates.at(-1)!, language) : "")}</span></p>
                {poll.location ? <p className="flex items-start gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 break-words">{poll.location}</span></p> : null}
              </div>
              <p className="mt-2 text-xs leading-5 text-muted-foreground" data-testid="plan-display-status"><span className={styles.eyebrow}>{choosingActivity ? t("活动待定", "Activity undecided") : t("收集空闲", "Collecting availability")}</span> · {poll.timeZone}</p>
            </div>
          </> : <>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
              <p className="flex items-start gap-2"><CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /><span>{(!collecting || fixedTime) && poll.chosenStart && poll.chosenEnd ? formatWindow(poll.chosenStart, poll.chosenEnd) : t("候选日期：", "Possible days: ") + pollDate(poll.dates[0], language) + (poll.dates.length > 1 ? " – " + pollDate(poll.dates.at(-1)!, language) : "")}</span></p>
              {poll.location ? <p className="flex items-start gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /><span className="break-words">{poll.location}</span></p> : null}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{t("时区：", "Time zone: ")}{poll.timeZone}</p>
          </>}
        </section>

        {fullForViewer && !closed ? <p className="mb-4 text-sm text-muted-foreground" role="status" data-testid="plan-invitation-full">{fullMessage}</p> : null}
        {error ? <div role="alert" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-stone-900">{errorText}{state.retryReply && replying ? <button type="button" disabled={disabled} onClick={() => { if (requireName()) void state.retryReply?.(name); }} className="ml-3 min-h-11 underline">{t("重试保存", "Retry save")}</button> : null}</div> : null}
        <div className={"grid grid-cols-1 items-start gap-5 " + (compactEntry || (collecting && fixedTime) ? "" : "md:grid-cols-[minmax(0,1fr)_minmax(240px,0.7fr)] lg:grid-cols-[minmax(0,1fr)_224px]")}>
          <div className="min-w-0 space-y-4">
            {!closed ? needsName || editingName ? <section className="border-b pb-3">
              <form onSubmit={(event) => { event.preventDefault(); if (editingName && name.trim()) void state.rename(name.trim()); }} className="space-y-2">
                <label htmlFor="poll-nickname" className="block text-sm font-medium">{t("你的名字", "Your name")}</label>
                <div className="flex flex-wrap items-center gap-2"><input ref={nameInput} id="poll-nickname" autoComplete="nickname" maxLength={60} required value={name} onChange={(event) => { setName(event.target.value); setNameRequired(false); }} aria-invalid={nameRequired} aria-describedby={nameRequired ? "poll-name-error" : undefined} placeholder={t("例如：小林", "For example: Lin")} className="min-h-12 w-full max-w-sm rounded-xl border bg-background px-3 text-base" />
                {editingName ? <Button type="submit" disabled={disabled || !name.trim()} className={"min-h-12 rounded-xl " + styles.finishButton}>{busy ? t("保存中…", "Saving…") : t("保存名字", "Save name")}</Button> : null}
                {poll.viewerId ? <Button type="button" variant="ghost" disabled={disabled} onClick={state.cancelNameEditing}>{t("取消", "Cancel")}</Button> : null}</div>
                {nameRequired ? <p id="poll-name-error" role="alert" className="text-sm text-amber-700">{t("请先填写名字。", "Please enter your name first.")}</p> : null}
                {poll.legacyGuestNeedsRecovery ? <p role="status" className="text-sm leading-6" data-testid="legacy-guest-recovery">{t("恢复旧记录，请向发起人索取个人恢复链接。", "Ask the organizer for your personal recovery link to restore your earlier response.")}</p> : null}
                {!editingName ? <details className="text-xs leading-5 text-muted-foreground"><summary className="min-h-11 cursor-pointer py-3">{t("恢复之前的填写", "Restore an earlier response")}</summary><p className="pb-1">{t("使用个人恢复链接继续填写；没有链接请联系发起人。同名不会恢复原记录。", "Use your personal recovery link, or ask the organizer for one. Entering the same name will not restore your response.")}</p></details> : null}
              </form>
            </section> : <section className="flex flex-wrap items-center justify-between gap-x-4 border-b py-2">
              <p className="break-words text-sm"><span className="text-muted-foreground">{t("填写人：", "Your name: ")}</span><strong>{poll.myDisplayName}</strong></p>
              <div className="flex gap-3"><button type="button" disabled={disabled} aria-label={t("编辑昵称", "Edit nickname")} onClick={() => { setName(poll.myDisplayName); state.setEditingName(true); }} className="inline-flex min-h-11 items-center gap-1 text-xs"><Pencil className="h-3.5 w-3.5" aria-hidden />{t("改名字", "Edit name")}</button><button type="button" disabled={disabled} className="min-h-11 text-xs text-muted-foreground underline underline-offset-4" onClick={() => { setName(""); state.startSwitchingParticipant(); setCopiedRecoveryID(null); }}>{t("其他人填写", "Create another response")}</button></div>
              {resumed ? <p className={"w-full pb-1 text-xs " + styles.savedText}>{t("已恢复填写", "Response restored")}</p> : null}
            </section> : null}

            {poll.viewerId && !needsName && !choosingName ? <details className="rounded-xl border bg-background px-4 py-2" data-testid="guest-recovery-panel">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">{t("保存恢复链接", "Save recovery link")}</summary>
              <p className="mb-3 text-xs leading-5 text-muted-foreground">{t("换设备或清除浏览器数据后，可恢复已提交的填写。此链接可修改你的记录，请勿转发。未提交草稿仅保存在当前浏览器。", "Restore submitted responses after changing devices or clearing browser data. This link allows edits, so keep it private. Unsubmitted drafts stay in this browser.")}</p>
              <Button type="button" variant="outline" disabled={disabled} data-testid="guest-recovery-copy" onClick={async () => {
                const link = await state.loadRecoveryLink();
                if (link) { try { await navigator.clipboard.writeText(link); setCopiedRecoveryID(poll.viewerId); } catch { setCopiedRecoveryID(null); } }
              }}>{recoveryCopied ? t("已复制", "Copied") : t("复制恢复链接", "Copy recovery link")}</Button>
              {state.recoveryLink && !recoveryCopied ? <div><p className="mt-3 text-xs">{t("请手动复制链接", "Copy the link manually")}</p><input className="mt-2 min-h-11 w-full rounded-lg border px-3 text-sm" readOnly aria-label={t("个人恢复链接", "Personal recovery link")} value={state.recoveryLink} onFocus={event => event.target.select()} /></div> : null}
            </details> : null}

            {collecting && poll.activitySelection && !choosingName ? <div ref={choosingActivity ? (node) => { table.current = node; } : undefined} className="scroll-mt-4">
              <ActivityIdeas key={editorPoll!.viewerId} switchingParticipant={switchingParticipant} activity={poll.activitySelection} canEdit={!disabled && choosingActivity} busy={busy} language={language} initiallyExpanded={fixedTime && choosingActivity} onSuggest={(title, location) => requireName() ? state.suggestActivity(title, location, name) : Promise.resolve(false)} onInterest={(idea, interested) => requireName() ? state.setActivityInterest(idea, interested, name) : Promise.resolve(false)} />
            </div> : null}

            {collecting && fixedTime && !choosingName && poll.chosenStart && poll.chosenEnd ? <InvitationTimetable start={poll.chosenStart} end={poll.chosenEnd} timeZone={poll.timeZone} language={language} isDraft /> : null}
            {collecting && !fixedTime && !choosingName ? <section ref={choosingActivity ? undefined : table} className="scroll-mt-4 bg-background py-3" data-testid="plan-collection-timetable">
              <div className="mb-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-xl font-semibold">{t("选择空闲时间", "Choose your free time")}</h2>
                  <p className="text-xs text-muted-foreground">{poll.summary.participantCount} {zh ? "人已提交" : language === "de" ? (poll.summary.participantCount === 1 ? "Antwort" : "Antworten") : poll.summary.participantCount === 1 ? "response submitted" : "responses submitted"}</p>
                </div>
              </div>
              {saving && needsName ? <p role="status">{t("正在创建填写记录，请稍候再修改。", "Creating your response. Wait before editing.")}</p> : null}
              <AvailabilityEditor key={editorPoll!.viewerId} poll={editorPoll!} selected={selected} onChange={state.saveSelection} onEditingChange={state.setEditingAvailability} disabled={busy || (saving && needsName) || editingName} language={language} />
            </section> : null}

            {!collecting ? <section className="space-y-4 rounded-2xl border bg-background p-5 sm:p-6" data-testid="plan-invitation">
              <h2 className="text-2xl font-semibold">{poll.phase === "CONFIRMED" ? t("计划已确定", "Plan confirmed") : poll.phase === "CANCELLED" ? t("计划已取消", "Plan cancelled") : poll.phase === "EXPIRED" ? t("计划已过期", "Plan expired") : t("拟定时间，待确认", "Proposed time · awaiting confirmation")}</h2>
              {poll.phase === "EXPIRED" ? <p role="status">{t("计划在确认前已过期，未添加到任何日历。", "This plan expired before confirmation. No calendar entries were added.")}</p> : null}
              {poll.chosenStart && poll.chosenEnd ? <section ref={table} className="scroll-mt-4">
                <InvitationTimetable start={poll.chosenStart} end={poll.chosenEnd} timeZone={poll.timeZone} language={language} />
              </section> : null}
              {["EXPIRED", "CANCELLED"].includes(poll.phase) ? null : <>
                <p className={"inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium " + styles.phase}><Users className="h-4 w-4" aria-hidden />{target === null ? accepted : `${accepted}/${target}`} {t("人确认参加", "attending")}</p>
                {open && remaining !== null && remaining > 0 ? <p className="text-sm leading-6 text-muted-foreground" data-testid="plan-invitation-remaining">{zh ? `还有 ${remaining} 个名额` : language === "de" ? (remaining === 1 ? "1 Platz frei" : `${remaining} Plätze frei`) : remaining === 1 ? "1 place available" : `${remaining} places available`}</p> : null}
                {open && mine?.status === "DECLINED" ? <p className="text-sm">{t("开始前有余位时才能重新加入。", "Rejoining depends on availability before the start.")}</p> : null}
                {!open && !included && !poll.viewerId ? <p className="text-sm">{t("仅限获邀者参加。", "Only invited people can participate.")}</p> : null}
                {!fullForViewer && poll.viewerId && !included ? <p className="text-sm leading-6 text-muted-foreground">{t("你不在本次邀请名单中，已提交的空闲仍保留。", "You are not on this invitation list. Your submitted availability is saved.")}</p> : null}
              </>}
            </section> : null}
          </div>
          {!choosingName && !(collecting && fixedTime) ? <aside className="border-t py-4 md:border-t-0 md:border-l md:pl-5">
            <h2 className="flex items-center gap-2 text-base font-semibold"><Users className="h-4 w-4" aria-hidden />{collecting ? t("参与者", "Participants") : t("邀请回复", "Invitation replies")}<span className="text-sm font-normal text-muted-foreground">{people?.length ?? 0}</span></h2>
            <ul className="mt-3 divide-y">{people?.map((person) => <li key={person.id} className="flex items-center justify-between gap-3 py-3">
              <p className="break-words text-sm font-medium">{person.displayName}{person.isMe && !switchingParticipant ? <span className="ml-2 text-xs font-normal text-muted-foreground">{t("你", "You")}</span> : null}</p>
              {"status" in person ? <span className="shrink-0 text-xs text-muted-foreground">{person.status === "ACCEPTED" ? <Check className="h-4 w-4" aria-label={t("已确认参加", "Attending")} /> : person.status === "DECLINED" ? t("已婉拒", "Declined") : person.status === "SHARED" ? t("未受邀", "Not invited") : t("待回复", "Awaiting reply")}</span> : <span className="shrink-0 text-xs text-muted-foreground">{Math.round(person.slotIds.length * 15 / 60 * 10) / 10} {t("小时", "h")}</span>}
            </li>)}</ul>
          </aside> : null}
        </div>

        {editing ? <div className={styles.saveBar + " fixed inset-x-0 bottom-0 z-40 border-t bg-background px-4 pt-3 shadow-[0_-4px_24px_rgb(0_0_0_/_0.05)] sm:px-6"}>
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              {saving ? <Loader2 className="h-5 w-5 shrink-0 motion-safe:animate-spin" aria-hidden /> : failed ? <AlertCircle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden /> : poll.didRespond && saved ? <CheckCircle2 className={"h-5 w-5 shrink-0 " + styles.savedText} aria-hidden /> : <Circle className="h-5 w-5 shrink-0" aria-hidden />}
              <div><p role="status" aria-live="polite" aria-atomic="true" className={"text-sm font-semibold " + (saved && poll.didRespond ? styles.savedText : "")}>{saveTitle}</p><p className="mt-0.5 text-xs text-muted-foreground">{failed ? failureHint : (zh ? "已选 " + selectedDays + " 天 · " + selectedHours + " 小时" : language === "de" ? `${selectedDays} ${selectedDays === 1 ? "Tag" : "Tage"} · ${selectedHours} Std. ausgewählt` : `${selectedDays} ${selectedDays === 1 ? "day" : "days"} · ${selectedHours} ${selectedHours === "1" ? "hour" : "hours"} selected`)}</p></div>
            </div>
            {!saved ? <Button data-testid="availability-submit" disabled={!state.hasChanges || saving || busy} onClick={() => { if (requireName()) void state.submit(name); }} className={"min-h-12 w-full shrink-0 rounded-xl sm:w-auto " + styles.finishButton}>{saving ? t("提交中…", "Submitting…") : poll.didRespond && !switchingParticipant ? t("保存修改", "Save changes") : t("提交我的空闲", "Submit my availability")}</Button> : null}
            <p data-testid="availability-next-step" className="w-full text-xs leading-5 text-muted-foreground">{saved && poll.didRespond ? t("收到邀请后，再确认参加。", "Confirm attendance when the invitation arrives.") : t("提交后，朋友可见。", "Submit to share your availability.")}</p>
          </div>
        </div> : null}
        {replying ? <div className={styles.saveBar + " fixed inset-x-0 bottom-0 z-40 border-t bg-background px-4 pt-3 shadow-[0_-4px_24px_rgb(0_0_0_/_0.05)] sm:px-6"}>
          <div className="mx-auto max-w-4xl">
            {deferred ? <div className="flex flex-wrap items-center justify-between gap-2"><p role="status" className="text-sm">{t("尚未回复", "Not replied yet")}</p><Button variant="ghost" onClick={() => setDeferred(false)}>{t("回复邀请", "Reply to invitation")}</Button></div> : <>
              {mine?.status === "ACCEPTED" ? <p role="status" className="mb-2 flex items-center gap-2 text-sm font-semibold">{poll.phase === "CONFIRMED" ? <CheckCircle2 className="h-5 w-5" aria-hidden /> : <Clock3 className="h-5 w-5" aria-hidden />}{poll.phase === "CONFIRMED" ? t("已确认参加", "You're attending") : t("已确认参加，待发起人发布计划", "You're attending · awaiting the organizer's final plan")}</p> : null}
              <div className={mine?.status === "ACCEPTED" ? "flex justify-end" : "grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3"}>
                <Button variant="outline" disabled={disabled || mine?.status === "DECLINED"} onClick={() => { if (requireName() && (mine?.status !== "ACCEPTED" || !open || window.confirm(t("取消参加将释放名额。开始前如有余位才能重新加入，确定取消吗？", "Cancel attendance? Your place will be released. You can only rejoin before the start if a place is available.")))) void state.reply("DECLINED", name); }} className="h-auto min-h-12 min-w-0 whitespace-normal rounded-xl px-3 py-2 leading-snug">{mine?.status === "DECLINED" ? t("已婉拒", "Declined") : mine?.status === "ACCEPTED" ? t("取消参加", "Cancel attendance") : t("不参加", "Decline")}</Button>
                {mine?.status !== "ACCEPTED" ? <Button disabled={disabled} onClick={() => { if (requireName()) void state.reply("ACCEPTED", name); }} className={"h-auto min-h-12 min-w-0 whitespace-normal rounded-xl px-3 py-2 leading-snug " + styles.finishButton}>{t("确认参加", "Confirm participation")}</Button> : null}
              </div>
              {!mine || mine.status === "INVITED" ? <Button variant="ghost" className="mt-1 min-h-11 w-full" onClick={() => setDeferred(true)}>{t("暂不回复", "Reply later")}</Button> : null}
            </>}
          </div>
        </div> : null}
      </>}
      <PlanSafety language={language} reference={poll?.supportReference} hide={() => setHidden(true)} />
    </div>
  </main>;
}
