"use client";

import { useEffect, useState } from "react";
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

export function WeeklyPlanList({ plans, sourceId, onManual }: {
  plans?: WeeklyPlan[];
  sourceId: string | null;
  onManual: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!sourceId || !plans) return;
    // The notification carries only an identifier. Resolve credentials from the owner's list.
    const match = plans.find(plan => plan.sourceId === sourceId);
    setSelected(match?.sourceToken ?? null);
    setUnavailable(!match);
    const url = new URL(window.location.href);
    url.searchParams.delete("sourceId");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [plans, sourceId]);
  return (
    <>
      {unavailable && <p role="status">每周计划不可用，请核对登录账号或检查计划是否已停止。</p>}
      {plans && plans.length > 0 && (
        <section className={styles.list} aria-label="每周计划">
          {plans.map(plan => (
            <button type="button" className={styles.row} key={plan.sourceId} onClick={() => {
              setUnavailable(false);
              setSelected(plan.sourceToken);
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
      {selected && <WeeklyDialog token={selected} onManual={onManual} close={() => setSelected(null)} />}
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

function WeeklyDialog({ token, close, onManual }: { token: string; close: () => void; onManual?: () => void }) {
  const { data: plan, error, setData, reload } = useWebResource<WeeklyPlan>(weeklyPath(token), 0);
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
    if (!plan?.revision || pending) return;
    setIssue("");
    setPending(action);
    try {
      const result = await webRequest<WeeklyPlanResult>(weeklyPath(plan.sourceToken), "POST", {
        action, occurrenceDate: plan.occurrenceDate, expectedRevision: plan.revision,
      } satisfies WeeklyPlanChange);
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
