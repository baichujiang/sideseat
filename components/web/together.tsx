"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  Clock3,
  Coffee,
  Compass,
  Dumbbell,
  MessageCircle,
  Plus,
  Sparkles,
  Utensils,
  PartyPopper,
  Pencil,
  Pause,
  Play,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  browserTimeZone,
  clock,
  messageOf,
  prettyDate,
  refreshWebData,
  useWebResource,
  webRequest,
} from "@/lib/web/client";
import { FormRetries } from "@/lib/web/form-retries";
import {
  Avatar,
  Empty,
  ErrorNotice,
  Field,
  Loading,
  Modal,
  PageHeading,
} from "./ui";
import { localMinute } from "@/lib/time-polls/local-time";
import { clockWithOffset, focusClockGap, resolveZonedRange, ZonedTimeRange } from "./poll-local-time";
import { useWebUser } from "./web-shell";
import { SafetyActions } from "./safety-actions";
export const topics: Record<
  string,
  {
    name: string;
    icon: LucideIcon;
  }
> = {
  COFFEE: { name: "喝杯咖啡", icon: Coffee },
  STUDY: { name: "一起学习", icon: BookOpen },
  SPORTS: { name: "动起来", icon: Dumbbell },
  EXPLORE: { name: "出去走走", icon: Compass },
  FOOD: { name: "一起吃饭", icon: Utensils },
  EVENTS: { name: "参加活动", icon: PartyPopper },
};
type Timing = {
  kind: string;
  startDate?: string | null;
  endDate?: string | null;
  period?: string;
  timeZone?: string;
};
export type Intention = {
  id: string;
  topic: string;
  activityText: string | null;
  studyGoal: string | null;
  sportOtherNote?: string | null;
  sportTag?: string | null;
  note: string | null;
  status: string;
  version: number;
  expiresAt?: string | null;
  timeZone: string;
  timeWindows: {
    startAt: string;
    endAt: string;
  }[];
  timePreference: Timing | null;
  exploreVisible: boolean;
  automaticMatching: boolean;
  courseId?: string | null;
  togetherMode?: string;
};
type MatchingFeatures = {
  v2WeeklyIntent: boolean;
  v2MutualOpportunity: boolean;
  v2AutomaticMatching: boolean;
};
type MatchingSession = {
  state: "IDLE" | "MATCHING" | "EXPIRED";
  matchingUntil: string | null;
};
function matchingLabel(intent: Intention, features: MatchingFeatures | undefined, session: MatchingSession | null) {
  const now = Date.now();
  if (intent.status === "ENDED") return "已结束";
  if (intent.status === "EXPIRED" || (intent.expiresAt && Date.parse(intent.expiresAt) <= now)) return "已过期";
  if (intent.status === "PAUSED") return "已暂停";
  if (!features) return "匹配状态待确认";
  if (!features.v2WeeklyIntent || !features.v2MutualOpportunity) return "寻找暂不可用";
  if (intent.automaticMatching) return features.v2AutomaticMatching ? "正在找同行" : "寻找暂不可用";
  // ACTIVE only means the intention is saved. Legacy intentions participate
  // through a separate account-wide session, independent of Explore visibility.
  if (!session) return "匹配状态待确认";
  return session.state === "MATCHING" && session.matchingUntil && Date.parse(session.matchingUntil) > now
    ? "正在找同行" : "尚未寻找";
}
const sports: Record<string, string> = {
  BASKETBALL: "篮球", BADMINTON: "羽毛球", TABLE_TENNIS: "乒乓球", FOOTBALL: "足球",
  VOLLEYBALL: "排球", TENNIS: "网球", GYM: "健身", RUNNING: "跑步", HIKING: "徒步",
  CYCLING: "骑行", SWIMMING: "游泳", SKIING: "滑雪", CLIMBING: "攀岩", YOGA: "瑜伽",
};
type IntentDetails = Pick<Intention, "activityText" | "studyGoal" | "sportTag" | "sportOtherNote">;
function intentDetail(intent: IntentDetails) {
  return intent.activityText || intent.studyGoal || intent.sportOtherNote || sports[intent.sportTag ?? ""] || "";
}
export type Opportunity = {
  id: string;
  topic: string;
  activityText: string | null;
  peerStudyGoal?: string | null;
  sharedContext?: string;
  startsAt: string | null;
  endsAt: string | null;
  timeContext?: Timing | null;
  isBookmarked: boolean;
  state: string;
  isExpired?: boolean;
  peer: {
    displayName: string;
    avatarUrl: string | null;
    campus: string | null;
    verifiedStudent: boolean;
    major: string | null;
  };
  peerIntention?: {
    descriptionPreview?: string | null;
  } | null;
  messageRequest: {
    direction: string;
    status: string;
    body: string;
    createdAt: string;
  } | null;
  coordination: {
    connectionId: string;
  } | null;
};
type Explore = IntentDetails & {
  id: string;
  topic: string;
  descriptionPreview: string | null;
  campus: string | null;
  verifiedStudent: boolean;
  isExample: boolean;
  time: Timing;
};
export function timingLabel(value: Timing | null | undefined) {
  if (value?.kind === "UNDECIDED") return "时间一起商量";
  // Explore lists only the author's published dates and broad period. An
  // EXACT summary with mixed periods does not imply flexible availability.
  if ((value?.kind === "FLEXIBLE" || value?.kind === "EXACT") && value.startDate && value.endDate) {
    const dates = value.startDate === value.endDate
      ? value.startDate.slice(5)
      : `${value.startDate.slice(5)} – ${value.endDate.slice(5)}`;
    const period = { MORNING: "上午", AFTERNOON: "下午", EVENING: "晚上" }[value.period ?? ""]
      ?? (value.kind === "FLEXIBLE" ? "时间灵活" : "");
    return period ? `${dates} · ${period}` : dates;
  }
  return "时间一起商量";
}

