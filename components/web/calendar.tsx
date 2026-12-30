"use client";
import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { addDays, addMonths, startOfMonth, startOfWeek } from "date-fns";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  MapPin,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import type {
  HomeSchedulePayload,
  HomeStudyEntry,
} from "@/lib/home/home-schedule-dto";
import type {
  ParsedScheduleDraft,
  ParseNaturalScheduleResult,
} from "@/lib/calendar/natural-language-schema";
import {
  clock,
  dateKey,
  messageOf,
  refreshWebData,
  useWebResource,
  WebApiError,
  webRequest,
} from "@/lib/web/client";
import { Empty, ErrorNotice, Field, Loading, Modal, PageHeading } from "./ui";
import { useWebUser } from "./web-shell";
import { SubscriptionDetails, useCalendarSubscriptions } from "./calendar-subscriptions";
import { normalizeCalendarSubscriptionUrl } from "@/lib/calendar/subscription-url";
import { closeStaleWorkspace } from "@/lib/auth/workspace-change";
import {
  calendarExportFilename, calendarYearInBerlin, MAX_CALENDAR_EXPORT_YEAR, MIN_CALENDAR_EXPORT_YEAR,
} from "@/lib/calendar/calendar-export-window";
import { SCHEDULE_DISPLAY_TZ as zone } from "@/lib/calendar/schedule-berlin";
import { localMinute } from "@/lib/time-polls/local-time";
import { focusClockGap, ZonedTimeRange, resolveZonedRange } from "./poll-local-time";

const dayID = (date: Date | string) => localMinute(date, zone).slice(0, 10);
const zonedInput = (date: Date | string) => localMinute(date, zone);
const repeatNames: Record<string, string> = {
  NONE: "不重复",
  DAILY: "每天",
  WEEKLY: "每周",
  BIWEEKLY: "每两周",
  MONTHLY: "每月",
  YEARLY: "每年",
};
type DisplayEvent = HomeStudyEntry & {
  isClass?: boolean;
  feedSource?: string;
};
type EventWrite = {
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  body?: object;
};
type PendingEventWrite = EventWrite & { key: string; signature: string; missing: boolean };
type EventReceipt = {
  count?: number; id?: string; scope?: string; updated?: number; created?: number; deleted?: number;
};

