"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatInTimeZone } from "date-fns-tz";
import { focusClockGap, clockWithOffset, RepeatedPollTime, resolvePollTime } from "./poll-local-time";
import {
  ArrowLeft,
  ArrowRight,
  CalendarCheck2,
  CalendarDays,
  Check,
  Copy,
  MapPin,
  Plus,
  Send,
  Users,
} from "lucide-react";
import { AvailabilityEditor } from "@/components/time-polls/availability-editor";
import { ActivityIdeas } from "@/components/time-polls/activity-ideas";
import { PlanSafety } from "@/components/time-polls/plan-safety";
import { SafetyActions } from "./safety-actions";
import { CollaborationOptions, ownCollaborationChoices } from "@/components/time-polls/collaboration-options";
import { choiceDraft, choiceDraftMatches, readChoiceDraft, restoreChoiceDraft, type ChoiceDraft } from "@/lib/time-polls/choice-draft";
import { ActivityCreateEditor } from "./activity-create-editor";
import { WeeklyPlanList, WeeklyPlanEntry } from "./weekly-plan";
import { CollaborativeFinalFields } from "./collaboration-final-fields";
import workspaceStyles from "./collaboration-workspace.module.css";
import type { WeeklyPlan } from "@/lib/time-polls/weekly-plan";
import { invitationAccess, invitationEditorDefaults, type SharedTimePoll } from "@/lib/time-polls/browser-types";
import {
  browserTimeZone,
  clock,
  messageOf,
  prettyDate,
  refreshWebData,
  useWebResource,
  WebApiError,
  webRequest,
} from "@/lib/web/client";
import {
  Avatar,
  Empty,
  ErrorNotice,
  Field,
  Loading,
  Modal,
  PageHeading,
} from "./ui";
import { useDirectPlanWrite } from "./use-direct-plan-write";
import { useWebUser } from "./web-shell";
import type { NativeContactRow } from "@/lib/api/v1/contacts-service";
import { closeStaleWorkspace } from "@/lib/auth/workspace-change";
import { FormRetries } from "@/lib/web/form-retries";
type PollSummary = {
  token: string;
  title: string;
  dates: string[];
  phase: string;
  planningMode: string;
  chosenStart: string | null;
  chosenEnd: string | null;
  respondedCount: number;
  acceptedCount: number;
  invitedCount: number;
  isOwner: boolean;
  myInvitationStatus: string | null;
  organizer: {
    displayName: string;
    avatarUrl: string | null;
  };
  peoplePreview: {
    displayName: string;
    avatarUrl: string | null;
  }[];
};
export type DirectPlan = {
  id: string;
  connectionId: string;
  title: string;
  location: string | null;
  message: string | null;
  status: string;
  startTime: string;
  endTime: string;
  proposer: {
    id: string;
    nickname: string | null;
    username: string;
  };
  receiver: {
    id: string;
    nickname: string | null;
    username: string;
  };
};
type PollDetail = SharedTimePoll & {
  isOwner: boolean;
  shareUrl: string;
  shareRevision?: string;
  sharedWithUserIds?: string[];
  invitees?: {
    id: string;
    displayName: string;
    didRespond: boolean;
    slotIds: number[];
    isMe: boolean;
    selected?: boolean;
  }[];
};
function submittedAvailability(slotIds: readonly number[]) {
  return slotIds.length ? "已提交空闲" : "这些时间都不行";
}

