"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StudentVerificationStatus } from "@prisma/client";
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  GraduationCap,
  ImagePlus,
  Languages,
  LockKeyhole,
  MessageSquare,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "lucide-react";
import { StudentVerificationForm } from "@/components/forms/student-verification-form";
import type { Language } from "@/app/support/public-page";
import { useAuthLanguage } from "./auth-language";
import { RecoveryEmail } from "./recovery-email";
import { PasswordField } from "./password-field";
import { WebPushSettings } from "./web-push-settings";
import { AccountLogout, useWebUser } from "./web-shell";
import { LocaleProvider } from "@/components/i18n/locale-provider";
import { apiFetch } from "@/lib/auth/api-fetch";
import { closeStaleWorkspace } from "@/lib/auth/workspace-change";
import { normalizeCourseIdentityCode } from "@/lib/courses/course-identity";
import {
  LANGUAGE_TAG_OPTIONS,
  LANGUAGE_PROFICIENCY_OPTIONS,
} from "@/lib/constants/languages";
import {
  messageOf,
  refreshWebData,
  useWebResource,
  webRequest,
  WebApiError,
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
type Profile = {
  id: string;
  username: string;
  nickname: string | null;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  tagline: string | null;
  school: string | null;
  major: string | null;
  semester: number | null;
  degreeLevel: string | null;
  verifiedStudent: boolean;
  studentVerificationStatus: StudentVerificationStatus;
  languages: {
    tag: string;
    proficiency: string;
  }[];
  privacy: {
    hideFromDiscovery: boolean;
    hideFromCourseMembers: boolean;
    contactInfoOptIn: boolean;
  };
  contacts: {
    wechatHandle: string | null;
    whatsappHandle: string | null;
    telegramHandle: string | null;
    instagramHandle: string | null;
  };
  lifePhotos: {
    id: string;
    url: string;
  }[];
};
type Course = {
  id: string;
  name: string;
  code: string | null;
  semesterLabel: string;
  memberCount: number;
  viewer: {
    enrolled: boolean;
    enrollmentRevision?: string;
  };
  sessions: {
    weekday: string;
    startMinute: number;
    endMinute: number;
    location: string | null;
  }[];
};
type CourseDialog = { kind: "manual" } | { kind: "schedule" | "leave"; course: Course };
type CourseWrite = { kind: "manual"; name: string; code: string }
  | { kind: "join" | "leave"; course: Course }
  | { kind: "schedule"; course: Course; variantFingerprint: string };

function courseTimes(sessions: Course["sessions"]) {
  const day: Record<string, string> = { MON: "周一", TUE: "周二", WED: "周三", THU: "周四", FRI: "周五", SAT: "周六", SUN: "周日" };
  const time = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return sessions.map(item =>
    `${day[item.weekday] ?? item.weekday} ${time(item.startMinute)}–${time(item.endMinute)}${item.location ? " · " + item.location : ""}`,
  ).join(" / ");
}

function CourseSchedule({
  course, busy, onApply, refresh,
}: {
  course: Course;
  busy: boolean;
  onApply: (fingerprint: string) => void;
  refresh: () => void;
}) {
  const [selected, setSelected] = useState("");
  const detail = useWebResource<{
    course: Course;
    officialScheduleVariants: { fingerprint: string; label: string; sessions: Course["sessions"] }[];
  }>(`/api/v1/courses/${course.id}`);
  if (detail.error) return <ErrorNotice message="暂时无法读取课程时间。" retry={detail.reload} />;
  if (!detail.data) return <Loading />;
  const { course: current, officialScheduleVariants } = detail.data;
  if (!current.viewer.enrolled || !current.viewer.enrollmentRevision ||
      course.viewer.enrollmentRevision !== current.viewer.enrollmentRevision) {
    return <ErrorNotice message="选课或课表已变化，请重新核对。" retry={refresh} retryLabel="更新课程" />;
  }
  const variants = officialScheduleVariants.filter(item => item.sessions.length);
  return <>
    <p>{course.name}</p>
    <p className="sw-muted">{current.sessions.length
      ? "当前上课时间为 " + courseTimes(current.sessions) + "。采用新时间将替换当前安排。"
      : "尚未设置上课时间。"}</p>
    {!variants.length ? <p>暂无官方上课时间。</p> : <>
      {variants.map(variant =>
        <label key={variant.fingerprint} className="sw-check">
          <input type="radio" name="course-schedule" checked={selected === variant.fingerprint}
            disabled={busy} onChange={() => setSelected(variant.fingerprint)} />
          <span>{variant.label} · {courseTimes(variant.sessions)}</span>
        </label>
      )}
      <div className="sw-form-actions">
        <button type="button" className="sw-button sw-primary"
          disabled={busy || !variants.some(item => item.fingerprint === selected)}
          onClick={() => onApply(selected)}>采用所选时间</button>
      </div>
    </>}
  </>;
}

function Courses() {
  const [scope, setScope] = useState("enrolled"),
    [query, setQuery] = useState(""),
    [draft, setDraft] = useState(""),
    [manualDraft, setManualDraft] = useState({ name: "", code: "" }),
    [conflictQuery, setConflictQuery] = useState(""),
    [editor, setEditor] = useState<CourseDialog | null>(null),
    [error, setError] = useState(""),
    [uncertain, setUncertain] = useState(false),
    [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const data = useWebResource<{
    courses: Course[];
    nextCursor: string | null;
  }>(`/api/v1/courses?scope=${scope}&q=${encodeURIComponent(query)}&limit=50`);
  const locked = busy || uncertain;
  const stale = locked || !!data.error || !data.data || draft.trim() !== query;

  // A receipt describes an earlier write. Re-read the current enrollment
  // before offering another action, including after a lost response.
  function refresh(message = "") {
    if (editor?.kind === "manual") {
      setScope("enrolled");
      setDraft("");
      setQuery("");
    }
    setEditor(null);
    setError(message);
    setUncertain(false);
    data.setData(null);
    data.reload();
    refreshWebData();
  }
  function dismiss() {
    if (pending.current) return;
    if (uncertain) return refresh();
    if (editor?.kind === "manual") setManualDraft({ name: "", code: "" });
    setEditor(null);
    setError("");
  }
  function open(next: CourseDialog) {
    if (pending.current || uncertain) return;
    setError("");
    setConflictQuery("");
    setEditor(next);
  }
  function editManual(value: typeof manualDraft) {
    setManualDraft(value);
    setConflictQuery("");
    setError("");
  }
  async function write(change: CourseWrite) {
    if (pending.current || uncertain) return;
    const schedule = change.kind === "schedule";
    const leaving = change.kind === "leave";
    const revision = schedule || leaving ? change.course.viewer.enrollmentRevision : undefined;
    if ((schedule || leaving) && !revision) return refresh("选课或课表已变化，请核对后再操作。");
    const path = change.kind === "manual"
      ? "/api/v1/courses/manual"
      : `/api/v1/courses/${change.course.id}/${schedule ? "schedule" : "enrollment"}`;
    const body = change.kind === "manual" ? { name: change.name, ...(change.code ? { code: change.code } : {}) }
      : schedule ? { variantFingerprint: change.variantFingerprint } : {};
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError("");
    try {
      const result = await webRequest<{ courseId: string; enrolled?: boolean; variantFingerprint?: string }>(
        path, leaving ? "DELETE" : schedule ? "PATCH" : "POST", body,
        request.signal, undefined, { courseRevision: revision },
      );
      if (request.signal.aborted) return;
      if (!result.courseId || (change.kind !== "manual" && result.courseId !== change.course.id) ||
          (schedule && result.variantFingerprint !== change.variantFingerprint) ||
          ((leaving || change.kind === "join") && result.enrolled !== !leaving)) {
        throw new Error("Invalid course receipt");
      }
      if (change.kind === "manual") setManualDraft({ name: "", code: "" });
      refresh();
    } catch (cause) {
      if (request.signal.aborted) return;
      if (cause instanceof WebApiError && cause.status === 401) return closeStaleWorkspace();
      if (change.kind === "manual" && cause instanceof WebApiError && cause.status === 409 &&
          (cause.field === "name" || cause.field === "code")) {
        setConflictQuery(cause.field === "code" ? normalizeCourseIdentityCode(change.code) ?? change.code : change.name);
        setError(cause.field === "code" ? "该课程编号对应其他名称，请核对后再加入。" : "该课程名称对应其他编号，请核对后再加入。");
      } else if (cause instanceof WebApiError && cause.status === 409 && cause.code !== "REQUEST_IN_PROGRESS") {
        refresh("选课或课表已变化，请核对后再操作。");
      } else if (cause instanceof WebApiError && [403, 404, 422, 429].includes(cause.status)) {
        if (cause.status === 404) refresh("课程已不可用，请核对最新列表。");
        else if (cause.status === 429) setError("已达到本次操作次数上限，请稍后重试。");
        else if (cause.status === 403) setError(change.kind === "manual" ? "请完成学生认证后再添加课程。" : "请核对课程所属学校。");
        else setError("请核对课程名称、编号和学校后再试。");
      } else {
        setUncertain(true);
        setError("未收到操作确认，请重新核对当前选课和课表。");
      }
    } finally {
      if (!request.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <>
      <div className="sw-panel-heading">
        <div>
          <h2>我的课程</h2>
          <p className="sw-muted">加入课程后，可选择官方上课时间同步到日历。</p>
        </div>
        <button className="sw-button sw-soft sw-small" disabled={locked || !data.data || !!data.error}
          onClick={() => open({ kind: "manual" })}>
          <Plus size={14} />
          手动添加
        </button>
      </div>
      <div className="sw-tabs">
        {[
          ["enrolled", "正在修读"],
          ["popular", "查找课程"],
          ["saved", "已收藏"],
          ["archived", "已归档"],
        ].map(([key, name]) => (
          <button key={key} className={scope === key ? "is-active" : ""} disabled={locked}
            onClick={() => { setScope(key); setQuery(draft.trim()); setError(""); }}>
            {name}
          </button>
        ))}
      </div>
      <form className="sw-course-search" onSubmit={event => {
        event.preventDefault();
        if (locked) return;
        setError("");
        if (draft.trim() === query) data.reload();
        else setQuery(draft.trim());
      }}>
        <label className="sw-calendar-search">
          <Search size={15} />
          <input placeholder="课程名称或编号" aria-label="搜索课程" maxLength={120} disabled={locked}
            value={draft} onChange={event => setDraft(event.target.value)} />
        </label>
        <button className="sw-button sw-small" disabled={locked}>搜索</button>
      </form>
      {!editor && <ErrorNotice message={error || (data.error ? "无法加载课程，请重试。" : "")}
        retry={() => refresh()} retryLabel={uncertain ? "重新核对" : "重试"} />}
      {data.loading || (!data.data && !data.error) ? (
        <Loading />
      ) : !data.data ? null : data.data.courses.length ? (
        data.data.courses.map(course => (
          <article className="sw-course-row" key={course.id}>
            <span className="sw-activity-icon STUDY"><BookOpen size={21} /></span>
            <div className="sw-grow">
              <h3>{course.name}</h3>
              <p>{course.code || "自定义课程"} · {course.semesterLabel} · {course.memberCount} 位同学</p>
              {course.sessions.length > 0 && <small>{courseTimes(course.sessions)}</small>}
              {course.viewer.enrolled && <div>
                <button type="button" className="sw-text-button" disabled={stale}
                  onClick={() => open({ kind: "schedule", course })}>设置课表</button>
              </div>}
            </div>
            <button className={`sw-button sw-small ${course.viewer.enrolled ? "" : "sw-soft"}`}
              disabled={stale || scope === "archived"}
              onClick={() => course.viewer.enrolled ? open({ kind: "leave", course }) : void write({ kind: "join", course })}>
              {course.viewer.enrolled ? "退出课程" : scope === "archived" ? "历史记录" : "加入课程"}
            </button>
          </article>
        ))
      ) : (
        <Empty icon={BookOpen}
          title={scope === "enrolled" && !query ? "课表之外，也可以认识同路的人。" : "没有找到这门课。"}
          action={scope === "enrolled" ? (
            <button className="sw-button sw-soft" disabled={locked} onClick={() => setScope("popular")}>
              查找我的课程
            </button>
          ) : undefined}>
          {scope === "enrolled" && !query
            ? "先添加你正在修读的课程，SideSeat 会记住你的校园日常。"
            : "换个关键词试试，或手动添加尚未收录的课程。"}
        </Empty>
      )}
      {data.data?.nextCursor && <p className="sw-muted">结果较多，请输入更具体的课程名称或编号。</p>}
      {editor && (
        <Modal title={editor.kind === "manual" ? "添加正在修读的课程" : editor.kind === "leave" ? "退出这门课程？" : "设置课表"}
          onClose={dismiss}>
          <ErrorNotice message={error} />
          {uncertain ? <div className="sw-form-actions">
            <button type="button" className="sw-button" onClick={() => refresh()}>重新核对</button>
          </div> : editor.kind === "manual" ? (
            <form onSubmit={event => {
              event.preventDefault();
              const name = manualDraft.name.trim();
              if (name.length < 2) return setError("请输入至少两个字符的课程名称。");
              void write({ kind: "manual", name, code: manualDraft.code.trim() });
            }}>
              <Field label="课程名称">
                <input name="name" minLength={2} maxLength={120} required disabled={busy} value={manualDraft.name}
                  onChange={event => editManual({ ...manualDraft, name: event.target.value })} />
              </Field>
              <Field label="课程编号（选填）">
                <input name="code" maxLength={40} disabled={busy} value={manualDraft.code}
                  onChange={event => editManual({ ...manualDraft, code: event.target.value })} />
              </Field>
              <p className="sw-muted">课程会添加到你的当前学校与学期。手动添加需要完成学生认证。</p>
              <div className="sw-form-actions">
                {conflictQuery && <button type="button" className="sw-button" disabled={busy} onClick={() => {
                  setScope("popular");
                  setQuery(conflictQuery);
                  setDraft(conflictQuery);
                  setConflictQuery("");
                  setEditor(null);
                  setError("");
                  data.reload();
                }}>查看已有课程</button>}
                <button className="sw-button sw-primary" disabled={busy}>添加并加入</button>
              </div>
            </form>
          ) : editor.kind === "leave" ? <>
              <p className="sw-muted">{editor.course.name} 将从当前修读课程中移除，相应课程安排也会更新。</p>
              <div className="sw-form-actions">
                <button className="sw-button" disabled={busy} onClick={dismiss}>保留</button>
                <button className="sw-button sw-danger" disabled={busy}
                  onClick={() => void write({ kind: "leave", course: editor.course })}>确认退出</button>
              </div>
          </> : (
            <CourseSchedule course={editor.course} busy={busy} refresh={() => refresh()}
              onApply={variantFingerprint => void write({ kind: "schedule", course: editor.course, variantFingerprint })} />
          )}
        </Modal>
      )}
    </>
  );
}
function LanguageEditor({
  profile,
  close,
  saved,
}: {
  profile: Profile;
  close: () => void;
  saved: () => void;
}) {
  const [rows, setRows] = useState(profile.languages),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Modal title="你愿意用哪些语言交流？" onClose={close}>
      <p className="sw-muted" style={{ marginBottom: 20 }}>
        语言会帮助你遇到聊得来的同行，也会同步到手机端。
      </p>
      {LANGUAGE_TAG_OPTIONS.map((option) => {
        const selected = rows.find((row) => row.tag === option.value);
        return (
          <div className="sw-language-row" key={option.value}>
            <label className="sw-check">
              <input
                type="checkbox"
                checked={!!selected}
                onChange={(event) =>
                  setRows((value) =>
                    event.target.checked
                      ? [
                          ...value,
                          { tag: option.value, proficiency: "CONVERSATIONAL" },
                        ]
                      : value.filter((row) => row.tag !== option.value),
                  )
                }
              />
              {option.label}
            </label>
            {selected ? (
              <select
                aria-label={`${option.label} 熟练程度`}
                value={selected.proficiency}
                onChange={(event) =>
                  setRows((value) =>
                    value.map((row) =>
                      row.tag === option.value
                        ? { ...row, proficiency: event.target.value }
                        : row,
                    ),
                  )
                }
              >
                {LANGUAGE_PROFICIENCY_OPTIONS.map((level) => (
                  <option value={level.value} key={level.value}>
                    {level.label}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        );
      })}
      <ErrorNotice message={error} />
      <div className="sw-form-actions">
        <button className="sw-button" onClick={close}>
          取消
        </button>
        <button
          className="sw-button sw-primary"
          disabled={busy || !rows.length}
          onClick={async () => {
            setBusy(true);
            try {
              await webRequest("/api/v1/me/languages", "PUT", {
                languages: rows,
              });
              saved();
              refreshWebData();
              close();
            } catch (cause) {
              setError(messageOf(cause));
            } finally {
              setBusy(false);
            }
          }}
        >
          保存语言
        </button>
      </div>
    </Modal>
  );
}
const privacyRows = [
  ["hideFromDiscovery", "在发现中隐藏我", "开启后，同学无法在发现和推荐中找到你。"],
  ["hideFromCourseMembers", "在课程成员中隐藏我", "仅从课程成员名单中隐藏你的资料。课程消息仍然可见，课表和匹配规则不变。"],
  ["contactInfoOptIn", "允许展示我填写的联系方式", "只有符合现有权限规则的人可以看到。"],
] as const;
type PrivacyChange = { key: keyof Profile["privacy"]; value: boolean };

// Keep the in-flight change in the signed-in workspace when the user changes
// settings sections. A lost response calls for a read, never another write.
function usePrivacySettings(profile: ReturnType<typeof useWebResource<Profile>>) {
  const user = useWebUser();
  const latest = useRef(profile.data);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<PrivacyChange>();
  const [error, setError] = useState("");
  useLayoutEffect(() => { latest.current = profile.data; }, [profile.data]);
  useLayoutEffect(() => () => pending.current?.abort(), [user.webSessionId]);

  async function change({ key, value }: PrivacyChange, readOnly = false) {
    if (pending.current || (uncertain && !readOnly)) return;
    const original = profile.data;
    if (original?.id !== user.id || !user.webSessionId) return closeStaleWorkspace();
    const request = new AbortController();
    const { signal } = request;
    pending.current = request;
    setBusy(true);
    setError("");

    function show(settings: Partial<Profile["privacy"]>) {
      profile.setData(current => current?.id === user.id
        ? { ...current, privacy: { ...current.privacy, ...settings } } : current);
      setUncertain(undefined);
      profile.reload();
      refreshWebData();
    }

    try {
      if (!readOnly) {
        try {
          const result = await webRequest<Profile>("/api/v1/me/profile", "PATCH", { [key]: value }, signal);
          if (signal.aborted) return;
          if (result?.id && result.id !== user.id) return closeStaleWorkspace();
          // A profile read while this request was in flight may already
          // include a newer change from another device, even on this field.
          if (latest.current === original && result?.id === user.id && result.privacy?.[key] === value) {
            show({ [key]: value });
            return;
          }
        } catch (cause) {
          if (signal.aborted) return;
          if (cause instanceof WebApiError) {
            if (cause.status === 401) throw cause;
            if ([403, 422, 429].includes(cause.status)) {
              setError(messageOf(cause));
              return;
            }
          }
        }
      }
      const before = latest.current?.privacy;
      const current = await webRequest<Profile>("/api/v1/me", "GET", undefined, signal);
      if (signal.aborted) return;
      if (current?.id && current.id !== user.id) return closeStaleWorkspace();
      // Neither snapshot carries a revision. If another read completed in
      // the meantime and disagrees, do not replace it with a late response.
      const visible = latest.current?.privacy;
      if (!current?.id || privacyRows.some(([field]) =>
        typeof current.privacy?.[field] !== "boolean" ||
        (visible !== before && visible?.[field] !== current.privacy[field])
      )) throw new Error();
      show(current.privacy);
      if (current.privacy[key] !== value) setError("已核对最新隐私设置，与刚才的选择不同。请确认后再修改。");
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof WebApiError && cause.status === 401) closeStaleWorkspace();
      setUncertain({ key, value });
      setError("暂时无法确认隐私设置。请联网后重新核对。");
    } finally {
      pending.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  const retry = uncertain && !busy ? () => void change(uncertain, true) : undefined;
  return { busy, error, uncertain, change, retry };
}

function Privacy({ profile, settings }: { profile: Profile; settings: ReturnType<typeof usePrivacySettings> }) {
  const blocks = useWebResource<{
    blocks: {
      blockedId: string;
      nickname: string | null;
      username: string;
      avatarUrl: string | null;
    }[];
  }>("/api/v1/me/blocks", 0);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <>
      <h2 className="sw-section-title">你的边界，由你决定。</h2>
      <p className="sw-muted">
        这些设置与手机端共用，修改后会影响你在 SideSeat 中的可见性。
      </p>
      {privacyRows.map(([key, title, detail]) => (
        <label className="sw-privacy-row" key={key}>
          <span>
            <strong>{title}</strong>
            <small>{detail}</small>
          </span>
          {settings.uncertain?.key === key ? <strong>待核对</strong> : <input
            type="checkbox"
            className="sw-toggle"
            checked={profile.privacy[key]}
            disabled={busy || settings.busy || !!settings.uncertain}
            onChange={(event) => void settings.change({ key, value: event.target.checked })}
          />}
        </label>
      ))}
      <ErrorNotice message={settings.error} retry={busy ? undefined : settings.retry} retryLabel="重新核对隐私设置" />
      <div className="sw-line" />
      <h3 className="sw-section-title">已屏蔽的同学</h3>
      <ErrorNotice message={error} />
      <ErrorNotice message={blocks.error} />
      {blocks.data?.blocks.length ? (
        blocks.data.blocks.map((person) => (
          <div
            className="sw-row"
            style={{ marginBottom: 15 }}
            key={person.blockedId}
          >
            <Avatar
              name={person.nickname || person.username}
              url={person.avatarUrl}
            />
            <strong className="sw-grow">
              {person.nickname || person.username}
            </strong>
            <button
              className="sw-button sw-small"
              disabled={busy || settings.busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await webRequest(
                    `/api/v1/me/blocks/${person.blockedId}`,
                    "DELETE",
                  );
                  blocks.reload();
                } catch (cause) {
                  setError(messageOf(cause));
                } finally {
                  setBusy(false);
                }
              }}
            >
              解除屏蔽
            </button>
          </div>
        ))
      ) : (
        <p className="sw-muted">你还没有屏蔽任何人。</p>
      )}
    </>
  );
}
function AccountMembership() {
  const { data, loading, error, reload } = useWebResource<{
    tier: "FREE" | "PLUS";
    plusExpiresAt: string | null;
    storeKit?: { subscriptionExpiresAt: string | null };
  }>("/api/v1/me/membership", 60_000);
  const isPlus = data?.tier === "PLUS";
  const subscriptionExpiry = data?.storeKit?.subscriptionExpiresAt;
  const expiry = data?.plusExpiresAt;
  const includesGift = isPlus && expiry && (!subscriptionExpiry || Date.parse(expiry) > Date.parse(subscriptionExpiry));
  return (
    <section aria-label="SideSeat 会员">
      <h2 className="sw-section-title">SideSeat 会员</h2>
      {error ? (
        <ErrorNotice message="暂时无法刷新会员状态。" retry={reload} />
      ) : loading ? (
        <Loading />
      ) : data ? (
        <div style={{ display: "grid", justifyItems: "start", gap: 10 }}>
          <div className="sw-row" style={{ flexWrap: "wrap" }} role="status">
            <span className={isPlus ? "sw-label" : "sw-label gray"}>
              {isPlus ? "SideSeat Plus" : "免费版"}
            </span>
            {expiry && (
              <span>
                {isPlus ? "有效至 " : "Plus 已于 "}
                <time dateTime={expiry}>
                  {new Date(expiry).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}
                </time>
                {!isPlus && " 到期"}
              </span>
            )}
          </div>
          {includesGift && <p>有效期已包含赠送权益。</p>}
          <p>
            {isPlus
              ? "在「计划」中打开你已发布且有人确认参加的活动，选择「下周再办」。每周草稿只有你能看到，创建后再分享新链接。"
              : "手动发起计划和回复邀请始终免费。活动发布且有人确认参加后，Plus 可以每周为你准备一份私密草稿。"}
          </p>
          <p className="sw-muted">
            同一个 SideSeat 账号在网页和 iPhone 上共用权益。新购入口在 iPhone 已有人确认参加的计划中，选择「下周再办」。请在 iPhone 的「我 → 会员」查看 Plus、恢复购买或管理订阅。
          </p>
          <Link className="sw-button sw-soft" href="/web/plans">
            我的计划 <ArrowRight size={14} aria-hidden />
          </Link>
        </div>
      ) : null}
    </section>
  );
}

function Account({ language }: { language: Language }) {
  const { t } = useAuthLanguage(language);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [success, setSuccess] = useState(false);
  return (
    <>
      <AccountMembership />
      <div className="sw-line" />
      <RecoveryEmail language={language} />
      <WebPushSettings language={language} />
      <div className="sw-line" />
      <h2 className="sw-section-title">{t("账号与安全", "Account security", "Kontosicherheit")}</h2>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const formElement = event.currentTarget;
          const form = new FormData(formElement);
          setSuccess(false);
          setBusy(true);
          setError("");
          try {
            await webRequest("/api/profile/password", "PATCH", {
              currentPassword: form.get("currentPassword"),
              password: form.get("password"),
              confirmPassword: form.get("confirmPassword"),
            });
            setSuccess(true);
            window.dispatchEvent(new Event("sideseat:push-check"));
            formElement.reset();
          } catch (cause) {
            const code = cause instanceof WebApiError ? cause.code : undefined;
            setError(code === "PASSWORD_CHANGE_CURRENT_INVALID" ? t("当前密码不正确。", "Check your current password.", "Prüfe dein aktuelles Passwort.")
              : code === "PASSWORD_CHANGE_SAME_AS_CURRENT" ? t("请使用不同的新密码。", "Choose a different password.", "Wähle ein anderes Passwort.")
              : code === "PASSWORD_CHANGE_INVALID_REQUEST" ? t("两次新密码需一致且至少 8 位。", "Enter the same new password twice, at least 8 characters.", "Gib zweimal dasselbe neue Passwort mit mindestens 8 Zeichen ein.")
              : t("更新未确认，请核对登录后重试。", "Change not confirmed. Check your sign-in before trying again.", "Änderung nicht bestätigt. Prüfe vor einem neuen Versuch deine Anmeldung."));
          } finally {
            setBusy(false);
          }
        }}
      >
        <PasswordField
          language={language} label={t("当前密码", "Current password", "Aktuelles Passwort")}
          name="currentPassword"
          autoComplete="current-password"
          required
        />
        <div className="sw-form-row">
          <PasswordField
            language={language} label={t("新密码", "New password", "Neues Passwort")}
            name="password"
            autoComplete="new-password"
            required
            minLength={8}
          />
          <PasswordField
            language={language} label={t("再次输入新密码", "Confirm new password", "Neues Passwort wiederholen")}
            name="confirmPassword"
            autoComplete="new-password"
            required
            minLength={8}
          />
        </div>
        <button className="sw-button sw-soft" disabled={busy}>
          <LockKeyhole size={14} />
          {t("更新密码", "Change password", "Passwort ändern")}
        </button>
      </form>
      <ErrorNotice message={error} />
      {success ? <p className="sw-save-status">{t("密码已更新。", "Password changed.", "Passwort geändert.")}</p> : null}
      <AccountLogout language={language} />
    </>
  );
}
function Feedback() {
  const [retries] = useState(() => new FormRetries());
  const sending = useRef(false);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false);
  return (
    <>
      <h2 className="sw-section-title">让下一次体验，更好一点。</h2>
      <p className="sw-muted" style={{ marginBottom: 22 }}>
        只有你和获授权的支持人员能看到这段对话。请勿填写密码、验证码、付款信息或私人链接。
      </p>
      {done ? (
        <div className="sw-banner">
          <Check size={20} />
          反馈已提交，感谢你帮助 SideSeat 变得更好。
          <button type="button" className="sw-text-button" onClick={() => {
            setDone(false);
          }}>再写一条</button>
        </div>
      ) : (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (sending.current) return;
            const form = new FormData(event.currentTarget);
            const payload = {
              topic: form.get("topic"),
              title: String(form.get("title") ?? "").trim().normalize("NFC"),
              message: String(form.get("message") ?? "").trim().normalize("NFC"),
            };
            const key = retries.key(JSON.stringify(payload));
            if (!key) {
              setError("重试期限已过，请先在手机中查看这条反馈是否已提交。");
              return;
            }
            sending.current = true;
            setBusy(true);
            setError("");
            try {
              await webRequest("/api/v1/feedback", "POST", payload, undefined, key);
              retries.clear();
              setDone(true);
            } catch (cause) {
              setError(cause instanceof WebApiError
                ? cause.status === 401 ? "登录已变更，请刷新页面并确认账号后再提交。" : messageOf(cause)
                : "未收到提交确认，内容已保留。请检查网络后重试。");
            } finally {
              sending.current = false;
              setBusy(false);
            }
          }}
        >
          <Field label="反馈类型">
            <select name="topic" disabled={busy}>
              <option value="idea">有个新想法</option>
              <option value="bug">遇到了问题</option>
              <option value="other">其他</option>
            </select>
          </Field>
          <Field label="用一句话概括">
            <input name="title" minLength={3} maxLength={120} required disabled={busy} />
          </Field>
          <Field label="再详细说说">
            <textarea name="message" minLength={10} maxLength={4000} required disabled={busy} />
          </Field>
          <ErrorNotice message={error} />
          <button className="sw-button sw-primary" disabled={busy}>
            提交反馈
            <ArrowRight size={15} />
          </button>
        </form>
      )}
    </>
  );
}
type AvatarCheck = { owner: string; signature: string; missingReceipt: boolean };
function ProfileForm({
  profile,
  saved,
  avatarRetries,
  avatarCheck,
  setAvatarCheck,
  updateAvatar,
}: {
  profile: Profile;
  saved: () => void;
  avatarRetries: FormRetries;
  avatarCheck?: AvatarCheck;
  setAvatarCheck: (check?: AvatarCheck) => void;
  updateAvatar: (owner: string, url: string | null) => void;
}) {
  const router = useRouter();
  const user = useWebUser();
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [languages, setLanguages] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);
  const [avatarStatus, setAvatarStatus] = useState<{ error?: string; saved?: boolean; resend?: string }>({});
  useLayoutEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, [profile.id, user.webSessionId]);

  async function checkAvatar(check: AvatarCheck, signal: AbortSignal) {
    setAvatarCheck(check);
    try {
      // The visible profile may predate the other device's change. Only a
      // successful read begun after this receipt can authorize a new choice.
      const current = await webRequest<Profile>("/api/v1/me", "GET", undefined, signal);
      if (signal.aborted) return;
      if (!current?.id || (current.avatarUrl !== null && typeof current.avatarUrl !== "string")) return;
      if (current.id !== check.owner) return closeStaleWorkspace();
      updateAvatar(profile.id, current.avatarUrl);
      router.refresh();
      if (!check.missingReceipt) avatarRetries.forget(check.signature);
      setAvatarCheck();
      setAvatarStatus({ error: check.missingReceipt
        ? "未找到头像上传回执。请核对当前头像，如需上传请重新选择图片。"
        : "头像已更改，本次未覆盖。请核对当前头像，如需更换请重新选择图片。",
        resend: check.missingReceipt ? check.signature : undefined });
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof WebApiError && cause.status === 401) closeStaleWorkspace();
    }
  }

  async function upload(selected?: File) {
    if (busy || pending.current || (!selected && !avatarCheck)) return;
    if (user.id !== profile.id || !user.webSessionId) return closeStaleWorkspace();
    setAvatarStatus({});
    setNotice("");
    setError("");
    if (selected && (!selected.size || selected.size > 2 * 1024 * 1024)) {
      setAvatarStatus({ error: "请选择不超过 2 MB 的 JPG、PNG 或 WebP 图片。" });
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setUploading(true);
    try {
      if (avatarCheck) {
        await checkAvatar(avatarCheck, request.signal);
        return;
      }
      if (!selected) return;
      // Different photos often share a filename and size. Retain only the
      // digest and request key, never the selected photo, between retries.
      const digest = await crypto.subtle.digest("SHA-256", await selected.arrayBuffer());
      if (request.signal.aborted) return;
      const signature = profile.id + ":" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      // A lookup can miss an upload still committing. An explicit reselection
      // after checking the profile may write once, with the original key/TTL.
      const known = avatarRetries.known(signature);
      const replayOnly = known && avatarStatus.resend !== signature;
      const key = avatarRetries.key(signature);
      if (!key) {
        saved();
        setAvatarStatus({ error: "重试期限已过。请刷新页面，核对当前头像后再选择图片。" });
        return;
      }
      const form = new FormData();
      form.set("file", selected);
      const response = await apiFetch("/api/v1/me/avatar", {
        method: "POST",
        headers: {
          "Idempotency-Key": key,
          ...(replayOnly ? { "Idempotency-Replay-Only": "true" } : {}),
          "X-SideSeat-Page-Session": user.webSessionId,
          "Accept-Language": "zh-CN",
        },
        signal: request.signal,
        body: form,
      });
      if (request.signal.aborted) return;
      if (response.status === 401) {
        // The workspace check unmounts the form. Finish receiving this
        // response before its abort handler runs, even for an empty 401.
        await response.arrayBuffer().catch(() => undefined);
        if (request.signal.aborted) return;
        closeStaleWorkspace();
        setAvatarStatus({ error: "暂时无法确认登录状态，请核对账号后重试。" });
        return;
      }
      const data = await response.json();
      if (request.signal.aborted) return;
      const missingReceipt = replayOnly && response.status === 404 && data.error?.code === "NOT_FOUND"
        && data.error.retryable === false && data.error.field === "Idempotency-Key";
      if (missingReceipt || (response.status === 409 && data.error?.code === "STATE_CONFLICT")) {
        await checkAvatar({ owner: profile.id, signature, missingReceipt }, request.signal);
        return;
      }
      if (!response.ok || data.data?.profile?.id !== profile.id ||
          typeof data.data?.avatar?.url !== "string" || !data.data.avatar.url || data.data.avatar.url !== data.data.profile.avatarUrl) {
        // A rejected file says nothing about an earlier, uncertain upload.
        const rejected = response.status === 422 && data.error?.code === "INVALID_REQUEST";
        if (!known && rejected) avatarRetries.forget(signature);
        setAvatarStatus({ error: response.status === 422 ? "请选择有效的 JPG、PNG 或 WebP 图片。"
          : response.status === 429 ? "上传次数过多，请稍后重试。"
          : "未收到头像更新确认，请重新选择同一张图片重试。",
          resend: rejected && avatarStatus.resend === signature ? signature : undefined });
        return;
      }
      avatarRetries.forget(signature);
      updateAvatar(profile.id, data.data.avatar.url);
      router.refresh();
      setAvatarStatus({ saved: true });
    } catch {
      if (!request.signal.aborted) setAvatarStatus({ error: "未收到头像更新确认，请重新选择同一张图片重试。" });
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setUploading(false);
      }
    }
  }
  return (
    <>
      <div className="sw-profile-intro">
        <Avatar
          name={profile.displayName}
          url={profile.avatarUrl}
          size="large"
        />
        <div>
          <h2>{profile.displayName}</h2>
          <p>@{profile.username}</p>
        </div>
        <button
          className="sw-button sw-small"
          disabled={busy || uploading || !!avatarCheck}
          onClick={() => file.current?.click()}
        >
          <ImagePlus size={14} />
          {uploading ? (avatarCheck ? "核对中…" : "上传中…") : "更换头像"}
        </button>
        <input
          ref={file}
          type="file"
          hidden
          accept="image/jpeg,image/png,image/webp"
          disabled={busy || uploading || !!avatarCheck}
          onChange={(event) => {
            if (event.target.files?.[0]) void upload(event.target.files[0]);
            event.target.value = "";
          }}
        />
      </div>
      <ErrorNotice message={avatarCheck && !uploading ? "暂时无法刷新当前头像。请重新核对后再选择图片。" : avatarStatus.error}
        retry={avatarCheck && !busy && !uploading ? () => void upload() : undefined}
        retryLabel="重新核对头像" />
      {avatarStatus.saved && <p className="sw-save-status" role="status">头像已更新。</p>}
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || pending.current) return;
          const form = new FormData(event.currentTarget);
          setBusy(true);
          setError("");
          setNotice("");
          setAvatarStatus({});
          try {
            await webRequest("/api/v1/me/profile", "PATCH", {
              nickname: form.get("nickname"),
              bio: form.get("bio"),
              major: form.get("major"),
              semester: Number(form.get("semester")),
              degreeLevel: form.get("degree"),
              wechatHandle: form.get("wechat"),
              whatsappHandle: form.get("whatsapp"),
              telegramHandle: form.get("telegram"),
              instagramHandle: form.get("instagram"),
            });
            saved();
            router.refresh();
            refreshWebData();
            setNotice("资料已保存，手机端也会更新。");
          } catch (cause) {
            setError(messageOf(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="sw-form-row">
          <Field label="大家怎么称呼你？">
            <input
              name="nickname"
              defaultValue={profile.nickname ?? ""}
              minLength={2}
              maxLength={32}
              required
            />
          </Field>
          <Field label="学校">
            <input value={profile.school ?? ""} readOnly />
          </Field>
        </div>
        <Field label="一句话介绍自己">
          <textarea
            name="bio"
            defaultValue={profile.tagline ?? ""}
            maxLength={120}
            placeholder="最近在忙什么？有什么想一起做的事？"
          />
        </Field>
        <div className="sw-form-row">
          <Field label="专业">
            <input
              name="major"
              defaultValue={profile.major ?? ""}
              maxLength={160}
            />
          </Field>
          <Field label="学位">
            <select
              name="degree"
              defaultValue={profile.degreeLevel ?? "BACHELOR"}
            >
              <option value="BACHELOR">本科</option>
              <option value="MASTER">硕士</option>
              <option value="OTHER">其他</option>
            </select>
          </Field>
        </div>
        <Field label="学期">
          <input
            name="semester"
            type="number"
            min={1}
            max={20}
            defaultValue={profile.semester ?? 1}
          />
        </Field>
        <div className="sw-line" />
        <button
          className="sw-setting-link"
          type="button"
          onClick={() => setLanguages(true)}
        >
          <Languages size={19} />
          <div>
            <strong>交流语言</strong>
            <small>
              {profile.languages
                .map(
                  (row) =>
                    LANGUAGE_TAG_OPTIONS.find(
                      (option) => option.value === row.tag,
                    )?.label ?? row.tag,
                )
                .join(" · ") || "添加语言，让聊天更自然"}
            </small>
          </div>
          <ChevronRight size={17} />
        </button>
        <details style={{ marginTop: 18 }}>
          <summary className="sw-muted">
            联系方式（是否展示由隐私设置决定）
          </summary>
          <div className="sw-form-row" style={{ marginTop: 15 }}>
            {[
              ["wechat", "微信", profile.contacts.wechatHandle],
              ["whatsapp", "WhatsApp", profile.contacts.whatsappHandle],
              ["telegram", "Telegram", profile.contacts.telegramHandle],
              ["instagram", "Instagram", profile.contacts.instagramHandle],
            ].map(([name, label, value]) => (
              <Field key={name} label={label!}>
                <input name={name!} defaultValue={value ?? ""} maxLength={80} />
              </Field>
            ))}
          </div>
        </details>
        <ErrorNotice message={error} />
        {notice ? (
          <p className="sw-save-status" role="status">
            {notice}
          </p>
        ) : null}
        <div className="sw-form-actions">
          <button className="sw-button sw-primary" disabled={busy || uploading}>
            {busy ? "保存中…" : "保存资料"}
            <Check size={15} />
          </button>
        </div>
      </form>
      {languages ? (
        <LanguageEditor
          profile={profile}
          close={() => setLanguages(false)}
          saved={saved}
        />
      ) : null}
    </>
  );
}
export function MePage({ language }: { language: Language }) {
  const { t } = useAuthLanguage(language);
  const profile = useWebResource<Profile>("/api/v1/me");
  const privacy = usePrivacySettings(profile);
  // Keep uncertain uploads across settings tabs only within this workspace.
  const [avatarRetries] = useState(() => new FormRetries());
  const [avatarCheck, setAvatarCheck] = useState<AvatarCheck>();
  const section = useSearchParams().get("section");
  const [tab, setTab] = useState(section === "recovery" ? "account" : "profile");
  useEffect(() => {
    if (section === "recovery") setTab("account");
  }, [section]);
  const sections = [
    { key: "profile", name: "个人资料", icon: UserRound },
    { key: "courses", name: "我的课程", icon: BookOpen },
    { key: "verification", name: "学生认证", icon: GraduationCap },
    { key: "privacy", name: "隐私与屏蔽", icon: ShieldCheck },
    { key: "account", name: t("账号与会员", "Account and membership", "Konto und Mitgliedschaft"), icon: LockKeyhole },
    { key: "feedback", name: "帮助与反馈", icon: MessageSquare },
  ];
  return (
    <>
      <PageHeading
        eyebrow="A LITTLE MORE YOU"
        title="在这里，做舒服的自己。"
        description="你的资料、课程与偏好，手机和网页共用。"
      />
      <ErrorNotice message={profile.error} retry={profile.reload} />
      {profile.loading ? (
        <Loading />
      ) : profile.data ? (
        <div className="sw-profile-layout">
          <aside className="sw-profile-sidebar">
            <div className="sw-profile-summary">
              <Avatar
                name={profile.data.displayName}
                url={profile.data.avatarUrl}
                size="large"
              />
              <h2>{profile.data.displayName}</h2>
              <p>
                {profile.data.school} · {profile.data.major || "校园同学"}
              </p>
              <span
                className={`sw-label ${profile.data.verifiedStudent ? "" : "gray"}`}
              >
                <ShieldCheck size={11} />
                {profile.data.verifiedStudent ? "已认证学生" : "待完成学生认证"}
              </span>
            </div>
            <nav aria-label="个人设置">
              {sections.map((section) => (
                <button
                  className={tab === section.key ? "is-active" : ""}
                  key={section.key}
                  onClick={() => setTab(section.key)}
                >
                  <section.icon size={17} />
                  {section.name}
                  <ChevronRight size={13} />
                </button>
              ))}
            </nav>
            <div className="sw-aside-note">
              <Sparkles size={25} />
              <p>
                最好的自我介绍，
                <br />
                是你真心想一起做的事。
              </p>
            </div>
          </aside>
          <section className="sw-panel sw-profile-content">
            {tab === "profile" ? (
              <ProfileForm
                key={profile.data.id}
                profile={profile.data}
                saved={profile.reload}
                avatarRetries={avatarRetries}
                avatarCheck={avatarCheck?.owner === profile.data.id ? avatarCheck : undefined}
                setAvatarCheck={setAvatarCheck}
                updateAvatar={(owner, avatarUrl) => {
                  profile.setData(current => current?.id === owner ? { ...current, avatarUrl } : current);
                  profile.reload();
                }}
              />
            ) : tab === "courses" ? (
              <Courses />
            ) : tab === "verification" ? (
              <>
                <h2 className="sw-section-title">
                  从共同的校园，安心认识彼此。
                </h2>
                <p className="sw-muted" style={{ marginBottom: 25 }}>
                  认证结果和手机端共用，认证后可以发现更多同校的共同意愿。
                </p>
                <LocaleProvider initialLocale="zh-CN">
                  <StudentVerificationForm
                    currentStatus={profile.data.studentVerificationStatus}
                    schoolCode={profile.data.school as "TUM"}
                    schoolShortLabel={profile.data.school}
                  />
                </LocaleProvider>
              </>
            ) : tab === "privacy" ? (
              <Privacy profile={profile.data} settings={privacy} />
            ) : tab === "account" ? (
              <Account language={language} />
            ) : null}
            {/* Changing settings sections must not lose an uncertain submission
                or its retry key. Never persist support text across workspaces. */}
            <div hidden={tab !== "feedback"} key={`feedback:${profile.data.id}`}>
              <Feedback />
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