function EventForm({
  event,
  day,
  payload,
  close,
  saved,
  attempts,
}: {
  event?: DisplayEvent;
  day: string;
  payload: HomeSchedulePayload;
  close: () => void;
  saved: () => void;
  attempts: ImportAttempts;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [review, setReview] = useState<{ message: string; confirm: () => void } | null>(null);
  const [pending, setPending] = useState<PendingEventWrite | null>(null);
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => current.current?.abort(), []);
  const user = useWebUser();
  const originalUntil = event?.repeatUntilISO ? dayID(event.repeatUntilISO) : "";
  const [scope, setScope] = useState("this"),
    [repeat, setRepeat] = useState(event?.repeatRule ?? "NONE"),
    [until, setUntil] = useState(originalUntil),
    [deleting, setDeleting] = useState(false);
  const originalContacts = event?.eventParticipants ?? [];
  const [companions, setCompanions] = useState<string[]>(() =>
    originalContacts.flatMap(row => row.userId ? [row.userId] : []),
  );
  const [selectedNames, setSelectedNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(originalContacts.flatMap(row => row.userId ? [[row.userId, row.name]] : [])),
  );
  const unavailable = companions.filter(id => !payload.companionOptions.some(person => person.id === id));
  const planLink = event?.timePollToken
    ? "/web/plans/" + event.timePollToken
    : event?.planConnectionId
      ? "/web/messages?chat=" + event.planConnectionId
      : null;
  const path = "/api/v1/calendar/events" + (event
    ? "/" + encodeURIComponent(event.id) + "?scope=" + scope +
      (event.editRevision ? "&editRevision=" + encodeURIComponent(event.editRevision) : "") : "");

  async function send(write: EventWrite, retry?: PendingEventWrite) {
    if (current.current) return;
    const request = new AbortController();
    current.current = request;
    setBusy(true);
    setError("");
    setReview(null);
    const action = write.method === "DELETE" ? "删除" : "保存";
    let attempt = retry;
    let replayOnly = !!retry && !retry.missing;
    try {
      if (!attempt) {
        const input = new TextEncoder().encode(JSON.stringify([user.id, user.webSessionId, write]));
        const digest = await crypto.subtle.digest("SHA-256", input);
        if (request.signal.aborted) return;
        const signature = "sideseat:event:v1:" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
        const prior = importAttempt(attempts, signature);
        replayOnly = !!prior;
        attempt = { ...write, signature, key: prior ?? crypto.randomUUID(), missing: false };
      }
      if (document.querySelector<HTMLElement>("[data-sideseat-session]")?.dataset.sideseatSession !== user.webSessionId) {
        closeStaleWorkspace();
        return;
      }
      rememberImport(attempts, attempt.signature, attempt.key);
      const receipt = await webRequest<EventReceipt>(
        attempt.path, attempt.method, attempt.body, request.signal, attempt.key, { replayOnly },
      );
      if (request.signal.aborted) return;
      const confirmed = attempt.method === "POST" ? receipt.count === 1
        : attempt.method === "DELETE" ? Number.isSafeInteger(receipt.deleted) && (receipt.deleted ?? 0) > 0
        : !!receipt.id && receipt.scope === scope && receipt.deleted === 0 &&
          ((receipt.created === 1 && receipt.updated === 0) ||
            (receipt.updated === 1 && (receipt.created === 0 || receipt.created === 1)));
      if (!confirmed) throw new Error("Incomplete event receipt");
      rememberImport(attempts, attempt.signature);
      refreshWebData();
      saved();
      close();
    } catch (cause) {
      if (request.signal.aborted) return;
      if (!attempt) { setError(messageOf(cause)); return; }
      if (cause instanceof WebApiError) {
        if (cause.status === 401) { closeStaleWorkspace(); return; }
        if (replayOnly && cause.status === 404 && cause.code === "NOT_FOUND" &&
            cause.field === "Idempotency-Key" && cause.retryable === false) {
          setPending({ ...attempt, missing: true });
          setError("未找到上次" + action + "的回执。请先核对日历，再决定是否重新" + action + "。");
          saved();
          return;
        }
        // Only a definitive rejection can release this exact draft for editing.
        const conflict = cause.status === 409 && cause.code === "STATE_CONFLICT";
        if (!replayOnly && (conflict || cause.status === 404 || cause.status === 422 || (!retry && cause.status === 429))) {
          rememberImport(attempts, attempt.signature);
          setPending(null);
          setDeleting(false);
          const match = conflict && write.path.endsWith("&exceptions=review")
            ? cause.field?.match(/^exceptions\.([a-f0-9]{64})$/) : null;
          if (match) {
            const detach = { ...write, path: path + "&exceptions=detach&revision=" + match[1] };
            setReview({ message: messageOf(cause), confirm: () => void send(detach) });
          } else if (cause.status === 404 || cause.field === "editRevision") {
            setError(cause.status === 404 ? "日程已不存在，请关闭后查看最新日历。" : messageOf(cause));
            saved();
          } else if (cause.field === "withUserIds") {
            setError("有联系人已失效，请核对「一起的人」后再保存。");
            saved();
          } else {
            setError(cause.status === 429 ? "操作过于频繁，请稍后重试。" : messageOf(cause));
          }
          return;
        }
      }
      setPending({ ...attempt, missing: false });
      setError("未能确认" + action + "结果，请先核对。核对时不会修改日历。");
    } finally {
      if (!request.signal.aborted) {
        current.current = null;
        setBusy(false);
      }
    }
  }

  function submit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    if (busy || review || pending || deleting) return;
    if (focusClockGap(formEvent.currentTarget)) { setError(""); return; }
    const form = new FormData(formEvent.currentTarget);
    const oneOccurrence = event && event.repeatRule !== "NONE" && scope === "this";
    if (oneOccurrence && (repeat !== event.repeatRule || until !== originalUntil)) {
      setError("修改重复规则或截止日期，请选择「这次及之后」或「整个系列」。");
      return;
    }
    try {
      // A single occurrence has no repeat end of its own. It may be moved
      // beyond the master's last date without extending the whole series.
      const rule = oneOccurrence ? "NONE" : repeat;
      const value = (field: string) => String(form.get(field) ?? "").trim();
      const title = value("title");
      if (!title) throw new Error("请填写日程名称。");
      const body = {
        title,
        location: value("location"),
        note: value("note"),
        ...resolveZonedRange(form, zone, event),
        repeat: rule,
        repeatUntil: rule === "NONE" || !until ? ""
          : event?.repeatUntilISO && originalUntil === until ? event.repeatUntilISO
          : fromZonedTime(until + "T23:59:59", zone).toISOString(),
        categoryId: form.get("category") || null,
        withUserIds: [...companions].sort(),
      };
      void send({ path: path + (scope === "this" ? "" : "&exceptions=review"),
        method: event ? "PATCH" : "POST", body });
    } catch (cause) { setError(messageOf(cause)); }
  }
  return (
    <Modal title={event ? event.title : "给生活，留一点时间。"} onClose={() => { if (!current.current) close(); }}>
      {planLink ? (
        <>
          <p className="sw-muted">
            这是已确认计划同步的安排，请在原计划中查看和修改。
          </p>
          <Link
            href={planLink as "/web/plans"}
            className="sw-button sw-primary"
            style={{ marginTop: 20 }}
          >
            打开对应计划
            <ArrowRight size={15} />
          </Link>
        </>
      ) : event?.isClass ? (
        <p className="sw-muted">
          这是课程安排，请在「我 → 我的课程」中管理课表。
        </p>
      ) : (
        <form onSubmit={submit}
          onChange={() => { setReview(null); setDeleting(false); setError(""); }}>
          <fieldset disabled={busy || !!pending} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
            <Field label="日程名称">
              <input
                name="title"
                defaultValue={event?.title ?? ""}
                maxLength={120}
                required
                autoFocus
                placeholder="例如：和朋友去图书馆"
              />
            </Field>
            <ZonedTimeRange zone={zone} original={event} defaults={{
              start: event ? zonedInput(event.startISO) : `${day}T10:00`,
              end: event ? zonedInput(event.endISO) : `${day}T11:00`,
            }} />
            <Field label="地点">
              <input
                name="location"
                defaultValue={event?.location ?? ""}
                maxLength={120}
                placeholder="在哪里见？"
              />
            </Field>
            <div className="sw-form-row">
              <Field label="日历分类">
                <select name="category" defaultValue={event?.categoryId ?? ""}>
                  <option value="">默认日历</option>
                  {payload.initialCalendarCategories.map((category) => (
                    <option value={category.id} key={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="重复">
                <select
                  value={repeat}
                  onChange={(formEvent) =>
                    setRepeat(formEvent.target.value as typeof repeat)
                  }
                >
                  {Object.entries(repeatNames).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {repeat !== "NONE" ? (
              <Field label="重复截止日期（留空则持续）">
                <input
                  type="date"
                  name="until"
                  value={until}
                  onChange={formEvent => setUntil(formEvent.currentTarget.value)}
                />
              </Field>
            ) : null}
            {event && event.repeatRule !== "NONE" ? (
              <Field label="此次修改范围">
                <select
                  value={scope}
                  onChange={(formEvent) => setScope(formEvent.target.value)}
                >
                  <option value="this">仅这一次</option>
                  <option value="future">这次及之后</option>
                  <option value="all">整个系列</option>
                </select>
              </Field>
            ) : null}
            <Field label="备注">
              <textarea
                name="note"
                defaultValue={event?.note ?? ""}
                maxLength={500}
              />
            </Field>
            {payload.companionOptions.length || originalContacts.length || companions.length ? (
              <details>
                <summary className="sw-muted">
                  一起的人（仅自己可见，不发送邀请或通知）
                </summary>
                {originalContacts.filter(row => !row.userId).map((row, i) => (
                  <p key={i} className="sw-muted">{row.name}（原有备注，保留）</p>
                ))}
                {unavailable.map(id => (
                  <label key={id} className="sw-check">
                    <input type="checkbox" checked
                      onChange={() => setCompanions(ids => ids.filter(value => value !== id))} />
                    {selectedNames[id]}（已失效，取消勾选可移除）
                  </label>
                ))}
                {payload.companionOptions.map((person) => (
                  <label className="sw-check" key={person.id}>
                    <input
                      type="checkbox"
                      checked={companions.includes(person.id)}
                      disabled={companions.length >= 8 && !companions.includes(person.id)}
                      onChange={(formEvent) => {
                        const checked = formEvent.currentTarget.checked;
                        if (checked) setSelectedNames(names => ({ ...names, [person.id]: person.name }));
                        setCompanions(ids => checked ? [...ids, person.id] : ids.filter(id => id !== person.id));
                      }}
                    />
                    <span style={{ overflowWrap: "anywhere" }}>{person.name}{person.username && " @" + person.username}</span>
                  </label>
                ))}
                {companions.length >= 8 && <p className="sw-muted">最多选择 8 位联系人，请先移除一位再添加。</p>}
              </details>
            ) : null}
          </fieldset>
          <ErrorNotice message={error} />
          {review ? (
            <div role="alert">
              <p className="sw-error">{review.message}</p>
              <div className="sw-form-actions" style={{ flexWrap: "wrap" }}>
                <button className="sw-button" type="button" onClick={() => setReview(null)}>返回编辑</button>
                <button className="sw-button sw-primary" type="button" disabled={busy} onClick={review.confirm}>
                  保留为独立日程并保存
                </button>
              </div>
            </div>
          ) : deleting && !pending ? (
            <div className="sw-error">
              <span>
                确定删除
                {scope === "all"
                  ? "整个重复系列"
                  : scope === "future"
                    ? "这次及之后的日程"
                    : "这次日程"}
                ？
              </span>
              <button type="button" disabled={busy} onClick={() => void send({ path, method: "DELETE" })}>
                确认删除
              </button>
            </div>
          ) : null}
          <div className="sw-form-actions" style={{ flexWrap: "wrap" }}>
            {event && !pending ? (
              <button
                className="sw-button sw-danger"
                type="button"
                disabled={busy || !!review}
                onClick={() => { setError(""); setDeleting(!deleting); }}
              >
                <X size={14} />
                {deleting ? "返回编辑" : "删除"}
              </button>
            ) : null}
            <button className="sw-button" type="button" disabled={busy} onClick={close}>
              取消
            </button>
            {pending ? (
              <button className="sw-button sw-primary" type="button" disabled={busy}
                onClick={() => void send(pending, pending)}>
                {busy ? "处理中…" : pending.method === "DELETE"
                  ? pending.missing ? "确认重新删除" : "核对删除结果"
                  : pending.missing ? "确认重新保存" : "核对保存结果"}
              </button>
            ) : !deleting ? (
              <button className="sw-button sw-primary" disabled={busy || !!review}>
                {busy ? "保存中…" : "保存日程"}
                <Check size={15} />
              </button>
            ) : null}
          </div>
        </form>
      )}
    </Modal>
  );
}
function SmartCalendar({
  close,
  saved,
  attempts,
}: {
  close: () => void;
  saved: () => void;
  attempts: ImportAttempts;
}) {
  type Draft = ParsedScheduleDraft & { prefix: string };
  type Attempt = {
    key: string;
    signature: string;
    events: Omit<ParsedScheduleDraft, "categoryPreset">[];
    missing: boolean;
  };
  const [result, setResult] = useState<Draft[] | null>(null),
    [busy, setBusy] = useState<"parse" | "save" | null>(null),
    [review, setReview] = useState<Attempt | null>(null),
    [error, setError] = useState("");
  const user = useWebUser();
  const consent = useRef<HTMLInputElement>(null);
  const sourceRevision = useRef(0);
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => current.current?.abort(), []);
  const locked = busy === "save" || !!review;

  async function parse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (current.current || locked) return;
    const parsing = ++sourceRevision.current;
    const request = new AbortController();
    current.current = request;
    setResult(null);
    setBusy("parse");
    setError("");
    const form = new FormData(event.currentTarget);
    if (consent.current) consent.current.checked = false;
    try {
      const data = await webRequest<ParseNaturalScheduleResult>(
        "/api/v1/calendar/parse-natural", "POST",
        { text: form.get("text"), locale: "zh-CN", allowDashScope: form.has("allowDashScope") },
        request.signal,
      );
      if (request.signal.aborted || parsing !== sourceRevision.current) return;
      if (!Array.isArray(data.events) || data.events.length > 10 || data.events.some(row =>
        !Number.isFinite(Date.parse(row.startAt)) || !Number.isFinite(Date.parse(row.endAt)))) {
        setError("未能整理出有效日程，请核对输入后重试。");
        return;
      }
      setResult(data.events.map((row, i) => ({ ...row, prefix: `draft-${parsing}-${i}-` })));
    } catch (cause) {
      if (request.signal.aborted) return;
      if (cause instanceof WebApiError && cause.status === 401) closeStaleWorkspace();
      else if (parsing === sourceRevision.current) {
        setError(cause instanceof WebApiError ? cause.message : "暂时无法整理日程，请重试。");
      }
    } finally {
      if (!request.signal.aborted) {
        current.current = null;
        setBusy(null);
      }
    }
  }

  function corrected(form: FormData, draft: Draft, index: number) {
    const field = (name: string) => String(form.get(draft.prefix + name) ?? "").trim();
    try {
      const title = field("title");
      if (!title) throw new Error("请填写日程名称。");
      const times = resolveZonedRange(form, zone, { startISO: draft.startAt, endISO: draft.endAt }, draft.prefix);
      const until = field("until");
      const repeatUntil = !until || draft.repeat === "NONE" ? ""
        : draft.repeatUntil && dayID(draft.repeatUntil) === until ? draft.repeatUntil
        : fromZonedTime(until + "T23:59:59", zone).toISOString();
      if (repeatUntil && Date.parse(repeatUntil) < Date.parse(times.startAt)) {
        throw new Error("重复截止日期不能早于首次日程。");
      }
      return { title, location: field("location"), note: field("note"), ...times,
        repeat: draft.repeat, repeatUntil, categoryId: draft.categoryId };
    } catch (cause) {
      throw new Error(`第 ${index + 1} 项：${messageOf(cause)}`);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (current.current || !result?.length) return;
    if (!review && focusClockGap(event.currentTarget)) { setError(""); return; }
    const form = new FormData(event.currentTarget);
    const request = new AbortController();
    current.current = request;
    setBusy("save");
    setError("");
    let attempt = review;
    let replayOnly = !!attempt && !attempt.missing;
    try {
      // The exact reviewed batch is retained in memory only. Re-parsing
      // relative dates or reading disabled form inputs can change a retry.
      if (!attempt) {
        const events = result.map((draft, index) => corrected(form, draft, index));
        const input = new TextEncoder().encode(JSON.stringify([user.id, user.webSessionId, events]));
        const digest = await crypto.subtle.digest("SHA-256", input);
        if (request.signal.aborted) return;
        const signature = "sideseat:smart:v1:" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
        const prior = importAttempt(attempts, signature);
        replayOnly = !!prior;
        attempt = { events, signature, key: prior ?? crypto.randomUUID(), missing: false };
      }
      if (document.querySelector<HTMLElement>("[data-sideseat-session]")?.dataset.sideseatSession !== user.webSessionId) {
        closeStaleWorkspace();
        return;
      }
      const { signature, events, key } = attempt;
      rememberImport(attempts, signature, key);
      const receipt = await webRequest<{ count: number; events: number }>(
        "/api/v1/calendar/events/batch", "POST", { events }, request.signal, key, { replayOnly },
      );
      if (request.signal.aborted) return;
      if (receipt.events !== events.length || receipt.count !== events.length) throw new Error("Incomplete batch");
      rememberImport(attempts, signature);
      saved();
      refreshWebData();
      close();
    } catch (cause) {
      if (request.signal.aborted) return;
      if (!attempt) { setError(messageOf(cause)); return; }
      if (cause instanceof WebApiError) {
        if (cause.status === 401) { closeStaleWorkspace(); return; }
        if (!replayOnly && !review && (cause.status === 422 || cause.status === 429)) {
          rememberImport(attempts, attempt.signature);
          setError(cause.status === 429 ? "保存过于频繁，请稍后重试。" : "请检查日程内容和时间后再保存。");
          return;
        }
        if (replayOnly && cause.status === 404 && cause.code === "NOT_FOUND" &&
            cause.field === "Idempotency-Key" && cause.retryable === false) {
          setReview({ ...attempt, missing: true });
          setError("未找到上次保存的回执。请先核对日历，避免重复保存。");
          return;
        }
      }
      setReview({ ...attempt, missing: false });
      setError("未能确认保存结果，请先核对。核对时不会新增日程。");
    } finally {
      if (!request.signal.aborted) {
        current.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <Modal title="说一句，记进日历。" onClose={() => { if (busy !== "save") close(); }}>
      <form onSubmit={parse}>
        <Field label="告诉我你的安排">
          <textarea name="text" disabled={locked} required maxLength={2000}
            placeholder="例如：明天下午三点在图书馆复习两小时"
            onChange={() => {
              sourceRevision.current++;
              if (consent.current) consent.current.checked = false;
              setResult(null);
              setError("");
            }} />
        </Field>
        <label className="sw-muted">
          <input ref={consent} type="checkbox" name="allowDashScope" disabled={!!busy || locked} /> 允许本次将上方文字发送给阿里云百炼（DashScope）用于 AI 日程识别。不勾选时仅由 SideSeat 进行基础解析。
        </label>
        <button className="sw-button sw-soft" disabled={!!busy || locked}>
          <Sparkles size={15} />
          {busy === "parse" ? "整理中…" : "整理为日程"}
        </button>
      </form>
      {!result && <ErrorNotice message={error} />}
      {result && (
        <form onChange={() => setError("")} onSubmit={save}>
          <div className="sw-line" />
          <p className="sw-muted">确认下面的内容后再保存。时间按 Europe/Berlin 显示。</p>
          <fieldset disabled={locked} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
            {result.map((item, index) => (
              <div key={item.prefix} className="sw-parsed-event">
                <div className="sw-row">
                  <span className="sw-grow">第 {index + 1} 项</span>
                  <button type="button" className="sw-text-button" onClick={() =>
                    setResult(rows => rows?.filter(row => row.prefix !== item.prefix) ?? null)}>
                    移除此项
                  </button>
                </div>
                <Field label="日程名称">
                  <input name={item.prefix + "title"} defaultValue={item.title} maxLength={120} />
                </Field>
                <ZonedTimeRange zone={zone} prefix={item.prefix} defaults={{
                  start: zonedInput(item.startAt), end: zonedInput(item.endAt),
                }} />
                <Field label="地点">
                  <input name={item.prefix + "location"} defaultValue={item.location} maxLength={120} />
                </Field>
                <Field label="备注">
                  <textarea name={item.prefix + "note"} defaultValue={item.note} rows={2} maxLength={500} />
                </Field>
                <Field label="重复">
                  <select value={item.repeat} onChange={event => {
                    const repeat = event.target.value as Draft["repeat"];
                    setResult(rows => rows?.map(row => row.prefix === item.prefix ? { ...row, repeat } : row) ?? null);
                  }}>
                    {Object.entries(repeatNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </Field>
                {item.repeat !== "NONE" && <Field label="重复截止日期（选填）">
                  <input type="date" name={item.prefix + "until"} defaultValue={item.repeatUntil ? dayID(item.repeatUntil) : ""} />
                </Field>}
              </div>
            ))}
          </fieldset>
          {!result.length && <p className="sw-muted">没有可保存的日程，请补充具体安排后重新整理。</p>}
          <ErrorNotice message={error} />
          <div className="sw-form-actions">
            <button type="submit" className="sw-button sw-primary" disabled={!!busy || !result.length}>
              {busy === "save" ? "处理中…" : review
                ? review.missing ? "已核对，重新保存" : "核对保存结果"
                : `确认保存 ${result.length} 个日程`}
              <Check size={15} />
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
// Same limits as the import endpoint. Its parser depends on Node APIs.
const maxImportBytes = 512 * 1024;
const maxImportEvents = 200;
type ImportAttempts = Map<string, string>;

async function readCalendarFile(file: File) {
  if (file.size > maxImportBytes) throw new Error("文件超过 512 KB，请拆分后再导入。");
  let bytes: ArrayBuffer;
  try { bytes = await file.arrayBuffer(); }
  catch { throw new Error("无法读取此文件，请重新选择可访问的 ICS 文件。"); }
  if (bytes.byteLength > maxImportBytes) throw new Error("文件超过 512 KB，请拆分后再导入。");
  let ics: string;
  try { ics = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("文件编码无效，请使用 UTF-8 格式的 ICS 文件。"); }
  if (!ics.trim()) throw new Error("文件为空，请选择包含日程的 ICS 文件。");
  if (!/BEGIN:VCALENDAR/i.test(ics)) throw new Error("无法识别日历格式，请选择有效的 ICS 文件。");
  return ics;
}

// Only the session-bound digest and random key survive a reload.
// In private browsers the page-local map still covers closing and reopening.
function importAttempt(attempts: ImportAttempts, signature: string) {
  const local = attempts.get(signature);
  if (local) return local;
  try {
    const key = sessionStorage.getItem(signature);
    if (key && /^[\da-f-]{36}$/i.test(key)) return key;
  } catch { /* Optional tab storage. */ }
}

function rememberImport(attempts: ImportAttempts, signature: string, value?: string) {
  if (value) attempts.set(signature, value);
  else attempts.delete(signature);
  try {
    if (value) sessionStorage.setItem(signature, value);
    else sessionStorage.removeItem(signature);
  } catch { /* Keep using the page-local map. */ }
}

function CalendarSettings({
  payload,
  close,
  saved,
  attempts,
}: {
  payload: HomeSchedulePayload;
  close: () => void;
  saved: () => void;
  attempts: ImportAttempts;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [year, setYear] = useState(() => calendarYearInBerlin());
  const [review, setReview] = useState<{ signature: string; confirmed: boolean }>();
  const [categoryReview, setCategoryReview] = useState<{ signature: string; missing: boolean }>();
  const categoryForm = useRef<HTMLFormElement>(null);
  const user = useWebUser();
  const file = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => current.current?.abort(), []);

  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (current.current) return;
    const request = new AbortController();
    current.current = request;
    setBusy(true);
    setNotice("");
    setError("");
    setReview(active => active?.confirmed ? active : undefined);
    try {
      await work(request.signal);
    } catch (cause) {
      if (request.signal.aborted) return;
      if (cause instanceof WebApiError && cause.status === 401) {
        setError("请核对登录状态后重试。");
        closeStaleWorkspace();
      } else setError(messageOf(cause));
    } finally {
      if (!request.signal.aborted) {
        current.current = null;
        setBusy(false);
      }
    }
  }

  async function addCategory(signal: AbortSignal, confirmed = false) {
    const element = categoryForm.current;
    if (!element) return;
    const form = new FormData(element);
    const name = String(form.get("name") ?? "").trim();
    if (!name) throw new Error("请填写日历名称。");
    const color = String(form.get("color")).toUpperCase();
    const url = normalizeCalendarSubscriptionUrl(String(form.get("url") ?? ""));
    const body = { name, color, ...(url ? { icsSubscriptionUrl: url } : {}) };
    // Persist only the session-bound digest and random key. Subscription URLs
    // can include private access tokens and must not enter web storage.
    const input = new TextEncoder().encode(JSON.stringify([user.id, user.webSessionId, body]));
    const digest = await crypto.subtle.digest("SHA-256", input);
    if (signal.aborted) return;
    if (document.querySelector<HTMLElement>("[data-sideseat-session]")?.dataset.sideseatSession !== user.webSessionId) {
      closeStaleWorkspace();
      return;
    }
    const signature = "sideseat:category:v1:" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    const previous = importAttempt(attempts, signature);
    if (confirmed && (!categoryReview?.missing || categoryReview.signature !== signature || !previous)) {
      setCategoryReview(undefined);
      throw new Error("日历信息已变化，请重新核对。");
    }
    const key = previous ?? crypto.randomUUID();
    const replayOnly = !!previous && !confirmed;
    rememberImport(attempts, signature, key);
    const finish = (message: string) => {
      rememberImport(attempts, signature);
      setCategoryReview(undefined);
      element.reset();
      setNotice(message);
      saved();
      refreshWebData();
    };
    try {
      const row = await webRequest<HomeSchedulePayload["initialCalendarCategories"][number]>(
        "/api/v1/calendar/categories", "POST", body, signal, key, { replayOnly },
      );
      if (signal.aborted) return;
      if (!row?.id || typeof row.name !== "string" || typeof row.color !== "string" ||
          !(row.icsSubscriptionUrl === null || typeof row.icsSubscriptionUrl === "string")) {
        throw new Error("Incomplete calendar receipt");
      }
      const matches = row.name === name && row.color.toUpperCase() === color && (row.icsSubscriptionUrl ?? "") === url;
      if (!matches && !previous) throw new Error("Unexpected calendar receipt");
      finish(!matches ? "上次添加的日历已变更，请查看最新设置。未重复添加。"
        : previous && replayOnly ? "已确认日历存在，未重复添加。" : "日历已添加。");
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof WebApiError) {
        if (cause.status === 401) throw cause;
        if (previous && cause.status === 404 && cause.code === "NOT_FOUND" && cause.retryable === false) {
          if (cause.field === "categoryId") {
            finish("上次添加的日历已被删除，未重新添加。");
            return;
          }
          if (replayOnly && cause.field === "Idempotency-Key") {
            setCategoryReview({ signature, missing: true });
            throw new Error("未找到上次添加的回执。请先核对日历，避免重复添加。");
          }
        }
        if (!previous && (cause.status === 422 || cause.status === 429)) {
          rememberImport(attempts, signature);
          throw new Error(cause.status === 429 ? "添加过于频繁，请稍后重试。" : "请检查日历名称和订阅地址。");
        }
      }
      setCategoryReview({ signature, missing: false });
      throw new Error("未收到添加确认，请核对添加结果。核对时不会新增日历。");
    }
  }

  async function importFile(selected: File, signal: AbortSignal) {
    const ics = await readCalendarFile(selected);
    if (signal.aborted) return;
    const input = new TextEncoder().encode(JSON.stringify([user.id, user.webSessionId, ics]));
    const digest = await crypto.subtle.digest("SHA-256", input);
    if (signal.aborted) return;
    if (document.querySelector<HTMLElement>("[data-sideseat-session]")?.dataset.sideseatSession !== user.webSessionId) {
      closeStaleWorkspace();
      return;
    }
    const signature = "sideseat:ics:v1:" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    const previous = importAttempt(attempts, signature);
    // Confirmation belongs to the reviewed file. A wrong or unreadable
    // choice must not become an ordinary first import of a different file.
    if (review?.confirmed && (review.signature !== signature || !previous)) {
      throw new Error("所选文件与上次文件不一致，请选择原文件或取消重新导入。");
    }
    setReview(undefined);
    // Only the server knows whether a receipt still exists. Keep the same
    // key after confirmation too, in case the original write is still running.
    const replayOnly = !!previous && !review?.confirmed;
    const key = previous ?? crypto.randomUUID();
    rememberImport(attempts, signature, key);
    try {
      const { imported, skipped } = await webRequest<{ imported: number; skipped: number }>(
        "/api/v1/calendar/import", "POST", { ics }, signal, key, { replayOnly },
      );
      if (signal.aborted) return;
      if (!Number.isSafeInteger(imported) || imported < 1 || imported > maxImportEvents ||
          !Number.isSafeInteger(skipped) || skipped < 0) {
        throw new Error("Invalid import receipt");
      }
      rememberImport(attempts, signature);
      saved();
      refreshWebData();
      setNotice(`日历已导入 ${imported} 项，跳过 ${skipped} 项。` +
        (skipped ? "请核对原文件。已取消、格式不支持或超过单次 200 项上限的日程可能被跳过。" : ""));
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof WebApiError) {
        if (cause.status === 401) throw cause;
        // Only a rejected first submission rules out an earlier commit.
        if (!previous && (cause.status === 422 || cause.status === 429)) rememberImport(attempts, signature);
        if (replayOnly && cause.status === 404 && cause.code === "NOT_FOUND" &&
            cause.field === "Idempotency-Key" && cause.retryable === false) {
          setReview({ signature, confirmed: false });
          throw new Error("未找到上次导入的回执。请先核对日历，避免重复导入。");
        }
        if (cause.status === 422) {
          throw new Error("没有可导入的日程，请检查文件格式、日期范围和重复或取消的日程。");
        }
        if (cause.status === 429) throw new Error("导入过于频繁，请稍后重新选择原文件。");
      }
      throw new Error("未收到导入确认，请在本页重新选择原文件核对结果。");
    }
  }

  async function exportFile(signal: AbortSignal) {
    try {
      const data = await webRequest<{ filename: string; ics: string }>(
        `/api/v1/calendar/export?year=${year}`, "GET", undefined, signal,
      );
      if (signal.aborted) return;
      if (data.filename !== calendarExportFilename(year) || typeof data.ics !== "string" ||
          !/^BEGIN:VCALENDAR\r?\n/.test(data.ics) || !/\nEND:VCALENDAR\s*$/.test(data.ics)) {
        throw new Error("Incomplete calendar export");
      }
      const url = URL.createObjectURL(new Blob([data.ics], { type: "text/calendar;charset=utf-8" }));
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = data.filename;
        anchor.click();
        setNotice(`已请求下载 ${year} 年日历，请在浏览器的下载列表中查看。`);
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (cause) {
      if (cause instanceof WebApiError && cause.status === 401) throw cause;
      throw new Error(`${year} 年日历导出失败，请重试。`);
    }
  }
  return (
    <Modal title="我的日历" onClose={close}>
      <div className="sw-category-list">
        {payload.initialCalendarCategories.map((category) => (
          <div key={category.id} className="sw-row">
            <span
              className="sw-color-dot"
              style={{ background: category.color }}
            />
            <span className="sw-grow">
              {category.name}
              {category.icsSubscriptionUrl ? (
                <small className="sw-muted"> · 已订阅</small>
              ) : null}
            </span>
          </div>
        ))}
      </div>
      <details>
        <summary className="sw-text-button">
          <Plus size={13} />
          添加日历分类或订阅
        </summary>
        <form
          ref={categoryForm}
          onChange={() => { setCategoryReview(undefined); setError(""); setNotice(""); }}
          onSubmit={event => {
            event.preventDefault();
            if (!categoryReview?.missing) void run(addCategory);
          }}
        >
          <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Field label="日历名称">
              <input name="name" required maxLength={40} />
            </Field>
            <Field label="颜色">
              <input name="color" type="color" defaultValue="#8b9e75" />
            </Field>
            <Field label="ICS 订阅地址（选填）">
              <input name="url" type="url" autoComplete="off" spellCheck={false} placeholder="https://…" />
            </Field>
            {categoryReview?.missing ? (
              <button type="button" className="sw-button sw-soft" onClick={() => void run(signal => addCategory(signal, true))}>
                已核对，确认再次添加
              </button>
            ) : (
              <button type="submit" className="sw-button sw-soft">
                {categoryReview ? "核对添加结果" : "添加日历"}
              </button>
            )}
          </fieldset>
        </form>
      </details>
      <div className="sw-line" />
      <Field label="导出年份" hint="按柏林时间导出所选年份的日程。">
        <select value={year} disabled={busy} onChange={event => {
          setYear(Number(event.target.value));
          setNotice("");
          setError("");
          setReview(active => active?.confirmed ? active : undefined);
        }}>
          {Array.from({ length: MAX_CALENDAR_EXPORT_YEAR - MIN_CALENDAR_EXPORT_YEAR + 1 },
            (_, offset) => MIN_CALENDAR_EXPORT_YEAR + offset).map(value =>
            <option key={value} value={value}>{value} 年</option>)}
        </select>
      </Field>
      <div className="sw-row" style={{ flexWrap: "wrap" }}>
        <button type="button" className="sw-button" disabled={busy} onClick={() => void run(exportFile)}>
          <Download size={15} />
          导出日历
        </button>
        <button
          type="button"
          className="sw-button"
          disabled={busy}
          onClick={() => file.current?.click()}
        >
          <Upload size={15} />
          导入 ICS 文件
        </button>
        <input
          ref={file}
          hidden
          disabled={busy}
          type="file"
          accept=".ics,text/calendar"
          onChange={event => {
            const selected = event.target.files?.[0];
            event.target.value = "";
            if (selected) void run(signal => importFile(selected, signal));
          }}
        />
      </div>
      <p className="sw-muted">导入文件需采用 UTF-8 编码，最大 512 KB，每次最多导入 200 项。</p>
      <ErrorNotice message={error} />
      {review && !review.confirmed && <button type="button" className="sw-button sw-soft" onClick={() => {
        setError("");
        setReview({ ...review, confirmed: true });
      }}>已核对日历，允许重新导入</button>}
      {review?.confirmed && <div className="sw-row">
        <p className="sw-muted">请再次选择同一个 ICS 文件，确认导入。</p>
        <button type="button" className="sw-text-button" disabled={busy} onClick={() => {
          setError("");
          setReview(undefined);
        }}>取消重新导入</button>
      </div>}
      {notice ? (
        <p className="sw-save-status" role="status">
          {notice}
        </p>
      ) : null}
    </Modal>
  );
}
export function CalendarPage() {
  const [importAttempts] = useState<ImportAttempts>(() => new Map());
  const [anchor, setAnchor] = useState(() => new Date()),
    [selectedDay, setSelectedDay] = useState(() => dayID(new Date())),
    [view, setView] = useState("month"),
    [query, setQuery] = useState(""),
    [hidden, setHidden] = useState<string[]>([]),
    [editing, setEditing] = useState<DisplayEvent | true | null>(null),
    [smart, setSmart] = useState(false),
    [settings, setSettings] = useState(false);
  const windowStart = startOfWeek(startOfMonth(anchor), { weekStartsOn: 1 }),
    windowEnd = addDays(windowStart, 42);
  const from = fromZonedTime(
      dateKey(windowStart) + "T00:00:00",
      zone,
    ).toISOString(),
    to = fromZonedTime(dateKey(windowEnd) + "T00:00:00", zone).toISOString();
  const schedule = useWebResource<HomeSchedulePayload>(
    `/api/v1/home/schedule?windowStart=${encodeURIComponent(from)}&windowEnd=${encodeURIComponent(to)}`,
  );
  const feeds = useCalendarSubscriptions(schedule.data, from, to, schedule.reload);
  const firstGridDay = dateKey(windowStart);
  const days = useMemo(
    () =>
      Array.from({ length: 42 }, (_, index) =>
        addDays(new Date(firstGridDay + "T12:00:00"), index),
      ),
    [firstGridDay],
  );
  const events = useMemo(() => {
    const data = schedule.data;
    if (!data) return [];
    const classes: DisplayEvent[] = days.flatMap((day) =>
      data.classBlocks
        .filter(
          (block) =>
            ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][day.getDay()] ===
            block.weekday &&
            (!block.lectureStartDate || dateKey(day) >= block.lectureStartDate) &&
            (!block.lectureEndDate || dateKey(day) <= block.lectureEndDate),
        )
        .map((block) => {
          const at = (minute: number) =>
            fromZonedTime(
              `${dateKey(day)}T${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00`,
              zone,
            ).toISOString();
          return {
            id: `class:${block.courseId}:${dateKey(day)}:${block.startMinute}`,
            title: block.courseName,
            location: block.location,
            startISO: at(block.startMinute),
            endISO: at(block.endMinute),
            repeatRule: "NONE" as const,
            repeatUntilISO: null,
            categoryId: block.categoryId,
            categoryColor: block.categoryColor ?? "#9aafd2",
            categoryName: block.categoryName ?? "课程",
            eventParticipants: [],
            note: null,
            withLabel: null,
            isClass: true,
          };
        }),
    );
    return [...data.studyEntries, ...classes, ...feeds.entries]
      .filter(
        (event) =>
          !hidden.includes(event.categoryId ?? "default") &&
          (!query ||
            [event.title, event.location, event.note].some((value) =>
              value?.toLowerCase().includes(query.toLowerCase()),
            )),
      )
      .sort((a, b) => a.startISO.localeCompare(b.startISO));
  }, [schedule.data, days, hidden, query, feeds.entries]);
  const dayEvents = (key: string) =>
    events.filter(
      (event) =>
        dayID(event.startISO) <= key &&
        dayID(new Date(Date.parse(event.endISO) - 1)) >= key,
    );
  const weekDays = Array.from({ length: 7 }, (_, index) =>
    addDays(startOfWeek(anchor, { weekStartsOn: 1 }), index),
  );
  const weekScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view === "week" && weekScroll.current)
      weekScroll.current.scrollTop = 8 * 48;
  }, [view]);
  function selectDate(day: Date) {
    setAnchor(day);
    setSelectedDay(dateKey(day));
  }
  function navigate(amount: number) {
    selectDate(
      view === "month"
        ? addMonths(anchor, amount)
        : addDays(anchor, amount * 7),
    );
  }
  return (
    <>
      <PageHeading
        eyebrow="MAKE ROOM FOR LIFE"
        title="有安排，也有期待。"
        description="课程、个人日程和确认的计划，都在同一本日历。"
      >
        <button className="sw-button" onClick={() => setSmart(true)}>
          <Sparkles size={15} />
          智能输入
        </button>
        <button
          className="sw-button sw-primary"
          disabled={!schedule.data}
          onClick={() => setEditing(true)}
        >
          <Plus size={16} />
          添加日程
        </button>
      </PageHeading>
      <div className="sw-calendar-layout">
        <section className="sw-calendar-main">
          <div className="sw-calendar-toolbar">
            <div className="sw-row">
              <h2>
                {anchor.getFullYear()} 年 {anchor.getMonth() + 1} 月
              </h2>
              <div className="sw-row" style={{ gap: 2 }}>
                <button
                  className="sw-icon-button"
                  aria-label="上一段日期"
                  onClick={() => navigate(-1)}
                >
                  <ChevronLeft size={17} />
                </button>
                <button
                  className="sw-icon-button"
                  aria-label="下一段日期"
                  onClick={() => navigate(1)}
                >
                  <ChevronRight size={17} />
                </button>
              </div>
              <button
                className="sw-button sw-small"
                onClick={() => {
                  setAnchor(new Date());
                  setSelectedDay(dayID(new Date()));
                }}
              >
                今天
              </button>
            </div>
            <div className="sw-view-picker">
              {[
                ["month", "月"],
                ["week", "周"],
                ["agenda", "日程"],
              ].map(([key, label]) => (
                <button
                  key={key}
                  className={view === key ? "is-active" : ""}
                  onClick={() => setView(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <ErrorNotice message={schedule.error} retry={schedule.reload} />
          {feeds.status}
          {schedule.loading ? (
            <Loading />
          ) : view === "month" ? (
            <>
              <div className="sw-month-weekdays">
                {["一", "二", "三", "四", "五", "六", "日"].map((day) => (
                  <span key={day}>周{day}</span>
                ))}
              </div>
              <div className="sw-month-grid">
                {days.map((day) => {
                  const key = dateKey(day);
                  return (
                    <div
                      className={`sw-month-day ${day.getMonth() !== anchor.getMonth() ? "is-outside" : ""} ${key === selectedDay ? "is-selected" : ""}`}
                      key={key}
                    >
                      <button
                        className={`sw-day-number ${key === dayID(new Date()) ? "is-today" : ""}`}
                        onClick={() => selectDate(day)}
                        onDoubleClick={() => {
                          if (!schedule.data) return;
                          setSelectedDay(key);
                          setEditing(true);
                        }}
                        aria-label={`${key}，${dayEvents(key).length} 项安排`}
                      >
                        {day.getDate()}
                      </button>
                      <div className="sw-day-events">
                        {dayEvents(key)
                          .slice(0, 3)
                          .map((event) => (
                            <button
                              key={event.id}
                              onClick={() => setEditing(event)}
                              style={
                                {
                                  "--event-color":
                                    event.categoryColor ?? "#8ba06f",
                                } as React.CSSProperties
                              }
                            >
                              <span>{clock(event.startISO, zone)}</span>
                              <strong>{event.title}</strong>
                            </button>
                          ))}
                        {dayEvents(key).length > 3 ? (
                          <button
                            className="sw-more-events"
                            onClick={() => selectDate(day)}
                          >
                            还有 {dayEvents(key).length - 3} 项
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : view === "week" ? (
            <div className="sw-week-scroll" ref={weekScroll}>
              <div className="sw-week-calendar">
                <div className="sw-week-head">
                  <span />
                  {weekDays.map((day) => (
                    <button
                      key={dateKey(day)}
                      className={
                        dateKey(day) === dayID(new Date()) ? "is-today" : ""
                      }
                      onClick={() => selectDate(day)}
                    >
                      <small>
                        {
                          [
                            "周日",
                            "周一",
                            "周二",
                            "周三",
                            "周四",
                            "周五",
                            "周六",
                          ][day.getDay()]
                        }
                      </small>
                      <strong>{day.getDate()}</strong>
                    </button>
                  ))}
                </div>
                <div className="sw-week-body">
                  <div className="sw-week-hours">
                    {Array.from({ length: 24 }, (_, hour) => (
                      <span key={hour}>{String(hour).padStart(2, "0")}:00</span>
                    ))}
                  </div>
                  {weekDays.map((day) => (
                    <div className="sw-week-column" key={dateKey(day)}>
                      {dayEvents(dateKey(day)).map((event) => {
                        const start =
                          dayID(event.startISO) < dateKey(day)
                            ? 0
                            : Number(
                                formatInTimeZone(event.startISO, zone, "H"),
                              ) *
                                60 +
                              Number(
                                formatInTimeZone(event.startISO, zone, "m"),
                              );
                        const end =
                          dayID(event.endISO) > dateKey(day)
                            ? 1440
                            : Number(
                                formatInTimeZone(event.endISO, zone, "H"),
                              ) *
                                60 +
                              Number(formatInTimeZone(event.endISO, zone, "m"));
                        return (
                          <button
                            key={event.id}
                            className="sw-week-event"
                            style={
                              {
                                top: start * 0.8,
                                height: Math.max(27, (end - start) * 0.8),
                                "--event-color":
                                  event.categoryColor ?? "#91a479",
                              } as React.CSSProperties
                            }
                            onClick={() => setEditing(event)}
                          >
                            <strong>{event.title}</strong>
                            <small>
                              {clock(event.startISO, zone)}–
                              {clock(event.endISO, zone)}
                            </small>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="sw-agenda">
              {events.length ? (
                events.map((event) => (
                  <button
                    key={event.id}
                    className="sw-agenda-row"
                    onClick={() => setEditing(event)}
                  >
                    <span className="sw-agenda-date">
                      <strong>
                        {formatInTimeZone(event.startISO, zone, "d")}
                      </strong>
                      {formatInTimeZone(event.startISO, zone, "MM 月")}
                    </span>
                    <span
                      className="sw-color-dot"
                      style={{ background: event.categoryColor ?? "#93a67c" }}
                    />
                    <div className="sw-grow">
                      <strong>{event.title}</strong>
                      <p>
                        {clock(event.startISO, zone)}–
                        {clock(event.endISO, zone)}
                        {event.location ? ` · ${event.location}` : ""}
                      </p>
                    </div>
                    <ArrowRight size={15} />
                  </button>
                ))
              ) : (
                feeds.incomplete ? <p className="sw-muted">订阅日程尚未全部加载。</p> :
                <Empty icon={CalendarDays} title="给空白的日子，一点新的可能。">
                  这个时间范围还没有安排。
                </Empty>
              )}
            </div>
          )}
        </section>
        <aside className="sw-calendar-aside">
          <label className="sw-calendar-search">
            <Search size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索此范围的日程"
              aria-label="搜索日程"
            />
          </label>
          <div className="sw-panel">
            <div className="sw-panel-heading">
              <h2>我的日历</h2>
              <button
                className="sw-icon-button"
                aria-label="日历设置"
                disabled={!schedule.data}
                onClick={() => setSettings(true)}
              >
                <Settings2 size={16} />
              </button>
            </div>
            {[
              { id: "default", name: "默认日历", color: "#93a67c" },
              ...(schedule.data?.initialCalendarCategories ?? []),
            ].map((category) => (
              <label className="sw-calendar-category" key={category.id}>
                <input
                  type="checkbox"
                  checked={!hidden.includes(category.id)}
                  onChange={(event) =>
                    setHidden((ids) =>
                      event.target.checked
                        ? ids.filter((id) => id !== category.id)
                        : [...ids, category.id],
                    )
                  }
                  style={{ accentColor: category.color }}
                />
                <span>{category.name}</span>
                <i style={{ background: category.color }} />
              </label>
            ))}
            <p className="sw-muted" style={{ marginTop: 15 }}>
              显示时区：Europe/Berlin
            </p>
          </div>
          <div className="sw-panel">
            <div className="sw-panel-heading">
              <h2>
                {Number(selectedDay.slice(5, 7))} 月{" "}
                {Number(selectedDay.slice(8))} 日
              </h2>
              <button
                className="sw-icon-button"
                aria-label="在所选日期添加日程"
                disabled={!schedule.data}
                onClick={() => setEditing(true)}
              >
                <Plus size={17} />
              </button>
            </div>
            {!schedule.data ? (
              <p className="sw-muted">{schedule.loading ? "正在加载日历…" : "暂无日历数据，请重试。"}</p>
            ) : dayEvents(selectedDay).length ? (
              dayEvents(selectedDay).map((event) => (
                <button
                  className="sw-day-agenda"
                  key={event.id}
                  onClick={() => setEditing(event)}
                >
                  <span
                    className="sw-color-dot"
                    style={{ background: event.categoryColor ?? "#93a67c" }}
                  />
                  <div>
                    <strong>{event.title}</strong>
                    <p>
                      {clock(event.startISO, zone)}–{clock(event.endISO, zone)}
                    </p>
                    {event.location ? (
                      <small>
                        <MapPin size={10} />
                        {event.location}
                      </small>
                    ) : null}
                  </div>
                </button>
              ))
            ) : (
              <p className="sw-muted">{feeds.incomplete ? "订阅日程尚未全部加载。"
                : "今天没有安排。也许，可以约个人见面。"}</p>
            )}
          </div>
          <Link href="/web/plans" className="sw-aside-note">
            <CalendarDays size={28} strokeWidth={1.3} />
            <h3>
              空闲的时间，
              <br />
              也可以是相遇的时间。
            </h3>
            <p>发起一个计划，看看朋友们什么时候有空。</p>
            <span className="sw-text-button">
              去安排一次见面
              <ArrowRight size={13} />
            </span>
          </Link>
        </aside>
      </div>
      {editing && editing !== true && editing.feedSource ? (
        <SubscriptionDetails opened={editing} entries={feeds.entries} close={() => setEditing(null)} />
      ) : editing && schedule.data ? (
        <EventForm
          attempts={importAttempts}
          event={editing === true ? undefined : editing}
          day={selectedDay}
          payload={schedule.data}
          close={() => setEditing(null)}
          saved={schedule.reload}
        />
      ) : null}
      {smart ? (
        <SmartCalendar attempts={importAttempts} close={() => setSmart(false)} saved={schedule.reload} />
      ) : null}
      {settings && schedule.data ? (
        <CalendarSettings
          attempts={importAttempts}
          payload={schedule.data}
          close={() => setSettings(false)}
          saved={schedule.reload}
        />
      ) : null}
    </>
  );
}