type IntentWindow = Intention["timeWindows"][number];

function WindowRange({ slot, zone }: { slot: IntentWindow; zone: string }) {
  const start = localMinute(slot.startAt, zone).slice(0, 10);
  const end = localMinute(slot.endAt, zone).slice(0, 10);
  return <>
    <time dateTime={slot.startAt}>{start} {clockWithOffset(slot.startAt, zone)}</time>
    {" – "}<time dateTime={slot.endAt}>{start === end ? "" : end + " "}{clockWithOffset(slot.endAt, zone)}</time>
  </>;
}

function OwnerTiming({ intent }: { intent: Intention }) {
  const now = new Date();
  const preference = intent.timePreference;
  if (preference?.kind === "FLEXIBLE") {
    const today = localMinute(now, intent.timeZone).slice(0, 10);
    const started = preference.startDate && preference.startDate < today;
    const ended = preference.endDate && preference.endDate < today;
    return <p>{ended ? "已结束 · " : started ? "已开始 · " : ""}{timingLabel(preference)} · {intent.timeZone}</p>;
  }
  if (!intent.timeWindows.length) return <p>{timingLabel(preference)}</p>;
  // Exact instants use the same local clock as the editor. Keep the saved
  // order intact: elapsed windows are still part of the author's selection.
  const zone = browserTimeZone();
  const live = intent.timeWindows.filter(slot => Date.parse(slot.endAt) > now.getTime());
  const elapsed = intent.timeWindows.length - live.length;
  const ongoing = live[0] && Date.parse(live[0].startAt) <= now.getTime();
  const next = live[ongoing ? 1 : 0];
  const later = live.length - (ongoing ? 1 : 0) - (next ? 1 : 0);
  return <>
    {ongoing && <p>进行中 · <WindowRange slot={live[0]} zone={zone} /></p>}
    {next && <p>下一时段 · <WindowRange slot={next} zone={zone} /></p>}
    <p>时区 · {zone}{later > 0 && ` · 另有 ${later} 个时段`}{elapsed > 0 && ` · ${elapsed} 个时段已结束`}</p>
  </>;
}

