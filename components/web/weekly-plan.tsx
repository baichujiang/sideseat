"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarRange, ChevronRight, Clock3, MapPin, Repeat2 } from "lucide-react";
import { minuteLabel, type WeeklyPlan, type WeeklyPlanChange, type WeeklyPlanResult } from "@/lib/time-polls/weekly-plan";
import { pollDate } from "@/lib/time-polls/browser-types";
import { pollBoundaryOptions } from "@/lib/time-polls/local-time";
import { refreshWebData, useWebResource, webRequest, WebApiError } from "@/lib/web/client";
import { ErrorNotice, Loading, Modal } from "./ui";
import styles from "./weekly-plan.module.css";

function weeklyPath(token: string) {
  return `/api/v1/time-polls/${encodeURIComponent(token)}/weekly-plan`;
}

type Reminder = { sourceId: string; weekId: string };

function reminderIssue(plan: WeeklyPlan | undefined, reminder: Reminder) {
  if (!plan || plan.sourceId !== reminder.sourceId) return "每周计划不可用，请核对登录账号或检查计划是否已停止。";
  if (plan.weekId !== reminder.weekId) return "这条提醒已过期。要查看最新一周，请从列表中选择计划。";
  if (!plan.isPlus) return "Plus 已到期，无法打开提醒中的草稿。";
  if (plan.status !== "ACTIVE" || !plan.draftReady) return "提醒中的草稿已不可用，请在列表中查看计划的当前状态。";
  return "";
}