const phaseNames: Record<string, string> = {
  COLLECTING: "收集空闲",
  INVITING: "等待确认",
  CONFIRMED: "已确定",
  CANCELLED: "已取消",
  EXPIRED: "已结束",
  PENDING: "待回复",
  ACCEPTED: "已确定",
  DECLINED: "已婉拒",
  CANCELED: "已取消",
  COUNTERED: "已提议调整",
  COUNTER_PROPOSED: "已提议调整",
  INVALIDATED: "已失效",
};
function InvitationEditor({ inline, title, onClose, children }: { inline: boolean; title: string; onClose: () => void; children: ReactNode }) {
  if (!inline) return <Modal title={title} onClose={onClose}>{children}</Modal>;
  return <section className={workspaceStyles.inlineInvite}>
    <button type="button" className="sw-text-button" onClick={onClose}><ArrowLeft size={15} />返回活动</button>
    <p className="sw-muted">{title}</p>
    {children}
  </section>;
}
export function PlansPage() {
  const search = useSearchParams();
  const router = useRouter();
  const [create, setCreate] = useState(search.get("create") === "1"),
    [tab, setTab] = useState("planning"),
    [direct, setDirect] = useState<DirectPlan | null>(null);
  useEffect(() => {
    if (search.has("sourceId") || search.has("weekId")) setTab("planning");
  }, [search]);
  useEffect(() => {
    const open = () => setCreate(true);
    window.addEventListener("sideseat:create-plan", open);
    return () => window.removeEventListener("sideseat:create-plan", open);
  }, []);
  const polls = useWebResource<{
      polls: PollSummary[];
    }>("/api/v1/time-polls"),
    weekly = useWebResource<{ plans: WeeklyPlan[] }>("/api/v1/me/weekly-plans", 60_000),
    directs = useWebResource<{
      plans: DirectPlan[];
    }>("/api/v1/plans");
  const history = (phase: string, end: string | null) =>
    ["CANCELLED", "CANCELED", "EXPIRED", "DECLINED", "COUNTER_PROPOSED", "INVALIDATED"].includes(phase) ||
    (!!end && Date.parse(end) < Date.now());
  const visible = (phase: string, end: string | null) =>
    tab === "history"
      ? history(phase, end)
      : tab === "confirmed"
        ? !history(phase, end) && ["CONFIRMED", "ACCEPTED"].includes(phase)
        : !history(phase, end) && !["CONFIRMED", "ACCEPTED"].includes(phase);
  const items = (polls.data?.polls ?? []).filter((row) =>
    visible(row.phase, row.chosenEnd),
  );
  const pairs = (directs.data?.plans ?? []).filter((row) =>
    visible(row.status, row.endTime),
  );
  if (create) return <ActivityCreateEditor onCancel={() => {
    setCreate(false);
    if (search.has("create")) {
      const params = new URLSearchParams(search.toString());
      params.delete("create");
      router.replace(params.size ? `/web/plans?${params}` : "/web/plans", { scroll: false });
    }
  }} onCreated={token => { refreshWebData(); router.push(`/web/plans/${encodeURIComponent(token)}?share=1`); }} />;
  return (
    <>
      <PageHeading
        eyebrow="MAKE IT HAPPEN"
        title="把「改天见」，变成有日期的约定。"
        description="和手机端共用每一个计划，从找时间到真正见面。"
      >
        <button
          className="sw-button sw-primary"
          onClick={() => setCreate(true)}
        >
          <Plus size={16} />
          发起计划
        </button>
      </PageHeading>
      {tab === "planning" && (
        <>
          {weekly.error && <ErrorNotice message="每周计划暂时无法刷新。" retry={weekly.reload} />}
          <WeeklyPlanList plans={weekly.data?.plans} sourceId={search.get("sourceId")} weekId={search.get("weekId")}
            onManual={() => setCreate(true)} />
        </>
      )}
      <div className="sw-tabs">
        {[
          ["planning", "筹划中"],
          ["confirmed", "已确定"],
          ["history", "历史计划"],
        ].map(([key, label]) => (
          <button
            key={key}
            className={tab === key ? "is-active" : ""}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <ErrorNotice
        message={polls.error || directs.error}
        retry={() => {
          polls.reload();
          directs.reload();
        }}
      />
      {polls.loading || directs.loading ? (
        <Loading />
      ) : (
        <>
          <div className="sw-plan-grid">
            {items.map((row) => (
              <Link
                href={`/web/plans/${row.token}`}
                key={row.token}
                className="sw-plan-card"
              >
                <div className="sw-plan-card-art">
                  <CalendarCheck2 size={36} strokeWidth={1.25} />
                  <span
                    className={`sw-label ${row.phase === "INVITING" ? "orange" : ""}`}
                  >
                    {phaseNames[row.phase] ?? row.phase}
                  </span>
                </div>
                <div className="sw-plan-card-body">
                  <p className="sw-eyebrow">
                    {row.isOwner ? "我发起的计划" : "朋友的邀请"}
                  </p>
                  <h2>{row.title}</h2>
                  <p className="sw-plan-date">
                    <CalendarDays size={14} />
                    {row.chosenStart
                      ? `${prettyDate(row.chosenStart)} · ${clock(row.chosenStart)}`
                      : `${row.dates[0]?.slice(5)} — ${row.dates.at(-1)?.slice(5)}`}
                  </p>
                  <div className="sw-plan-card-bottom">
                    <div className="sw-row">
                      <Avatar
                        name={row.organizer.displayName}
                        url={row.organizer.avatarUrl}
                        size="small"
                      />
                      <span>{row.organizer.displayName}</span>
                    </div>
                    <span>
                      {row.phase === "COLLECTING"
                        ? `${row.respondedCount} 人已填写`
                        : `${row.acceptedCount} 人已确认`}
                      <ArrowRight size={14} />
                    </span>
                  </div>
                </div>
              </Link>
            ))}
            {pairs.map((row) => (
              <button
                key={row.id}
                className="sw-plan-card"
                onClick={() => setDirect(row)}
              >
                <div className="sw-plan-card-art direct">
                  <Users size={36} strokeWidth={1.25} />
                  <span className="sw-label">
                    {phaseNames[row.status] ?? row.status}
                  </span>
                </div>
                <div className="sw-plan-card-body">
                  <p className="sw-eyebrow">双人计划</p>
                  <h2>{row.title}</h2>
                  <p className="sw-plan-date">
                    <CalendarDays size={14} />
                    {prettyDate(row.startTime)} · {clockWithOffset(row.startTime, browserTimeZone())}
                  </p>
                  <div className="sw-plan-card-bottom">
                    <span>
                      {row.proposer.nickname || row.proposer.username} &{" "}
                      {row.receiver.nickname || row.receiver.username}
                    </span>
                    <ArrowRight size={14} />
                  </div>
                </div>
              </button>
            ))}
          </div>
          {!items.length && !pairs.length && !(tab === "planning" && weekly.data?.plans.length) ? (
            <section className="sw-panel">
              <Empty
                icon={CalendarCheck2}
                title={
                  tab === "confirmed"
                    ? "期待下一次，真的见面。"
                    : tab === "history"
                      ? "一起经历过的，都会留在这里。"
                      : "好想法，值得一个具体的时间。"
                }
                action={
                  tab !== "history" ? (
                    <button
                      className="sw-button sw-primary"
                      onClick={() => setCreate(true)}
                    >
                      <Plus size={15} />
                      发起第一个计划
                    </button>
                  ) : undefined
                }
              >
                发起计划后，分享给朋友，一起找到合适的时间。已确认的安排也会出现在你的手机日历里。
              </Empty>
            </section>
          ) : null}
        </>
      )}
      {direct ? (
        <DirectPlanModal
          key={direct.id}
          plan={direct}
          close={() => setDirect(null)}
          changed={() => {
            directs.reload();
            refreshWebData();
          }}
        />
      ) : null}
    </>
  );
}
export function DirectPlanModal({
  plan: initial,
  close,
  changed,
}: {
  plan: DirectPlan;
  close: () => void;
  changed: () => void;
}) {
  const user = useWebUser();
  const { busy, error, setError, submit } = useDirectPlanWrite();
  const [cancelling, setCancelling] = useState(false);
  const resource = useWebResource<{ plan: DirectPlan }>(`/api/v1/plans/${initial.id}`, 5000);
  const plan = resource.data?.plan ?? initial;
  // A withdrawal must never turn into cancellation of a confirmed meeting.
  const stale = plan.status !== initial.status;
  const disabled = busy || resource.loading || !!resource.error || stale;
  async function respond(action: "accept" | "decline" | "cancel", body: unknown = {}) {
    if (disabled) return;
    if (plan.status === "PENDING" && Date.parse(plan.startTime) <= Date.now()) {
      setError("邀请已过期，请重新约时间。");
      resource.reload();
      return;
    }
    const result = await submit(`/api/v1/plans/${initial.id}/${action}`, body);
    if (result === "saved") {
      changed();
      close();
    } else if (result === "changed") {
      setCancelling(false);
      resource.reload();
      changed();
    }
  }
  return (
    <Modal title={plan.title} onClose={close}>
      <span className="sw-label">{phaseNames[plan.status] ?? plan.status}</span>
      <p className="sw-detail-line">
        <CalendarDays size={17} />
        {prettyDate(plan.startTime)} {clockWithOffset(plan.startTime, browserTimeZone())}–
        {clockWithOffset(plan.endTime, browserTimeZone())}
      </p>
      {plan.location ? (
        <p className="sw-detail-line">
          <MapPin size={17} />
          {plan.location}
        </p>
      ) : null}
      {plan.message ? <p className="sw-quote">{plan.message}</p> : null}
      {cancelling && !stale ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void respond("cancel", {
              expectedStatus: initial.status,
              reasonCode: form.get("reason"),
              note: form.get("note") || null,
            });
          }}
        >
          <div className="sw-line" />
          <p className="sw-muted">
            {plan.status === "PENDING" ? "仅撤回这次邀请，不影响已确定的安排。" : "取消后会通知对方，并更新双方的相关日历安排。"}
          </p>
          <Field label="取消原因">
            <select name="reason" required disabled={disabled}>
              <option value="SCHEDULE_CHANGED">时间安排有变</option>
              <option value="UNWELL">身体不适</option>
              <option value="SAFETY">安全原因</option>
              <option value="OTHER">其他</option>
            </select>
          </Field>
          <Field label="补充说明（选填）">
            <textarea name="note" maxLength={240} disabled={disabled} />
          </Field>
          <div className="sw-form-actions">
            <button
              className="sw-button"
              type="button"
              disabled={disabled}
              onClick={() => { setCancelling(false); setError(""); }}
            >
              保留计划
            </button>
            <button className="sw-button sw-danger" disabled={disabled}>
              确认取消计划
            </button>
          </div>
        </form>
      ) : null}
      {stale ? (
        <p className="sw-muted" role="status">计划状态已变化，请核对最新安排。</p>
      ) : resource.error ? (
        <ErrorNotice message="暂时无法核对计划状态，请重试。" retry={resource.reload} />
      ) : <ErrorNotice message={error} />}
      <div className="sw-form-actions">
        <Link
          className="sw-button"
          href={`/web/messages?chat=${plan.connectionId}`}
        >
          打开聊天
        </Link>
        {!cancelling && !stale &&
        Date.parse(plan.startTime) > Date.now() &&
        (plan.status === "ACCEPTED" ||
          (plan.status === "PENDING" && plan.proposer.id === user.id)) ? (
          <button
            className="sw-button sw-danger"
            disabled={disabled}
            onClick={() => setCancelling(true)}
          >
            {plan.status === "PENDING" ? "撤回邀请" : "取消计划"}
          </button>
        ) : null}
        {!stale && plan.status === "PENDING" && plan.receiver.id === user.id ? (
          <>
            <button
              className="sw-button"
              disabled={disabled}
              onClick={() => void respond("decline")}
            >
              婉拒
            </button>
            <button
              className="sw-button sw-primary"
              disabled={disabled}
              onClick={() => void respond("accept")}
            >
              确认参加
            </button>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
export function PlanDetailPage({ token }: { token: string }) {
  const resource = useWebResource<PollDetail>(
    `/api/v1/time-polls/${encodeURIComponent(token)}`,
    undefined,
    { unavailableMessage: "计划已删除或当前账号无权查看。" },
  );
  return (
    <>
      <Link href="/web/plans" className="sw-text-button">
        <ArrowLeft size={15} />
        返回计划
      </Link>
      <ErrorNotice message={resource.error} retry={resource.reload} />
      {resource.loading ? (
        <Loading />
      ) : resource.data ? (
        <PollWorkspace
          key={token}
          poll={resource.data}
          reload={resource.reload}
        />
      ) : null}
    </>
  );
}
// A reply to this tab must never remove or mark a newer draft in another tab.
function replacePlanDraft(key: string, previous: string, next?: string) {
  try {
    if (localStorage.getItem(key) !== previous) return;
    if (next === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, next);
  } catch {
    // Keep the in-memory draft until the server confirms the submission.
  }
}

const maxShareContacts = 19;

function PlanShareDialog({
  poll, canSend, busy, updated, recentShares, retries, reload, onClose,
}: {
  poll: PollDetail;
  canSend: boolean;
  busy: boolean;
  updated: boolean;
  recentShares: string[];
  retries: FormRetries;
  reload: () => void;
  onClose: (notice?: string, peerIds?: string[]) => void;
}) {
  const contacts = useWebResource<{ contacts: NativeContactRow[] }>(canSend ? "/api/v1/contacts" : null, 0);
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState(updated ? "计划已更新，请重新选择联系人并核对新安排。" : "");
  const [sending, setSending] = useState(false);
  const pending = useRef<AbortController | null>(null);
  // A new plan version mounts a new dialog. An earlier response must never
  // close it, clear its recipient list or announce success for the new version.
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const locked = sending || busy;
  const shared = new Set([...(poll.sharedWithUserIds ?? []), ...recentShares]);
  const rows = contacts.data?.contacts ?? [];
  const selected = rows.filter(row => ids.includes(row.connectionId) && !shared.has(row.peer.id));
  const term = query.trim().toLowerCase();
  const matches = rows.filter(({ peer, remark }) =>
    [remark, peer.nickname, "@" + peer.username].some(text => text?.toLowerCase().includes(term)));
  const atLimit = selected.length >= maxShareContacts;

  // Prune only on an actual roster read. A failed refresh or a search filter
  // is not evidence that someone is no longer a contact.
  useEffect(() => {
    const roster = contacts.data?.contacts;
    if (!roster || sending || !ids.length) return;
    const sent = new Set([...(poll.sharedWithUserIds ?? []), ...recentShares]);
    const remaining = ids.filter(id => roster.some(row => row.connectionId === id && !sent.has(row.peer.id)));
    if (remaining.length !== ids.length) {
      setIds(remaining);
      setError("");
      setNote(ids.every(id => roster.some(row => row.connectionId === id && sent.has(row.peer.id)))
        ? "所选联系人均已分享，无需再次发送。"
        : "已移除已分享或不再可用的联系人，请核对名单。");
    }
  }, [contacts.data, ids, poll.sharedWithUserIds, recentShares, sending]);

  function choose(id: string, checked: boolean) {
    if (pending.current || locked || (checked && atLimit)) return;
    setError("");
    setNote("");
    setIds(checked ? [...ids, id] : ids.filter(value => value !== id));
  }

  async function send() {
    if (!canSend || locked || pending.current || contacts.error || !selected.length ||
      selected.length !== ids.length || selected.length > maxShareContacts) return;
    const body = {
      connectionIds: [...ids].sort(), version: poll.invitationVersion,
      ...(poll.shareRevision ? { expectedShareRevision: poll.shareRevision } : {}),
    };
    const key = retries.key(JSON.stringify([poll.token, body]));
    if (!key) {
      setError("重试期限已过，请刷新页面并核对已分享名单。");
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setSending(true);
    setError("");
    setNote("");
    try {
      // Send the entire selection atomically, including after a lost receipt.
      const result = await webRequest<{ deliveries: { connectionId: string }[] }>(
        `/api/v1/time-polls/${poll.token}/contacts`, "POST", body, request.signal, key,
      );
      if (request.signal.aborted) return;
      retries.clear();
      const sent = result.deliveries.length;
      onClose(sent === 0 ? "所选联系人已收到计划。"
        : sent < ids.length ? `已发送给 ${sent} 人，其余人已收到。`
        : `已发送给 ${sent} 位联系人。`, selected.map(row => row.peer.id));
      refreshWebData();
      reload();
    } catch (cause) {
      if (request.signal.aborted) return;
      if (cause instanceof WebApiError && cause.status === 401) {
        closeStaleWorkspace();
      } else if (cause instanceof WebApiError && [403, 404, 409].includes(cause.status)) {
        contacts.reload();
        reload();
        setError(cause.message.includes("participant list is full") ? "计划剩余名额不足，请减少所选人数。"
          : cause.message.includes("Wait for a reply") ? "有联系人尚未回复消息，请等待回复或调整名单。"
          : cause.status === 409 ? "计划或发送状态已变化，请核对后重试。"
          : "计划或联系人已不可用，请核对最新名单。");
      } else {
        setError("未能确认发送结果，请重试。");
      }
    } finally {
      if (!request.signal.aborted) {
        pending.current = null;
        setSending(false);
      }
    }
  }

  async function copy() {
    if (pending.current || locked) return;
    const request = new AbortController();
    pending.current = request;
    setSending(true);
    try {
      await navigator.clipboard.writeText(poll.shareUrl);
      if (!request.signal.aborted) onClose("计划链接已复制。");
    } catch {
      if (!request.signal.aborted) setError("无法自动复制，请选中链接手动复制。");
    } finally {
      if (!request.signal.aborted) {
        pending.current = null;
        setSending(false);
      }
    }
  }

  return (
    <Modal title="分享计划" onClose={() => { if (!pending.current) onClose(); }}>
      <div className={workspaceStyles.shareSummary}>
        <strong>{poll.title}</strong>
        <p className="sw-muted">
          {[phaseNames[poll.phase], poll.location, poll.chosenStart
            ? formatInTimeZone(poll.chosenStart, poll.timeZone, "yyyy-MM-dd HH:mm") + " · " + poll.timeZone
            : poll.dates.length > 1 ? poll.dates[0] + " 等 " + poll.dates.length + " 天" : poll.dates[0]]
            .filter(Boolean).join(" · ")}
        </p>
      </div>
      {canSend && note && <p role="status" className={workspaceStyles.shareNote}>{note}</p>}
      <Field label="计划链接">
        <input readOnly value={poll.shareUrl} onFocus={event => event.target.select()} />
      </Field>
      <button type="button" className="sw-button sw-primary" disabled={locked} onClick={copy}>
        <Copy size={15} />复制链接
      </button>
      {canSend ? <div className={workspaceStyles.shareContacts}>
        <div className="sw-line" />
        <h3>分享给联系人</h3>
        <ErrorNotice message={contacts.error ? "无法加载联系人，请重试。" : ""} retry={contacts.reload} />
        {contacts.loading ? <Loading /> : contacts.data && <>
          <div className={workspaceStyles.recipientSearch}>
            <input type="search" className="sw-search" aria-label="搜索联系人" placeholder="搜索备注、昵称或 @用户名"
              value={query} disabled={locked} onChange={event => setQuery(event.target.value)} />
            {query && <button type="button" className="sw-text-button"
              disabled={locked} onClick={() => setQuery("")}>清空搜索</button>}
          </div>
          <p role="status" className="sw-muted">已选 {selected.length}/{maxShareContacts}
            {atLimit && " · 最多选择 19 位联系人，请先移除一位。"}
          </p>
          {selected.length > 0 && <div className={workspaceStyles.selectedRecipients} role="group" aria-label="已选联系人">
            {selected.map(({ connectionId, peer }) => <button key={connectionId} disabled={locked}
              type="button" className="sw-text-button" aria-label={`移除 @${peer.username}`}
              onClick={() => choose(connectionId, false)}><span>@{peer.username}</span><span aria-hidden="true">×</span></button>)}
          </div>}
          <div className={workspaceStyles.recipientList}>
            {!matches.length && <p className="sw-muted">{rows.length ? "未找到匹配的联系人" : "暂无可分享的联系人"}</p>}
            {matches.map(({ connectionId, peer, remark }) => {
              const sent = shared.has(peer.id);
              const checked = !sent && ids.includes(connectionId);
              return <label className="sw-check" key={connectionId}>
                <input type="checkbox" checked={checked} disabled={locked || sent || (!checked && atLimit)}
                  onChange={event => choose(connectionId, event.target.checked)} />
                <span className={workspaceStyles.recipientName}>
                  <span>{remark?.trim() || peer.nickname?.trim()}</span>
                  <span className="sw-muted">@{peer.username}</span>
                </span>
                {sent && <span className="sw-label">已分享</span>}
              </label>;
            })}
          </div>
        </>}
      </div> : null}
      <ErrorNotice message={error} />
      {canSend && <div className="sw-form-actions">
        <button type="button" className="sw-button sw-soft" onClick={send}
          disabled={locked || !!contacts.error || !selected.length || selected.length !== ids.length}>
          <Send size={15} />发送计划卡片
        </button>
      </div>}
    </Modal>
  );
}

function PollWorkspace({
  poll,
  reload,
}: {
  poll: PollDetail;
  reload: () => void;
}) {
  const user = useWebUser(),
    router = useRouter();
  const search = useSearchParams();
  const isCollaboration = !!poll.collaboration;
  const shareKey = [poll.invitationVersion, poll.shareRevision].join(":");
  const initialSlots = useRef(poll.slots);
  const draftKey = `sideseat:web:availability:${user.id}:${poll.token}`;
  const [timeEdit, setTimeEdit] = useState<{ ids: number[]; raw: string; pending: boolean } | null>(null);
  const selected = timeEdit?.ids ?? poll.mySlotIds;
  const dirty = timeEdit !== null;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [showFinal, setShowFinal] = useState(false),
    [shareVersion, setShareVersion] = useState<string | null>(poll.isOwner && search.get("share") === "1" ? shareKey : null),
    [confirm, setConfirm] = useState<{
      kind: "cancel" | "delete"; token: string; version: number; phase: string;
    } | null>(null),
    [edit, setEdit] = useState<{ title: string; location: string } | null>(null);
  // Compare each remount to the last displayed plan, even if a title is changed back.
  useEffect(() => {
    if (shareVersion !== null && shareVersion !== shareKey) setShareVersion(shareKey);
  }, [shareVersion, shareKey]);
  useEffect(() => {
    if (search.get("share") !== "1") return;
    const params = new URLSearchParams(search.toString()); params.delete("share");
    router.replace(`/web/plans/${poll.token}${params.size ? "?" + params : ""}`, { scroll: false });
  }, [search, router, poll.token]);
  const choiceKey = `sideseat:web:choices:v1:${user.id}:${poll.token}`;
  const [choiceEdit, setChoiceEdit] = useState<{ draft: ChoiceDraft; raw: string; pending: boolean } | null>(null);
  const options = poll.collaboration?.options ?? [];
  const savedChoices = ownCollaborationChoices(poll);
  const choiceIds = restoreChoiceDraft(options, savedChoices, choiceEdit?.draft ?? null);
  const pendingChoices = choiceDraft(options, choiceIds, savedChoices);
  const choiceDirty = pendingChoices.optionKinds.length > 0;
  const alreadySubmitted = poll.didRespond || (isCollaboration && (poll.preferenceSubmitted || savedChoices.length > 0 || poll.invitations.some(person => person.isMe)));
  useEffect(() => {
    try {
      const raw = localStorage.getItem(choiceKey);
      const value = raw && JSON.parse(raw);
      const draft = readChoiceDraft(value);
      setChoiceEdit(raw && draft ? { draft, raw, pending: value.pending === true } : null);
    } catch { setError("浏览器无法恢复选择草稿，请保持页面打开并手动提交。"); }
  }, [choiceKey]);
  useEffect(() => {
    if (choiceEdit?.pending && alreadySubmitted &&
        choiceDraftMatches(poll.collaboration?.options ?? [], ownCollaborationChoices(poll), choiceEdit.draft)) {
      replacePlanDraft(choiceKey, choiceEdit.raw);
      setChoiceEdit(null);
    }
  }, [choiceEdit, choiceKey, alreadySubmitted, poll]);
  function chooseOptions(ids: string[], source = poll) {
    const draft = choiceDraft(source.collaboration?.options ?? [], ids, ownCollaborationChoices(source));
    const raw = JSON.stringify({ version: 1, ...draft, editId: crypto.randomUUID() });
    setChoiceEdit(draft.optionKinds.length ? { draft, raw, pending: false } : null);
    setNotice("");
    try {
      if (draft.optionKinds.length) localStorage.setItem(choiceKey, raw);
      else if (choiceEdit && localStorage.getItem(choiceKey) === choiceEdit.raw) localStorage.removeItem(choiceKey);
    }
    catch { setError("此浏览器无法保留选择草稿，离开前请手动提交。"); }
  }
  const [openInviteLink, setOpenInviteLink] = useState(true),
    [limitAttendees, setLimitAttendees] = useState(false);
  const [capacity, setCapacity] = useState<string | null>(null);
  const [shareRetries] = useState(() => new FormRetries());
  const [recentShares, setRecentShares] = useState<string[]>([]);
  const [invitees, setInvitees] = useState<string[]>([]);
  const [baseline, setBaseline] = useState<{ version: number; ids: string[] }>({ version: 0, ids: [] });
  const [publishVersion, setPublishVersion] = useState<number | null>(null);
  const [localStart, setLocalStart] = useState(""), [localEnd, setLocalEnd] = useState("");
  const roster = (poll.invitees ?? []).filter(person => !person.isMe && person.selected).map(person => person.id).sort();
  const staleEditor = baseline.version !== poll.invitationVersion || baseline.ids.join(",") !== roster.join(",");
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const value = JSON.parse(raw);
        // The original format was the array alone.
        const ids: unknown = Array.isArray(value) ? value : value?.version === 1 ? value.ids : null;
        if (
          Array.isArray(ids) &&
          ids.every(
            (id) =>
              typeof id === "number" &&
              initialSlots.current.some((slot) => slot.id === id),
          )
        ) {
          setTimeEdit({ ids, raw, pending: value.pending === true });
          if (!value.pending) setNotice("草稿已恢复，尚未提交。");
        }
      }
    } catch {
      setError("浏览器无法读取草稿，请保持页面打开并手动提交。");
    }
  }, [draftKey]); // one account + plan, never shared across accounts
  useEffect(() => {
    if (timeEdit?.pending && poll.didRespond && timeEdit.ids.join() === poll.mySlotIds.join()) {
      replacePlanDraft(draftKey, timeEdit.raw);
      setTimeEdit(null);
    }
  }, [draftKey, timeEdit, poll.mySlotIds, poll.didRespond]);
  function choose(ids: number[]) {
    setNotice("");
    if (!timeEdit?.pending && poll.didRespond && ids.join() === poll.mySlotIds.join()) {
      if (timeEdit) replacePlanDraft(draftKey, timeEdit.raw);
      setTimeEdit(null);
      return;
    }
    const raw = JSON.stringify({ version: 1, ids, editId: crypto.randomUUID() });
    setTimeEdit({ ids, raw, pending: false });
    try {
      localStorage.setItem(draftKey, raw);
    } catch {
      setError("此浏览器无法保留草稿，离开前请手动提交。");
    }
  }
  async function action<T = PollDetail>(
    path: string,
    method: string,
    body?: unknown,
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await webRequest<T>(
        `/api/v1/time-polls/${poll.token}${path}`,
        method,
        body,
      );
      refreshWebData();
      reload();
      return result;
    } catch (cause) {
      if (path === "/cancel" && cause instanceof WebApiError && cause.status === 409) {
        setConfirm(null);
        setError("计划已变化或已经开始，请核对最新安排。");
        reload();
      } else if (path === "/invitation-response" && cause instanceof WebApiError && cause.status === 409) {
        setError("回复或邀请状态已变化，请核对最新安排后再回复。");
        reload();
      } else setError(messageOf(cause));
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    // An interrupted response may still have committed. Mark only what this
    // request sends, so a later server read can resolve that uncertainty.
    const submittedTime = timeEdit && (!isCollaboration || poll.collaboration?.time)
      ? JSON.stringify({ version: 1, ids: selected, pending: true, editId: crypto.randomUUID() }) : null;
    const submittedChoices = choiceEdit && choiceDirty
      ? JSON.stringify({ version: 1, ...pendingChoices, pending: true, editId: crypto.randomUUID() }) : null;
    if (timeEdit && submittedTime) {
      replacePlanDraft(draftKey, timeEdit.raw, submittedTime);
      setTimeEdit({ ids: selected, raw: submittedTime, pending: true });
    }
    if (choiceEdit && submittedChoices) {
      replacePlanDraft(choiceKey, choiceEdit.raw, submittedChoices);
      setChoiceEdit({ draft: pendingChoices, raw: submittedChoices, pending: true });
    }
    const result = isCollaboration
      ? await action("/preferences", "POST", { ...pendingChoices, ...(dirty && poll.collaboration?.time ? { slotIds: selected } : {}) })
      : await action("/response", "PUT", { displayName: poll.myDisplayName || user.nickname || user.username, preserveDisplayName: true, slotIds: selected });
    if (result) {
      if (submittedTime) { replacePlanDraft(draftKey, submittedTime); setTimeEdit(null); }
      if (submittedChoices) { replacePlanDraft(choiceKey, submittedChoices); setChoiceEdit(null); }
      setNotice("");
      if (!isCollaboration && poll.isOwner && !poll.didRespond) setShareVersion(shareKey);
      if (isCollaboration) setNotice("选择已提交。");
    }
  }
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (busy || staleEditor || overLimit) return;
    if (focusClockGap(event.currentTarget)) { setError(""); return; }
    let start: string, end: string;
    try {
      start = resolvePollTime(form, "start", String(form.get("start")), poll.timeZone).toISOString();
      end = resolvePollTime(form, "end", String(form.get("end")), poll.timeZone).toISOString();
      if (end <= start) throw new Error("结束时间需要晚于开始时间。");
    } catch (cause) {
      setError(messageOf(cause));
      return;
    }
    const result = await action("/invitations", "POST", {
      start,
      end,
      attendeeIds: invitees,
      version: baseline.version,
      previousAttendeeIds: baseline.ids,
      linkJoinOpen: openInviteLink,
      ...(isCollaboration ? { arrangement: { title: String(form.get("title") ?? "").trim(), activityType: String(form.get("activityType") ?? "").trim(), location: String(form.get("location") ?? "").trim() } } : {}),
      ...(openInviteLink
        ? { linkParticipantCount: limitAttendees ? Number(form.get("capacity")) : 20 }
        : {}),
    });
    if (result) setShowFinal(false);
  }
  const closed =
    ["CANCELLED", "EXPIRED"].includes(poll.phase) ||
    (poll.phase === "CONFIRMED" &&
      !!poll.chosenStart &&
      Date.parse(poll.chosenStart) <= Date.now());
  const askToRemove = () => setConfirm({
    kind: poll.invitationVersion > 0 ? "cancel" : "delete",
    token: poll.token, version: poll.invitationVersion, phase: poll.phase,
  });
  const changedSincePrompt = confirm !== null && (closed || !poll.isOwner || confirm.token !== poll.token ||
    confirm.phase !== poll.phase || confirm.version !== poll.invitationVersion);
  useEffect(() => {
    if (!changedSincePrompt) return;
    setConfirm(null);
    setError("计划已变化或已经开始，请核对最新安排。");
  }, [changedSincePrompt]);
  const { mine, open: openLink, full, included } = invitationAccess(poll);
  const first = poll.slots.find((slot) => Date.parse(slot.start) > Date.now());
  const firstDayEnd = first && poll.slots.filter((slot) => slot.date === first.date).at(-1)?.end;
  const initialStart = poll.chosenStart ?? first?.start;
  const initialEnd = poll.chosenEnd ?? firstDayEnd;
  const timeLocked = poll.planningMode === "FIXED" && !isCollaboration;
  const canInvite = poll.isOwner && !closed && ["COLLECTING", "INVITING"].includes(poll.phase);
  const minimumAttendees = Math.max(
    2,
    1 + invitees.filter((id) => !poll.invitees?.some((person) => person.id === id && person.isMe)).length,
  );
  const overLimit = openInviteLink && limitAttendees && capacity !== null && Number(capacity) < minimumAttendees;
  return (
    <>
      {(!isCollaboration || !showFinal) ? <div className={isCollaboration ? workspaceStyles.heading : undefined}><PageHeading
        title={poll.title}
        description={[isCollaboration ? null : poll.location, poll.timeZone].filter(Boolean).join(" · ")}
      >
        {poll.isOwner && poll.phase === "CONFIRMED" && poll.invitations.some(person =>
          !person.isMe && person.selected && person.status === "ACCEPTED"
        ) && <WeeklyPlanEntry token={poll.token} />}
        <button className="sw-button" onClick={() => setShareVersion(shareKey)}>
          <Copy size={15} />
          分享计划
        </button>
        {!poll.isOwner && poll.canReportOrganizer ? <SafetyActions target={{ kind: "plan", token: poll.token }} /> : null}
        {poll.isOwner && !closed ? (
          <button
            className={isCollaboration && poll.phase !== "COLLECTING" ? "sw-text-button" : "sw-icon-button"}
            aria-label={isCollaboration && poll.phase !== "COLLECTING" ? "取消计划" : "编辑计划"}
            onClick={() => isCollaboration && poll.phase !== "COLLECTING" ? askToRemove() : setEdit({ title: poll.title, location: poll.location ?? "" })}
          >
            {isCollaboration && poll.phase !== "COLLECTING" ? "取消计划" : "···"}
          </button>
        ) : null}
      </PageHeading></div> : null}
      <div className={"sw-grid sw-poll-layout " + (isCollaboration ? workspaceStyles.workspace : "")} hidden={isCollaboration && showFinal}>
        <section className="sw-panel">
          <div className="sw-panel-heading">
            <div>
              <h2>
                {poll.phase === "COLLECTING"
                  ? "收集空闲时间"
                  : poll.phase === "INVITING"
                    ? "拟定时间，待确认"
                    : poll.phase === "CONFIRMED"
                      ? "这次，我们约好了。"
                      : poll.phase === "CANCELLED"
                        ? "计划已取消"
                        : poll.phase === "EXPIRED"
                          ? "计划已过期"
                          : "计划详情"}
              </h2>
            </div>
            {!poll.chosenStart ? <span className="sw-muted">
              {poll.dates[0]?.slice(5)}{poll.dates.length > 1 ? ` — ${poll.dates.at(-1)?.slice(5)}` : ""}
            </span> : null}
          </div>
          {isCollaboration && poll.phase !== "COLLECTING" ? <dl className={workspaceStyles.arrangement}>
            <div><dt>活动</dt><dd>{poll.collaboration?.activityType || poll.title}</dd></div><div><dt>地点</dt><dd>{poll.location || "地点稍后通知"}</dd></div>
          </dl> : null}
          {poll.chosenStart && poll.chosenEnd ? (
            <div className="sw-confirmed-time">
              <CalendarCheck2 size={30} strokeWidth={1.3} />
              <div>
                <strong>{prettyDate(poll.chosenStart, poll.timeZone)}</strong>
                <p>
                  {clock(poll.chosenStart, poll.timeZone)} —{" "}
                  {formatInTimeZone(poll.chosenStart, poll.timeZone, "yyyy-MM-dd") !== formatInTimeZone(poll.chosenEnd, poll.timeZone, "yyyy-MM-dd") ? prettyDate(poll.chosenEnd, poll.timeZone) + " " : ""}
                  {clock(poll.chosenEnd, poll.timeZone)} · {poll.timeZone}
                </p>
              </div>
            </div>
          ) : null}
          <ErrorNotice message={error} />
          {notice ? (
            <p className="sw-save-status" role="status">
              <Check size={13} />
              {notice}
            </p>
          ) : null}
          {isCollaboration && poll.phase === "COLLECTING" ? <CollaborationOptions poll={poll} selected={choiceIds} onChange={chooseOptions} disabled={busy} language="zh-CN" onSuggest={async (kind, value) => {
            const result = await action("/options", "POST", { kind, value });
            const added = result?.collaboration?.options.find(option => option.kind === kind && option.value === value && option.isMine);
            if (added && result) {
              const latest = restoreChoiceDraft(result.collaboration?.options ?? [], ownCollaborationChoices(result), choiceEdit?.draft ?? null);
              chooseOptions([...latest, added.id], result);
            }
            return !!result;
          }} /> : null}
          {!isCollaboration && poll.activitySelection ? (
            <>
              <ActivityIdeas
                activity={poll.activitySelection}
                canEdit={!closed}
                busy={busy}
                language="zh-CN"
                initiallyExpanded
                onSuggest={async (title, location) => {
                  return !!(await action("/activities", "POST", {
                    title,
                    location,
                  }));
                }}
                onInterest={async (ideaId, interested) => {
                  return !!(await action("/activities/interest", "POST", {
                    ideaId,
                    interested,
                  }));
                }}
              />
              {poll.isOwner && poll.activitySelection.isOpen ? (
                <div className="sw-activity-choices">
                  <h3 className="sw-section-title">选定活动</h3>
                  {poll.activitySelection.ideas.map((idea) => (
                    <button
                      key={idea.id}
                      className="sw-button sw-small"
                      disabled={busy}
                      onClick={() =>
                        void action("/activities/choose", "POST", {
                          ideaId: idea.id,
                        })
                      }
                    >
                      选择「{idea.title}」
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
          {(isCollaboration ? poll.collaboration?.time : poll.planningMode !== "FIXED") && poll.phase === "COLLECTING" ? (
            <>
              <AvailabilityEditor
                poll={poll}
                selected={selected}
                onChange={choose}
                onEditingChange={() => undefined}
                disabled={busy || closed}
                language="zh-CN"
              />
              <div className="sw-poll-submit">
                <p>
                  <strong>{selected.length / 4} 小时</strong>
                  <span>
                    {dirty
                      ? "草稿 · 未提交"
                      : poll.didRespond
                        ? submittedAvailability(poll.mySlotIds)
                        : "未提交"}
                  </span>
                </p>
                <button
                  className={"sw-button " + (isCollaboration && poll.isOwner ? "" : "sw-primary")}
                  disabled={busy || (!dirty && !choiceDirty && alreadySubmitted)}
                  onClick={() => void submit()}
                >
                  {busy
                    ? "提交中…"
                    : !isCollaboration && poll.isOwner && !poll.didRespond
                      ? "提交并分享"
                      : poll.didRespond
                        ? "保存修改"
                        : isCollaboration ? "提交我的选择" : "提交我的空闲"}
                  <Check size={15} />
                </button>
              </div>
            </>
          ) : null}
          {isCollaboration && !poll.collaboration?.time && poll.phase === "COLLECTING" ? <div className="sw-poll-submit"><span className="sw-muted">{choiceDirty ? "选择尚未提交" : "未选择的项目视为未表态"}</span><button className="sw-button" disabled={busy || (!choiceDirty && alreadySubmitted)} onClick={() => void submit()}>提交我的选择</button></div> : null}
          {!poll.isOwner &&
          !closed &&
          ["INVITING", "CONFIRMED"].includes(poll.phase) ? (
            !included ? <p className="sw-muted" role="status">{full ? "当前名额已满，有空位后可再确认。" : "你不在本次邀请名单中。可联系发起人。"}</p> :
            <div className="sw-rsvp">
              <p>
                {mine?.status === "ACCEPTED"
                  ? "你已确认参加。安排将同步到 SideSeat 日历。"
                  : mine?.status === "DECLINED" && openLink ? "已婉拒。开始前如有余位可重新加入。" : "确认参加并由发起人发布后，安排会同步到你的日历。"}
              </p>
              <div className="sw-row">
                <button
                  className="sw-button"
                  disabled={busy || mine?.status === "DECLINED"}
                  onClick={() => {
                    if (openLink && mine?.status === "ACCEPTED" && !window.confirm("取消参加将释放名额。开始前如有余位才能重新加入，确定取消吗？")) return;
                    void action("/invitation-response", "PUT", { status: "DECLINED", version: poll.invitationVersion, expectedReplyRevision: poll.myReplyRevision });
                  }}
                >
                  这次不参加
                </button>
                <button
                  className="sw-button sw-primary"
                  disabled={busy || mine?.status === "ACCEPTED"}
                  onClick={() =>
                    void action("/invitation-response", "PUT", {
                      status: "ACCEPTED",
                      version: poll.invitationVersion,
                      expectedReplyRevision: poll.myReplyRevision,
                    })
                  }
                >
                  {mine?.status === "ACCEPTED" ? "已确认参加" : "确认参加"}
                  <Check size={15} />
                </button>
              </div>
            </div>
          ) : null}
        </section>
        <aside className="sw-stack">
          {isCollaboration ? <details className={workspaceStyles.responses}><summary>参与回复 · {(poll.phase === "COLLECTING" ? poll.invitees ?? [] : poll.invitations).length} 人</summary>{(poll.phase === "COLLECTING" ? poll.invitees ?? [] : poll.invitations).map(person => <div key={person.id} className="sw-participant"><span>{person.displayName}{person.isMe ? "（我）" : ""}</span><small>{"status" in person ? (({ INVITED: "待回复", ACCEPTED: "已确认参加", DECLINED: "已婉拒", SHARED: "未受邀" } as Record<string, string>)[person.status] ?? person.status) : person.didRespond ? submittedAvailability(person.slotIds) : "参与商量"}</small></div>)}</details> : <section className="sw-panel">
            <div className="sw-panel-heading">
              <h2>{poll.phase === "COLLECTING" ? "空闲提交" : "邀请回复"}</h2>
              <Users size={17} color="#9ba58b" />
            </div>
            {(poll.phase === "COLLECTING"
              ? poll.participants
              : poll.invitations
            ).map((person) => (
              <div key={person.id} className="sw-participant">
                <Avatar name={person.displayName} size="small" />
                <span>
                  {person.displayName}
                  {person.isMe ? "（我）" : ""}
                </span>
                <small>
                  {"status" in person
                    ? (({ INVITED: "待回复", ACCEPTED: "已确认参加", DECLINED: "已婉拒", SHARED: "未受邀" } as Record<string, string>)[person.status] ?? person.status)
                    : submittedAvailability(person.slotIds)}
                </small>
              </div>
            ))}
            {!poll.participants.length && poll.phase === "COLLECTING" ? (
              <p className="sw-muted">暂无提交</p>
            ) : null}
          </section>}
          {canInvite ? (
            <section className="sw-panel sw-stack" aria-label="计划操作">
              {poll.needsLinkReview && <p role="status">旧邀请的报名范围需要核对。现有名单和确认保留，暂不接受名单外报名。</p>}
              <button
                className={`sw-button ${poll.phase === "COLLECTING" ? "sw-primary" : ""}`}
                style={{ width: "100%" }}
                disabled={busy || (!isCollaboration && !!poll.activitySelection?.isOpen)}
                onClick={() => {
                  setBaseline({ version: poll.invitationVersion, ids: roster });
                  setInvitees((poll.invitees ?? []).filter(person => !person.isMe &&
                    (poll.phase === "COLLECTING" ? isCollaboration || person.didRespond : person.selected)).map(person => person.id));
                  const invitation = invitationEditorDefaults(poll);
                  setOpenInviteLink(invitation.open);
                  setLimitAttendees(invitation.limit !== null);
                  setCapacity(invitation.limit === null ? null : String(invitation.limit));
                  setLocalStart(initialStart ? formatInTimeZone(initialStart, poll.timeZone, "yyyy-MM-dd'T'HH:mm") : "");
                  setLocalEnd(initialEnd ? formatInTimeZone(initialEnd, poll.timeZone, "yyyy-MM-dd'T'HH:mm") : "");
                  setError("");
                  setShowFinal(true);
                }}
              >
                <CalendarDays size={15} />
                {isCollaboration ? poll.phase === "INVITING" ? "修改最终安排" : "确认最终安排" : poll.activitySelection?.isOpen ? "选定活动后邀请" : poll.phase === "INVITING" ? "修改邀请" : poll.chosenStart ? "设置邀请" : "设置时间与邀请"}
              </button>
              {poll.phase === "INVITING" ? (
                <button
                  className="sw-button sw-primary"
                  style={{ width: "100%" }}
                  disabled={busy}
                  onClick={() => { setError(""); setPublishVersion(poll.invitationVersion); }}
                >
                  <Send size={15} />
                  {isCollaboration ? "确认并发布" : "发布最终计划"}
                </button>
              ) : null}
              {poll.phase === "INVITING" ? <p className="sw-muted">
                仅已确认参加的账号用户会同步日历。
              </p> : null}
            </section>
          ) : null}
          <Link href="/web/calendar" className="sw-banner">
            <CalendarDays size={20} />
            <span>查看日历</span>
            <ArrowRight size={15} />
          </Link>
          {poll.isOwner && poll.supportReference ? <PlanSafety language="zh-CN" reference={poll.supportReference} owner /> : null}
        </aside>
      </div>
      {shareVersion !== null && <PlanShareDialog
        key={`${poll.token}:${shareKey}:${poll.isOwner}:${closed}`}
        poll={poll} busy={busy} updated={shareVersion !== shareKey}
        canSend={poll.isOwner && !closed} retries={shareRetries} recentShares={recentShares}
        reload={reload} onClose={(message, peerIds) => {
          if (peerIds) setRecentShares(previous => [...new Set([...previous, ...peerIds])]);
          if (message) {
            setError("");
            setNotice(message);
          }
          setShareVersion(null);
        }}
      />}
      {publishVersion !== null ? (
        <Modal title="发布前核对安排" onClose={() => { if (!busy) setPublishVersion(null); }}>
          {publishVersion === poll.invitationVersion && poll.phase === "INVITING" && !closed ? <>
            <p>{poll.title} · {poll.location || "地点待定"}</p>
            {poll.chosenStart && poll.chosenEnd && <p>{formatInTimeZone(poll.chosenStart, poll.timeZone, "yyyy-MM-dd HH:mm XXX")} – {formatInTimeZone(poll.chosenEnd, poll.timeZone, "yyyy-MM-dd HH:mm XXX")} · {poll.timeZone}</p>}
            <p>已有 {poll.invitations.filter(p => p.selected && p.status === "ACCEPTED").length} 人确认（含你）。发布会同步已确认账号的日历并通知已确认的同伴。待回复者稍后仍可确认。</p>
            <p>发布后不能直接改期。要修改时间，请先返回。</p>
            <ErrorNotice message={error} />
            <div className="sw-form-actions">
              <button type="button" className="sw-button" disabled={busy} onClick={() => setPublishVersion(null)}>返回检查</button>
              <button type="button" className="sw-button sw-primary" disabled={busy} onClick={async () => {
                if (await action("/publish", "POST", { version: publishVersion })) setPublishVersion(null);
              }}>确认发布计划</button>
            </div>
          </> : <p role="alert">安排已变化，请关闭并重新核对。</p>}
        </Modal>
      ) : null}
      {showFinal ? (
        <InvitationEditor inline={isCollaboration}
          title={isCollaboration ? "确认完整活动安排" : poll.phase === "INVITING" ? "修改邀请" : poll.planningMode === "FIXED" ? "设置邀请" : "设置时间与邀请"}
          onClose={() => setShowFinal(false)}
        >
          <form onSubmit={(event) => void invite(event)}><fieldset disabled={busy} className={workspaceStyles.fieldset}>
            {isCollaboration ? <CollaborativeFinalFields poll={poll} /> : null}
            <p className="sw-muted" style={{ marginBottom: 20 }}>
              {poll.timeZone} · 仅限候选日期 · 15 分钟为单位
            </p>
            {poll.invitationVersion > 0 ? <p className="sw-muted">修改后，参与者需要重新确认。</p> : null}
            <Field label="开始时间">
              <input
                type="datetime-local"
                step={900}
                name="start"
                readOnly={timeLocked}
                required
                value={localStart}
                onChange={event => setLocalStart(event.target.value)}
              />
            </Field>
            <Field label="结束时间">
              <input
                type="datetime-local"
                step={900}
                name="end"
                readOnly={timeLocked}
                required
                value={localEnd}
                onChange={event => setLocalEnd(event.target.value)}
              />
            </Field>
            <RepeatedPollTime name="start" zone={poll.timeZone} local={localStart} locked={timeLocked ? poll.chosenStart : null} />
            <RepeatedPollTime name="end" zone={poll.timeZone} local={localEnd} locked={timeLocked ? poll.chosenEnd : null} />
            {poll.invitees?.length ? <h3 className="sw-section-title">邀请名单</h3> : null}
            {(poll.invitees ?? []).map((person) => (
              <label key={person.id} className="sw-check">
                <input
                  type="checkbox"
                  disabled={person.isMe}
                  checked={person.isMe || invitees.includes(person.id)}
                  onChange={(event) =>
                    setInvitees((ids) =>
                      event.target.checked
                        ? [...ids, person.id]
                        : ids.filter((id) => id !== person.id),
                    )
                  }
                />
                {person.displayName}
                {baseline.version > 0 && !person.isMe && !!person.selected !== invitees.includes(person.id) &&
                  <strong>{invitees.includes(person.id) ? " · 新增邀请" : " · 本次不邀请"}</strong>}
                {person.isMe
                  ? " · 发起人"
                  : person.didRespond
                    ? " · " + submittedAvailability(person.slotIds)
                    : " · 未提交空闲"}
              </label>
            ))}
            <label className="sw-check">
              <input
                type="checkbox"
                checked={openInviteLink}
                onChange={(event) => setOpenInviteLink(event.target.checked)}
              />
              允许通过链接参加
            </label>
            {!openInviteLink && <p className="sw-muted">仅名单内的人可以参加。持链接者仍可查看安排。</p>}
            {staleEditor && <p role="alert">邀请或名单已变化，请关闭后重新打开，核对最新名单。</p>}
            {openInviteLink ? (
              <>
                <p className="sw-muted">系统最多 20 人，可按需设置更小的上限。</p>
                <label className="sw-check">
                  <input
                    type="checkbox"
                    checked={limitAttendees}
                    onChange={(event) => setLimitAttendees(event.target.checked)}
                  />
                  自定人数上限
                </label>
                {limitAttendees ? (
                  <Field
                    label="人数上限（含你）"
                    hint={`至少 ${minimumAttendees} 人`}
                  >
                    <input
                      name="capacity"
                      type="number"
                      min={minimumAttendees}
                      max={20}
                      value={capacity ?? minimumAttendees}
                      onChange={event => setCapacity(event.target.value)}
                      required
                    />
                  </Field>
                ) : null}
              </>
            ) : null}
            {minimumAttendees > 20 ? <ErrorNotice message="最多 20 人（含你）。请先减少邀请名单中的人数。" />
              : overLimit && <ErrorNotice message="人数上限不足。请减少邀请名单中的人数或调整上限（含你）。" />}
            <ErrorNotice message={error} />
            <div className="sw-form-actions">
              <button
                type="button"
                className="sw-button"
                onClick={() => setShowFinal(false)}
              >
                取消
              </button>
              <button className="sw-button sw-primary" disabled={busy || staleEditor || overLimit || minimumAttendees > 20 || (!openInviteLink && invitees.length === 0)}>
                {busy ? "发送中…" : isCollaboration ? poll.phase === "INVITING" ? "更新安排，重新确认" : "确认内容并发送邀请" : poll.phase === "INVITING" ? "重新发送邀请" : "发送邀请"}
                <Send size={15} />
              </button>
            </div>
          </fieldset></form>
        </InvitationEditor>
      ) : null}
      {edit ? (
        <Modal title="编辑计划" onClose={() => setEdit(null)}>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const title = String(data.get("title") ?? "").trim();
              const location = String(data.get("location") ?? "").trim();
              if (!title) { setError("请填写计划名称。"); return; }
              const changes = {
                ...(title !== edit.title ? { title } : {}),
                ...(location !== edit.location ? { location } : {}),
              };
              if (!Object.keys(changes).length || await action("/details", "PATCH", changes)) setEdit(null);
            }}
          >
            <Field label="计划名称">
              <input
                name="title"
                defaultValue={edit.title}
                required
                maxLength={120}
              />
            </Field>
            <Field label="地点（选填）">
              <input
                name="location"
                defaultValue={edit.location}
                maxLength={200}
              />
            </Field>
            <ErrorNotice message={error} />
            <div className="sw-form-actions">
              <button
                className="sw-button sw-danger"
                type="button"
                onClick={() => {
                  setEdit(null);
                  askToRemove();
                }}
              >
                {poll.invitationVersion > 0 ? "取消计划" : "删除计划"}
              </button>
              <button className="sw-button sw-primary" disabled={busy}>
                保存修改
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
      {confirm && !changedSincePrompt ? (
        <Modal
          title={confirm.kind === "cancel" ? "取消计划？" : "删除计划？"}
          onClose={() => setConfirm(null)}
        >
          <p className="sw-muted">
            {confirm.kind === "cancel"
              ? "链接仍可查看取消状态，日历安排将移除。"
              : "计划将被删除，分享链接随即失效。"}
          </p>
          <ErrorNotice message={error} />
          <div className="sw-form-actions">
            <button className="sw-button" onClick={() => setConfirm(null)}>
              保留计划
            </button>
            <button
              className="sw-button sw-danger"
              disabled={busy}
              onClick={async () => {
                const result = await action(
                  confirm.kind === "cancel" ? "/cancel" : "",
                  confirm.kind === "cancel" ? "POST" : "DELETE",
                  confirm.kind === "cancel"
                    ? { version: confirm.version, expectedPhase: confirm.phase }
                    : undefined,
                );
                if (result) router.push("/web/plans");
              }}
            >
              确认{confirm.kind === "cancel" ? "取消" : "删除"}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