function IntentForm({
  intent,
  close,
  saved,
}: {
  intent?: Intention;
  close: () => void;
  saved: () => void;
}) {
  const initialTopic = intent?.topic ?? "COFFEE";
  const initialDetail = intent ? intentDetail(intent) : "";
  const preference = intent?.timePreference;
  const windows = intent?.timeWindows ?? [];
  const now = Date.now();
  // Pin the slot and the editor clock for the lifetime of this draft. If a
  // slot starts while the dialog is open, never apply its edits to the next.
  const [editIndex] = useState(() => windows.findIndex(slot => Date.parse(slot.startAt) > now));
  const [retries] = useState(() => new FormRetries());
  const [zone] = useState(browserTimeZone);
  const editable = windows[editIndex];
  const initialKind = preference?.kind ?? (windows.length ? "EXACT" : "UNDECIDED");
  const intentZone = intent?.timeZone ?? zone;
  const today = localMinute(now, intentZone).slice(0, 10);
  const original = editable && { startISO: editable.startAt, endISO: editable.endAt };
  const [topic, setTopic] = useState(initialTopic),
    [details, setDetails] = useState<Record<string, string>>({ [initialTopic]: initialDetail }),
    [kind, setKind] = useState(initialKind);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (kind === "EXACT" && focusClockGap(event.currentTarget))) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const detail = String(data.get("detail") ?? "").trim().normalize("NFC");
      const note = String(data.get("note") ?? "").trim().normalize("NFC") || null;
      const visible = data.has("visible");
      // Editing a note must not opt in to matching, change a structured
      // sport, or replace a schedule created on another device.
      const body: Record<string, unknown> = {};
      if (!intent || topic !== initialTopic) body.topic = topic;
      if (!intent || topic !== initialTopic || detail !== initialDetail.trim().normalize("NFC")) {
        if (topic === "STUDY") body.studyGoal = detail || null;
        else if (topic === "SPORTS") {
          body.sportTag = detail ? "OTHER" : null;
          body.sportOtherNote = detail || null;
        } else body.activityText = detail || null;
      }
      if (!intent || note !== (intent.note?.trim().normalize("NFC") || null)) body.note = note;
      if (!intent || visible !== intent.exploreVisible) body.exploreVisible = visible;
      if (!intent) { body.timeZone = zone; body.automaticMatching = true; }
      if (!intent || kind !== initialKind) body.timePreference = { kind };
      if (kind === "FLEXIBLE") {
        const startDate = data.get("from"), endDate = data.get("to"), period = data.get("period");
        if (startDate !== preference?.startDate || endDate !== preference?.endDate || period !== preference?.period) {
          if (typeof startDate === "string" && startDate !== preference?.startDate &&
              startDate < localMinute(new Date(), intentZone).slice(0, 10)) {
            throw new Error("可保留原开始日期，或选择今天及以后的日期。");
          }
          body.timePreference = { kind, startDate, endDate, period };
        }
      }
      if (kind === "EXACT") {
        if (editable || !windows.length) {
          const range = resolveZonedRange(data, zone, original);
          if (range.startAt !== editable?.startAt || range.endAt !== editable?.endAt) {
            if (editable && Date.parse(editable.startAt) <= Date.now()) {
              throw new Error("所选时段已经开始，请重新打开意愿核对下一时段。");
            }
            if (Date.parse(range.startAt) <= Date.now()) throw new Error("请选择未来的开始时间。");
            body.timeWindows = editable ? windows.map((slot, index) => index === editIndex ? range : slot) : [range];
          }
        }
      } else if (!intent || windows.length) body.timeWindows = [];
      if (!Object.keys(body).length) { close(); return; }
      const path = `/api/v1/me/weekly-intents${intent ? `/${intent.id}` : ""}`;
      const payload = intent ? { action: "EDIT", expectedVersion: intent.version, ...body } : body;
      const key = retries.key(JSON.stringify([path, payload]));
      if (!key) throw new Error("重试期限已过，请先在我的意愿中核对是否已保存。");
      await webRequest(path, intent ? "PATCH" : "POST", payload, undefined, key);
      retries.clear();
      saved();
      close();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={intent ? "编辑我的意愿" : "最近，想找个人一起…"}
      onClose={() => { if (!busy) close(); }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <div className="sw-topic-filters">
          {Object.entries(topics).map(([key, item]) => (
            <button
              key={key}
              type="button"
              disabled={busy}
              onClick={() => setTopic(key)}
              className={topic === key ? "is-active" : ""}
            >
              <item.icon size={14} />
              {item.name}
            </button>
          ))}
        </div>
        <Field
          label={
            topic === "STUDY"
              ? "想学些什么？"
              : topic === "SPORTS"
                ? "想做什么运动？"
                : "具体想做什么？"
          }
        >
          <input
            name="detail"
            disabled={busy}
            maxLength={topic === "SPORTS" ? 60 : 80}
            value={details[topic] ?? ""}
            onChange={event => setDetails({ ...details, [topic]: event.currentTarget.value })}
            placeholder={
              topic === "STUDY"
                ? "例如：一起复习线性代数"
                : "例如：去校园附近试一家新咖啡店"
            }
          />
        </Field>
        <Field label="什么时候？">
          <select
            disabled={busy}
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            <option value="UNDECIDED">还没定，可以一起商量</option>
            <option value="FLEXIBLE">一段时间内都可以</option>
            <option value="EXACT">有明确的空闲时段</option>
          </select>
        </Field>
        <fieldset hidden={kind !== "EXACT"} disabled={busy || kind !== "EXACT"}>
          {intentZone !== zone && <p className="sw-muted">按本地时间编辑，保留意愿时区 {intentZone}。</p>}
          {!windows.length && <ZonedTimeRange zone={zone} defaults={{ start: "", end: "" }} />}
          {windows.length > 0 && !editable && (
            <p className="sw-muted">所有时段均已开始，时间保持不变。仍可修改备注。</p>
          )}
          {windows.map((slot, index) => index === editIndex ? (
            <div key={slot.startAt}>
              {windows.length > 1 && <p>时段 {index + 1} · 下一时段，可修改。其余时段保持不变。</p>}
              <ZonedTimeRange zone={zone} original={original} defaults={{
                start: localMinute(slot.startAt, zone), end: localMinute(slot.endAt, zone),
              }} />
            </div>
          ) : (
            <p key={slot.startAt} className="sw-muted">
              时段 {index + 1} · {Date.parse(slot.endAt) <= now ? "已结束 · " : Date.parse(slot.startAt) <= now ? "进行中 · " : ""}
              <WindowRange slot={slot} zone={zone} />
            </p>
          ))}
        </fieldset>
        {kind !== "EXACT" && windows.length > 0 && <p role="status">保存后将移除原来的 {windows.length} 个明确时段。</p>}
        <fieldset hidden={kind !== "FLEXIBLE"} disabled={busy || kind !== "FLEXIBLE"}>
            <p className="sw-muted">时区 · {intentZone}</p>
            {preference?.startDate && preference.startDate < today && (
              <p className="sw-muted">原开始日期 {preference.startDate} 已过。</p>
            )}
            <div className="sw-form-row">
              <Field label="从">
                <input
                  type="date"
                  name="from"
                  min={preference?.startDate && preference.startDate < today ? preference.startDate : today}
                  defaultValue={preference?.startDate ?? today}
                  required
                />
              </Field>
              <Field label="到">
                <input
                  type="date"
                  name="to"
                  min={today}
                  defaultValue={preference?.endDate ?? ""}
                  required
                />
              </Field>
            </div>
            <Field label="偏好的时段">
              <select
                name="period"
                defaultValue={preference?.period ?? "ANY"}
              >
                <option value="ANY">都可以</option>
                <option value="MORNING">上午</option>
                <option value="AFTERNOON">下午</option>
                <option value="EVENING">晚上</option>
              </select>
            </Field>
        </fieldset>
        <Field label="再说一点（选填）">
          <textarea
            name="note"
            disabled={busy}
            maxLength={160}
            defaultValue={intent?.note ?? ""}
            placeholder="你想让同行的人知道什么？"
          />
        </Field>
        <label className="sw-check">
          <input
            type="checkbox"
            name="visible"
            disabled={busy}
            defaultChecked={intent?.exploreVisible ?? false}
          />
          允许符合条件的同校同学在「主动寻找」里看到活动、时间和说明
        </label>
        <p className="sw-muted">
          同校展示不影响匹配设置。参与匹配时，已认证的外校匹配对象也可能看到活动、时间和课程。见面前仍需双方明确确认。
        </p>
        <ErrorNotice message={error} />
        <div className="sw-form-actions">
          <button className="sw-button" type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="sw-button sw-primary" disabled={busy}>
            {busy ? "保存中…" : intent ? "保存修改" : "发布意愿"}
            <ArrowRight size={15} />
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function GreetingModal({
  opportunity,
  close,
  onSaved,
}: {
  opportunity: Opportunity;
  close: () => void;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const incoming = opportunity.messageRequest?.direction === "INCOMING";
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = new FormData(event.currentTarget);
      const result = await webRequest<Opportunity>(
        `/api/v1/me/mutual-opportunities/${opportunity.id}/interaction`,
        "POST",
        { action: incoming ? "REPLY" : "SEND", body: data.get("body") },
      );
      refreshWebData();
      onSaved?.();
      close();
      if (result.coordination)
        router.push(
          `/web/messages?chat=${encodeURIComponent(result.coordination.connectionId)}`,
        );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={incoming ? "回复这声招呼" : "从一声招呼开始"} onClose={close}>
      <div className="sw-row">
        <Avatar
          name={opportunity.peer.displayName}
          url={opportunity.peer.avatarUrl}
        />
        <div>
          <strong>{opportunity.peer.displayName}</strong>
          <p className="sw-muted">
            {opportunity.activityText || topics[opportunity.topic]?.name}
          </p>
        </div>
        <SafetyActions target={{ kind: "opportunity", id: opportunity.id }} onBlocked={close} />
      </div>
      {incoming ? (
        <blockquote className="sw-quote">
          {opportunity.messageRequest?.body}
        </blockquote>
      ) : (
        <p className="sw-muted" style={{ margin: "18px 0" }}>
          围绕这个意愿聊一句，对方回复后就能继续聊天和安排计划。
        </p>
      )}
      <form onSubmit={(event) => void send(event)}>
        <Field label={incoming ? "你的回复" : "想说的话"}>
          <textarea
            name="body"
            maxLength={500}
            minLength={1}
            required
            autoFocus
            placeholder="你好，我也想一起…"
          />
        </Field>
        <ErrorNotice message={error} />
        <div className="sw-form-actions">
          {incoming ? (
            <button
              className="sw-button"
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await webRequest(
                    `/api/v1/me/mutual-opportunities/${opportunity.id}/interaction`,
                    "POST",
                    { action: "IGNORE" },
                  );
                  refreshWebData();
                  onSaved?.();
                  close();
                } catch (cause) {
                  setError(messageOf(cause));
                } finally {
                  setBusy(false);
                }
              }}
            >
              暂不回应
            </button>
          ) : null}
          <button className="sw-button" type="button" onClick={close}>
            取消
          </button>
          <button className="sw-button sw-primary" disabled={busy}>
            {busy ? "发送中…" : incoming ? "回复并开始聊天" : "发送招呼"}
            <MessageCircle size={15} />
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function TogetherPage() {
  const user = useWebUser(),
    router = useRouter();
  const mine = useWebResource<{
    intents: Intention[];
    expiredIntents: Intention[];
  }>("/api/v1/me/weekly-intents");
  const active = mine.data?.intents.filter(intent => intent.status === "ACTIVE");
  const config = useWebResource<{ features: MatchingFeatures }>(active?.length ? "/api/v1/client-config" : null, 60_000);
  const features = config.error ? undefined : config.data?.features;
  const session = useWebResource<MatchingSession>(
    features?.v2WeeklyIntent && features.v2MutualOpportunity && active?.some(intent => !intent.automaticMatching)
      ? "/api/v1/me/together-matching-session" : null,
  );
  const recommendations = useWebResource<{
    opportunities: Opportunity[];
  }>("/api/v1/me/mutual-opportunities", 30000);
  const explore = useWebResource<{
    intents: Explore[];
    hasMore: boolean;
    unavailableReason?: "HIDDEN" | "VERIFY";
  }>("/api/v1/explore/intents?limit=5", 30000);
  const [tab, setTab] = useState("recommended"),
    [topic, setTopic] = useState("ALL"),
    [editing, setEditing] = useState<Intention | true | null>(null),
    [greeting, setGreeting] = useState<Opportunity | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState<string | null>(null),
    [endIntent, setEndIntent] = useState<Intention | null>(null);
  const refresh = () => {
    mine.reload();
    recommendations.reload();
    explore.reload();
  };
  async function mutate(
    path: string,
    method: string,
    body: unknown,
    id: string,
  ) {
    setBusy(id);
    setError("");
    try {
      await webRequest(path, method, body);
      refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(null);
    }
  }
  async function contact(intent: Explore) {
    setBusy(intent.id);
    setError("");
    try {
      const result = await webRequest<Opportunity>(
        `/api/v1/explore/intents/${intent.id}/contact`,
        "POST",
        {},
      );
      if (result.coordination)
        router.push(`/web/messages?chat=${result.coordination.connectionId}`);
      else setGreeting(result);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(null);
    }
  }
  const opportunities = (recommendations.data?.opportunities ?? []).filter(
    (row) =>
      (topic === "ALL" || row.topic === topic) &&
      (tab !== "saved" || row.isBookmarked),
  );
  return (
    <>
      <PageHeading
        eyebrow="FIND YOUR PEOPLE"
        title="同行，从共同的想法开始。"
        description="先有一件想做的事，再遇见刚好也想的人。"
      >
        <button
          className="sw-button sw-primary"
          onClick={() => setEditing(true)}
        >
          <Plus size={16} />
          添加意愿
        </button>
      </PageHeading>
      <div className="sw-grid">
        <div>
          <section className="sw-welcome">
            <h2>
              {user.nickname || user.username}，<br />
              给今天留一点「一起」的可能。
            </h2>
            <p>小小的共同意愿，可以成为一段真实的校园故事。</p>
            <div className="sw-welcome-art" aria-hidden>
              <Coffee size={67} strokeWidth={1.1} />
            </div>
          </section>
          <div className="sw-tabs" role="tablist" aria-label="同行列表">
            {[
              ["recommended", "为你推荐"],
              ["explore", "主动寻找"],
              ["saved", "我的收藏"],
            ].map(([key, name]) => (
              <button
                type="button"
                key={key}
                role="tab"
                aria-selected={tab === key}
                className={tab === key ? "is-active" : ""}
                onClick={() => setTab(key)}
              >
                {name}
                {key === "saved" ? (
                  <span>
                    {recommendations.data?.opportunities.filter(
                      (row) => row.isBookmarked,
                    ).length ?? 0}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="sw-topic-filters">
            <button
              className={topic === "ALL" ? "is-active" : ""}
              onClick={() => setTopic("ALL")}
            >
              全部
            </button>
            {Object.entries(topics).map(([key, item]) => (
              <button
                key={key}
                className={topic === key ? "is-active" : ""}
                onClick={() => setTopic(key)}
              >
                <item.icon size={13} />
                {item.name}
              </button>
            ))}
          </div>
          <ErrorNotice message={error} />
          <ErrorNotice
            message={tab === "explore" ? explore.error : recommendations.error}
            retry={refresh}
          />
          {(tab === "explore" ? explore.loading : recommendations.loading) ? (
            <Loading />
          ) : tab === "explore" ? (
            <div className="sw-opportunity-grid">
              {(explore.data?.intents ?? [])
                .filter((row) => topic === "ALL" || row.topic === topic)
                .map((row) => {
                  const Icon = topics[row.topic]?.icon ?? Compass;
                  return (
                    <article className="sw-person-card" key={row.id}>
                      <div className="sw-row">
                        <span className={`sw-activity-icon ${row.topic}`}>
                          <Icon size={23} strokeWidth={1.5} />
                        </span>
                        <div className="sw-grow">
                          <h3>{intentDetail(row) || topics[row.topic]?.name}</h3>
                          <p className="sw-muted">
                            {row.campus} ·{" "}
                            {row.isExample
                              ? "示例意愿"
                              : row.verifiedStudent
                                ? "已认证同学"
                                : "校园同学"}
                          </p>
                        </div>
                        {!row.isExample ? <SafetyActions target={{ kind: "explore", id: row.id }} /> : null}
                      </div>
                      <span className="sw-label">
                        <Clock3 size={11} />
                        {timingLabel(row.time)}
                      </span>
                      {row.isExample ? (
                        <p>这是官方示例，不是真实邀约，不会收到回复。</p>
                      ) : row.descriptionPreview ? (
                        <p>{row.descriptionPreview}</p>
                      ) : null}
                      <div className="sw-intent-actions">
                        {!row.isExample ? <span className="sw-muted">先聊意愿，再认识彼此</span> : null}
                        {!row.isExample ? (
                          <button
                            className="sw-text-button"
                            disabled={busy === row.id}
                            onClick={() => void contact(row)}
                          >
                            打个招呼
                            <ArrowRight size={14} />
                          </button>
                        ) : (
                          <span className="sw-muted">仅供了解</span>
                        )}
                      </div>
                    </article>
                  );
                })}
            </div>
          ) : (
            <div className="sw-opportunity-grid">
              {opportunities.map((row) => {
                const Icon = topics[row.topic]?.icon ?? Compass;
                return (
                  <article key={row.id} className="sw-person-card">
                    <div className="sw-row">
                      <Avatar
                        name={row.peer.displayName}
                        url={row.peer.avatarUrl}
                      />
                      <div className="sw-grow">
                        <h3>
                          {row.peer.displayName}
                          {row.peer.verifiedStudent ? (
                            <Check size={13} className="sw-inline-check" />
                          ) : null}
                        </h3>
                        <p className="sw-muted">
                          {[row.peer.campus, row.peer.major]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <SafetyActions target={{ kind: "opportunity", id: row.id }} />
                      <button
                        className="sw-icon-button"
                        aria-label={row.isBookmarked ? "取消收藏" : "收藏"}
                        disabled={busy === row.id}
                        onClick={() =>
                          void mutate(
                            `/api/v1/me/mutual-opportunities/${row.id}/interaction`,
                            "POST",
                            {
                              action: row.isBookmarked
                                ? "UNBOOKMARK"
                                : "BOOKMARK",
                            },
                            row.id,
                          )
                        }
                      >
                        <Bookmark
                          size={17}
                          fill={row.isBookmarked ? "currentColor" : "none"}
                        />
                      </button>
                    </div>
                    <span className="sw-label orange">
                      <Icon size={11} />
                      {row.activityText ||
                        row.peerStudyGoal ||
                        topics[row.topic]?.name}
                    </span>
                    <p>
                      {row.peerIntention?.descriptionPreview ||
                        "也想找个同路的人，让这件小事更有意思。"}
                    </p>
                    <div className="sw-intent-meta">
                      <Clock3 size={12} />
                      {row.startsAt
                        ? `${prettyDate(row.startsAt)} ${clock(row.startsAt)}`
                        : timingLabel(row.timeContext)}
                    </div>
                    <div className="sw-intent-actions">
                      <span className="sw-muted">
                        {row.isExpired
                          ? "意愿已过期"
                          : row.coordination
                            ? "已经可以聊天"
                            : row.messageRequest?.direction === "OUTGOING"
                              ? "招呼已发出"
                              : "共同意愿，刚好同路"}
                      </span>
                      {row.coordination ? (
                        <Link
                          href={`/web/messages?chat=${row.coordination.connectionId}`}
                          className="sw-button sw-soft sw-small"
                        >
                          继续聊
                          <ArrowRight size={13} />
                        </Link>
                      ) : (
                        <button
                          className="sw-button sw-soft sw-small"
                          disabled={
                            !!row.isExpired ||
                            busy === row.id ||
                            row.messageRequest?.direction === "OUTGOING"
                          }
                          onClick={() => setGreeting(row)}
                        >
                          <MessageCircle size={13} />
                          {row.messageRequest?.direction === "INCOMING"
                            ? "回复招呼"
                            : "打个招呼"}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {!recommendations.loading &&
          tab !== "explore" &&
          opportunities.length === 0 ? (
            <Empty
              icon={tab === "saved" ? Bookmark : Compass}
              title={
                tab === "saved"
                  ? "把感兴趣的同行，留在这里。"
                  : "合适的人，也许正好在路上。"
              }
              action={
                tab !== "saved" ? (
                  <button
                    className="sw-button sw-soft"
                    onClick={() => setTab("explore")}
                  >
                    主动寻找
                    <ArrowRight size={14} />
                  </button>
                ) : undefined
              }
            >
              {tab === "saved"
                ? "收藏是私密的。遇到想认识的人，点一下书签，下次再来看看。"
                : user.verifiedStudent
                  ? "添加具体的意愿，或去主动寻找看看同学们最近想做什么。"
                  : "完成学生认证后，就能发现同校同学和共同意愿。"}
            </Empty>
          ) : null}
          {tab === "explore" && explore.data?.hasMore && !explore.error ? (
            <p className="sw-muted">最多显示 5 条意愿。收藏、联系同学或有新意愿发布后，刷新可查看变化。
              <button type="button" className="sw-text-button" onClick={explore.reload}>刷新</button>
            </p>
          ) : null}
          {!explore.loading && !explore.error &&
          tab === "explore" &&
          !(explore.data?.intents ?? []).some(
            (row) => topic === "ALL" || row.topic === topic,
          ) ? (
            explore.data?.unavailableReason === "HIDDEN" ? (
              <Empty icon={Compass} title="你已暂停同行推荐。">
                在「我 → 隐私与屏蔽」关闭「在发现中隐藏我」，同校同学也能再次发现你。
                <Link href="/web/me" className="sw-text-button">前往我的设置</Link>
              </Empty>
            ) : explore.data?.unavailableReason === "VERIFY" ? (
              <Empty icon={Compass} title="请先完成学校资料和学生认证。">
                <Link href="/web/me" className="sw-text-button">前往我的资料</Link>
              </Empty>
            ) : <Empty icon={Compass} title="这里还没有新的意愿。">
              换个分类看看，也可以先发布你的想法。
            </Empty>
          ) : null}
        </div>
        <aside className="sw-stack">
          <section className="sw-panel">
            <div className="sw-panel-heading">
              <h2>我的意愿</h2>
              <button
                className="sw-icon-button"
                aria-label="添加意愿"
                onClick={() => setEditing(true)}
              >
                <Plus size={17} />
              </button>
            </div>
            <ErrorNotice message={mine.error} retry={mine.reload} />
            {mine.loading ? (
              <Loading />
            ) : mine.data?.intents.length ? (
              mine.data.intents.map((intent) => {
                const Icon = topics[intent.topic]?.icon ?? Coffee;
                const status = matchingLabel(intent, features, session.error ? null : session.data);
                return (
                  <article className="sw-intent-card" key={intent.id}>
                    <div className="sw-intent-top">
                      <span className={`sw-activity-icon ${intent.topic}`}>
                        <Icon size={20} />
                      </span>
                      <div>
                        <h3>
                          {intentDetail(intent) || topics[intent.topic]?.name}
                        </h3>
                        <span className={`sw-label ${status === "正在找同行" ? "" : "gray"}`}>
                          {status}
                        </span>
                      </div>
                    </div>
                    <OwnerTiming intent={intent} />
                    {intent.note ? <p>{intent.note}</p> : null}
                    <div className="sw-intent-actions">
                      <button
                        className="sw-text-button"
                        onClick={() => setEditing(intent)}
                      >
                        <Pencil size={12} />
                        编辑
                      </button>
                      <button
                        className="sw-icon-button"
                        disabled={busy === intent.id}
                        aria-label={
                          intent.status === "PAUSED" ? "恢复意愿" : "暂停意愿"
                        }
                        onClick={() =>
                          void mutate(
                            `/api/v1/me/weekly-intents/${intent.id}`,
                            "PATCH",
                            {
                              action:
                                intent.status === "PAUSED" ? "RESUME" : "PAUSE",
                              expectedVersion: intent.version,
                            },
                            intent.id,
                          )
                        }
                      >
                        {intent.status === "PAUSED" ? (
                          <Play size={13} />
                        ) : (
                          <Pause size={13} />
                        )}
                      </button>
                      <button
                        className="sw-icon-button"
                        aria-label="结束意愿"
                        onClick={() => setEndIntent(intent)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </article>
                );
              })
            ) : (
              <div className="sw-empty" style={{ padding: "20px 0" }}>
                <Sparkles size={26} color="#b6bda6" />
                <p>
                  一件具体的小事，
                  <br />
                  就是认识新朋友的好开始。
                </p>
                <button
                  className="sw-text-button"
                  onClick={() => setEditing(true)}
                >
                  添加你的第一个意愿
                  <Plus size={13} />
                </button>
              </div>
            )}
          </section>
          <section className="sw-aside-note">
            <div className="sw-tip-number">A LITTLE REMINDER · 01</div>
            <Sparkles size={28} strokeWidth={1.2} />
            <h3>
              不必很特别，
              <br />
              只要是你想做的。
            </h3>
            <p>
              一起安静自习，饭后散个步，或者只是喝杯咖啡。共同的小事，会让校园慢慢熟悉起来。
            </p>
          </section>
        </aside>
      </div>
      {editing ? (
        <IntentForm
          intent={editing === true ? undefined : editing}
          close={() => setEditing(null)}
          saved={refresh}
        />
      ) : null}
      {greeting ? (
        <GreetingModal
          opportunity={greeting}
          close={() => setGreeting(null)}
          onSaved={refresh}
        />
      ) : null}
      {endIntent ? (
        <Modal title="结束这个意愿？" onClose={() => setEndIntent(null)}>
          <p className="sw-muted">
            结束后将停止寻找这个意愿的同行，已有聊天和计划仍会保留。
          </p>
          <div className="sw-form-actions">
            <button className="sw-button" onClick={() => setEndIntent(null)}>
              再想想
            </button>
            <button
              className="sw-button sw-primary"
              disabled={!!busy}
              onClick={async () => {
                await mutate(
                  `/api/v1/me/weekly-intents/${endIntent.id}`,
                  "DELETE",
                  { expectedVersion: endIntent.version },
                  endIntent.id,
                );
                setEndIntent(null);
              }}
            >
              结束意愿
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