export function WeeklyPlanList({ plans, sourceId, weekId, onManual }: {
  plans?: WeeklyPlan[];
  sourceId: string | null;
  weekId: string | null;
  onManual: () => void;
}) {
  const [selected, setSelected] = useState<{ token: string; reminder?: Reminder } | null>(null);
  const [notice, setNotice] = useState("");
  const [lookupFailed, setLookupFailed] = useState(false);
  const lookup = useRef<AbortController | null>(null);
  function clearReminder(url: URL) {
    url.searchParams.delete("sourceId");
    url.searchParams.delete("weekId");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  useEffect(() => {
    if (lookupFailed || (sourceId === null && weekId === null)) return;
    // Older reminders only identify the series. Never infer a week from it.
    const params = new URLSearchParams(window.location.search);
    const reminder = params.getAll("sourceId").length === 1 && params.getAll("weekId").length === 1 &&
      sourceId && /^[A-Za-z0-9_-]{1,128}$/.test(sourceId) && weekId && /^[A-Za-z0-9_-]{32}$/.test(weekId)
      ? { sourceId, weekId } : null;
    const controller = new AbortController();
    lookup.current = controller;
    setSelected(null);
    setNotice("");
    async function resolve() {
      // Same-page navigation can retain the previous week's list. Only use
      // a response requested for this tap, and leave the URL intact on failure.
      const fresh = reminder ? await webRequest<{ plans: WeeklyPlan[] }>(
        "/api/v1/me/weekly-plans", "GET", undefined, controller.signal,
      ) : null;
      const url = new URL(window.location.href);
      if (controller.signal.aborted || url.searchParams.get("sourceId") !== sourceId ||
          url.searchParams.get("weekId") !== weekId) return;
      const match = fresh?.plans.find(plan => plan.sourceId === sourceId);
      const issue = reminder ? reminderIssue(match, reminder) : "";
      setNotice(issue);
      setSelected(reminder && match && !issue ? { token: match.sourceToken, reminder } : null);
      clearReminder(url);
    }
    void resolve().catch(() => { if (!controller.signal.aborted) setLookupFailed(true); });
    return () => controller.abort();
  }, [lookupFailed, sourceId, weekId]);
  useEffect(() => { setLookupFailed(false); }, [sourceId, weekId]);
  return (
    <>
      {lookupFailed && <ErrorNotice message="暂时无法核对这条提醒。" retry={() => setLookupFailed(false)} />}
      {notice && <p role="status">{notice}</p>}
      {plans && plans.length > 0 && (
        <section className={styles.list} aria-label="每周计划">
          {plans.map(plan => (
            <button type="button" className={styles.row} key={plan.sourceId} onClick={() => {
              // A manual selection wins over an earlier, slower reminder.
              lookup.current?.abort();
              if (sourceId !== null || weekId !== null) clearReminder(new URL(window.location.href));
              setLookupFailed(false);
              setNotice("");
              setSelected({ token: plan.sourceToken });
            }}>
              <Repeat2 size={19} aria-hidden />
              <span className={styles.summary}>
                <strong>{plan.title}</strong>
                <span>{pollDate(plan.occurrenceDate, "zh-CN")} · {minuteLabel(plan.startMinute)}–{minuteLabel(plan.endMinute)}</span>
              </span>
              <span className={styles.state}>{plan.status === "PAUSED" ? "每周计划已暂停"
                : !plan.isPlus ? "Plus 已到期" : plan.draftReady ? "查看下周草稿" : "每周准备中"}</span>
              <ChevronRight size={17} aria-hidden />
            </button>
          ))}
        </section>
      )}
      {selected && <WeeklyDialog key={selected.token + ":" + (selected.reminder?.weekId ?? "")}
        token={selected.token} reminder={selected.reminder} onManual={onManual}
        close={reason => {
          setSelected(null);
          setNotice(reason ?? "");
          if (reason) refreshWebData();
        }} />}
    </>
  );
}

export function WeeklyPlanEntry({ token }: { token: string }) {
  const [show, setShow] = useState(false);
  return (
    <>
      <button type="button" className="sw-button sw-soft" onClick={() => setShow(true)}>
        <Repeat2 size={17} aria-hidden />下周再办
      </button>
      {show && <WeeklyDialog token={token} close={() => setShow(false)} />}
    </>
  );
}

function WeeklyDialog({ token, close, onManual, reminder }: {
  token: string; close: (reason?: string) => void; onManual?: () => void; reminder?: Reminder;
}) {
  const { data: plan, error, setData, reload } = useWebResource<WeeklyPlan>(weeklyPath(token), 0);
  // The list and the detail request can straddle a skip, rollover or entitlement
  // change. Never render a different draft while resolving a notification.
  const [acted, setActed] = useState(false);
  const stale = reminder && !acted && plan ? reminderIssue(plan, reminder) : "";
  useEffect(() => {
    if (stale) close(stale);
  }, [close, stale]);
  const [pending, setPending] = useState<WeeklyPlanChange["action"] | null>(null);
  const [confirmation, setWarning] = useState<{ action: "SKIP" | "STOP"; date: string; revision: string } | null>(null);
  const canUseDraft = plan?.isPlus && plan.status === "ACTIVE" && plan.draftReady;
  const warning = confirmation && confirmation.date === plan?.occurrenceDate && confirmation.revision === plan?.revision
    && (confirmation.action !== "SKIP" || canUseDraft) ? confirmation.action : null;
  // A membership refresh can revoke skip eligibility without changing the
  // schedule revision. Renewing later must not revive the discarded prompt.
  useEffect(() => {
    if (confirmation && !warning) setWarning(null);
  }, [confirmation, warning]);
  const [issue, setIssue] = useState("");
  const router = useRouter();

  async function act(action: WeeklyPlanChange["action"]) {
    if (!plan?.revision || pending || stale) return;
    setIssue("");
    setPending(action);
    try {
      const result = await webRequest<WeeklyPlanResult>(weeklyPath(plan.sourceToken), "POST", {
        action, occurrenceDate: plan.occurrenceDate, expectedRevision: plan.revision,
      } satisfies WeeklyPlanChange);
      setActed(true);
      setData(result.plan);
      setWarning(null);
      refreshWebData();
      if (result.createdPollToken) {
        close();
        router.push(`/web/plans/${encodeURIComponent(result.createdPollToken)}`);
      } else if (action === "STOP") close();
    } catch (cause) {
      if (cause instanceof WebApiError && [403, 404, 409].includes(cause.status)) {
        setWarning(null);
        reload();
        setIssue(cause.code === "PLUS_REQUIRED" ? "请先确认 Plus 会员状态。" : "计划有变化，请重新核对时间、地点和当前状态。");
      } else setIssue("保存失败，请重试。");
    } finally { setPending(null); }
  }

  if (stale) return null;
  const preview = plan?.status === "PREVIEW" || plan?.status === "STOPPED";
  const revision = plan?.revision;
  const paused = plan?.status === "PAUSED";
  const skipped = plan?.skippedLocalDate;
  const repeated = plan && skipped && [plan.startMinute, plan.endMinute].some(
    minute => pollBoundaryOptions(skipped, minute, plan.timeZone).length > 1,
  );
  return (
    <Modal title={plan?.draftReady ? "下周草稿" : "每周计划"} onClose={() => { if (!pending) close(); }}>
      <ErrorNotice message={issue || (error ? "暂时无法读取这份计划。" : "")} retry={error ? reload : undefined} />
      {!plan && !error && <Loading />}
      {plan && !error && (
        <div className={styles.content}>
          <div className={styles.details}>
            <strong>{plan.title}</strong>
            <p><CalendarRange size={16} aria-hidden />{plan.dates.map(date => pollDate(date, "zh-CN")).join("、")}</p>
            <p><Clock3 size={16} aria-hidden />{minuteLabel(plan.startMinute)}–{minuteLabel(plan.endMinute)} · {plan.timeZone}</p>
            {skipped && <p role="status">{skipped} 的当地钟点因夏令时切换{repeated ? "出现两次" : "不存在"}，已跳过这一周。下一期为 {plan.occurrenceDate}。<button type="button" className="underline" disabled={!!pending} onClick={() => { close(); if (onManual) onManual(); else router.push("/web/plans?create=1"); }}>改为手动发起</button></p>}
            {plan.location && <p><MapPin size={16} aria-hidden />{plan.location}</p>}
          </div>
          {!revision ? (
            <>
              <p role="status">这份每周计划暂时只能查看。重新读取后再尝试修改。</p>
              <div className={styles.actions}>
                <button className="sw-button" type="button" onClick={reload}>重新读取草稿</button>
                <button className="sw-button" type="button" onClick={() => { close(); if (onManual) onManual(); else router.push("/web/plans?create=1"); }}>免费手动发起</button>
              </div>
            </>
          ) : warning ? (
            <>
              <p>{warning === "SKIP" ? `跳过 ${plan.occurrenceDate} 的草稿？下一周会继续自动准备。` : "停止自动准备？已发出的计划会保留。此操作不会取消 Plus 订阅。"}</p>
              <div className={styles.actions}>
                <button className="sw-button" disabled={!!pending} onClick={() => setWarning(null)}>返回</button>
                <button className="sw-button sw-danger" disabled={!!pending} onClick={() => void act(warning)}>
                  {warning === "SKIP" ? "确认跳过" : "确认停止"}
                </button>
              </div>
            </>
          ) : (
            <>
              <p role="status">{preview
                ? "Plus 每周帮你准备一份私密草稿，只提醒你。确认创建后，再由你决定何时分享。"
                : paused ? "每周计划已暂停。恢复后可以继续准备下一场。"
                : !plan.isPlus ? "Plus 已到期，已停止自动准备。已有活动保持不变。"
                : plan.draftReady ? "草稿仅你可见。创建后生成新链接，原名单和回复不会带入。"
                : "本期已处理，新草稿会在活动前一周准备好。"}</p>
              {!plan.isPlus && <p>可在 iPhone 上查看 Plus，或继续免费手动发起。</p>}
              <div className={styles.actions}>
                {plan.isPlus && preview && <button className="sw-button sw-primary" disabled={!!pending} onClick={() => void act("ENABLE")}>开启每周草稿</button>}
                {canUseDraft && <button className="sw-button sw-primary" disabled={!!pending} onClick={() => void act("CONFIRM")}>确认创建新计划</button>}
                {canUseDraft && <button className="sw-button" disabled={!!pending} onClick={() => setWarning({ action: "SKIP", date: plan.occurrenceDate, revision })}>跳过本期</button>}
                {paused && plan.isPlus && <button className="sw-button sw-primary" disabled={!!pending} onClick={() => void act("RESUME")}>恢复每周草稿</button>}
                {!preview && !paused && <button className="sw-button" disabled={!!pending} onClick={() => void act("PAUSE")}>暂停</button>}
                {!preview && <button className="sw-button sw-danger" disabled={!!pending} onClick={() => setWarning({ action: "STOP", date: plan.occurrenceDate, revision })}>停止</button>}
                {(preview || !plan.isPlus) && <button className="sw-button" disabled={!!pending} onClick={() => { close(); if (onManual) onManual(); else router.push("/web/plans?create=1"); }}>免费手动发起</button>}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
