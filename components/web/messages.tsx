"use client";
import { watchDirectRead } from "@/components/chat/direct-read-retry";
import { closeStaleWorkspace } from "@/lib/auth/workspace-change";
import Link from "next/link";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { readMessageWindow, type MessageWindow } from "@/lib/web/direct-history";
import {
  ArrowLeft,
  ArrowRight,
  CalendarPlus,
  ChevronDown,
  ImagePlus,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Pin,
  Search,
  Send,
  Shield,
} from "lucide-react";
import { focusClockGap, ZonedTimeRange, resolveZonedRange, clockWithOffset } from "./poll-local-time";
import { apiFetch } from "@/lib/auth/api-fetch";
import { sharedPlanFromMessage } from "@/lib/web/plan-message";
import {
  browserTimeZone,
  clock,
  localInput,
  messageOf,
  prettyDate,
  refreshWebData,
  useWebResource,
  WebApiError,
  webEnvelope,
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
import { useWebUser } from "./web-shell";
import { GreetingModal, type Opportunity } from "./together";
import { blockNotice, SafetyActions } from "./safety-actions";
import { useDirectPlanWrite } from "./use-direct-plan-write";
import { DirectPlanModal, type DirectPlan } from "./plans";
type Conversation = {
  id: string;
  kind: string;
  displayName: string;
  avatarUrl: string | null;
  unreadCount: number;
  pinned: boolean;
  lastMessage: {
    body: string | null;
    type: string;
    createdAt: string;
    deletedAt: string | null;
  } | null;
};
type ChatMessage = {
  id: string;
  sender: {
    id: string;
    nickname: string | null;
    username: string;
    avatarUrl: string | null;
  };
  type: string;
  body: string | null;
  imageUrl: string | null;
  deletedAt: string | null;
  createdAt: string;
  planRequest: DirectPlan | null;
  location: {
    latitude: number;
    longitude: number;
    name: string | null;
  } | null;
};
type ChatData = {
  connection: {
    id: string;
    displayName: string;
    peer: {
      id: string;
      nickname: string | null;
      username: string;
      avatarUrl: string | null;
    };
  };
  messages: ChatMessage[];
};
function CreateDirectPlan({
  connectionId,
  close,
  done,
}: {
  connectionId: string;
  close: () => void;
  done: () => void;
}) {
  const { busy, error, setError, submit: sendInvitation } = useDirectPlanWrite();
  const [zone] = useState(browserTimeZone);
  const [defaults] = useState(() => {
    const start = new Date(Date.now() + 86400000);
    start.setMinutes(0, 0, 0);
    return { start: localInput(start), end: localInput(new Date(+start + 3600000)) };
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (focusClockGap(event.currentTarget)) return;
    const form = new FormData(event.currentTarget);
    try {
      const range = resolveZonedRange(form, zone);
      if (Date.parse(range.endAt) - Date.parse(range.startAt) < 30 * 60_000) throw new Error("邀约时长至少为 30 分钟，请核对时差。");
      if (Date.parse(range.startAt) <= Date.now()) throw new Error("请把计划开始时间设在将来。");
      const result = await sendInvitation(`/api/v1/connections/${connectionId}/plans`, {
        title: form.get("title"),
        location: form.get("location"),
        message: form.get("message"),
        startTime: range.startAt,
        endTime: range.endAt,
        planType: "CUSTOM",
      });
      if (result !== "saved") return;
      done();
      refreshWebData();
      close();
    } catch (cause) {
      setError(messageOf(cause));
    }
  }
  return (
    <Modal title="从聊天，到见面。" onClose={close}>
      <form onSubmit={(event) => void submit(event)} onChange={() => setError("")}>
        <fieldset disabled={busy} style={{ display: "contents" }}>
          <Field label="一起做什么？">
            <input
              name="title"
              maxLength={120}
              required
              autoFocus
              placeholder="例如：一起复习，下课去吃饭"
            />
          </Field>
          <Field label="在哪里？">
            <input name="location" maxLength={120} />
          </Field>
          <ZonedTimeRange zone={zone} defaults={defaults} />
          <Field label="想说的话">
            <textarea name="message" maxLength={500} />
          </Field>
        </fieldset>
        <p className="sw-muted">
          对方明确接受后，安排才会出现在双方的 SideSeat 日历里。
        </p>
        <ErrorNotice message={error} />
        <div className="sw-form-actions">
          <button className="sw-button" type="button" onClick={close}>
            取消
          </button>
          <button className="sw-button sw-primary" disabled={busy}>
            发送计划邀请
            <Send size={14} />
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function MessagesPage() {
  const viewer = useWebUser();
  const params = useSearchParams();
  const selected = params.get("chat");
  const inbox = useWebResource<{
    conversations: Conversation[];
    messageRequests: Opportunity[];
    plansNeedingYourAction: number;
  }>("/api/v1/inbox", 10000);
  const [query, setQuery] = useState(""),
    [tab, setTab] = useState("chats"),
    [greeting, setGreeting] = useState<Opportunity | null>(null),
    [error] = useState("");
  const conversations = (inbox.data?.conversations ?? []).filter(
    (row) =>
      row.kind === "DIRECT" &&
      row.displayName.toLowerCase().includes(query.toLowerCase()),
  );
  const requests = (inbox.data?.messageRequests ?? []).filter(
    (row) =>
      row.messageRequest?.direction === "INCOMING" &&
      row.messageRequest.status === "PENDING",
  );
  return (
    <>
      <PageHeading
        eyebrow="A CONVERSATION AWAY"
        title="每一声招呼，都可能是个开始。"
        description="和手机端延续同一段对话，也把见面的期待聊成计划。"
      />
      <div className={`sw-messages ${selected ? "has-selection" : ""}`}>
        <aside className="sw-conversation-list">
          <div className="sw-message-list-top">
            <h2>
              你的对话<span>{conversations.length}</span>
            </h2>
            <label className="sw-calendar-search">
              <Search size={15} />
              <input
                aria-label="搜索聊天"
                placeholder="找一段对话…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="sw-tabs">
              <button
                className={tab === "chats" ? "is-active" : ""}
                onClick={() => setTab("chats")}
              >
                聊天
              </button>
              <button
                className={tab === "requests" ? "is-active" : ""}
                onClick={() => setTab("requests")}
              >
                新招呼{requests.length ? <span>{requests.length}</span> : null}
              </button>
            </div>
          </div>
          <ErrorNotice message={error || inbox.error} retry={inbox.reload} />
          {inbox.loading ? (
            <Loading />
          ) : tab === "chats" ? (
            conversations.length ? (
              conversations.map((row) => (
                <Link
                  key={row.id}
                  href={`/web/messages?chat=${row.id}`}
                  className={`sw-conversation ${selected === row.id ? "is-selected" : ""}`}
                >
                  <Avatar name={row.displayName} url={row.avatarUrl} />
                  <div className="sw-grow">
                    <div>
                      <strong>{row.displayName}</strong>
                      <small>
                        {row.lastMessage
                          ? clock(row.lastMessage.createdAt)
                          : ""}
                      </small>
                    </div>
                    <p>
                      {row.pinned ? <Pin size={10} /> : null}
                      {row.lastMessage?.deletedAt
                        ? "消息已撤回"
                        : (row.lastMessage?.body ??
                          (row.lastMessage?.type === "IMAGE"
                            ? "[图片]"
                            : "从一句你好开始"))}
                    </p>
                  </div>
                  {row.unreadCount > 0 ? (
                    <b className="sw-unread">{row.unreadCount}</b>
                  ) : null}
                </Link>
              ))
            ) : (
              <Empty icon={MessageCircle} title="从一句你好开始。">
                去同行页认识同学，对方回复招呼后，对话就会出现在这里。
              </Empty>
            )
          ) : requests.length ? (
            requests.map((row) => (
              <button
                className="sw-conversation"
                key={row.id}
                onClick={() => setGreeting(row)}
              >
                <Avatar name={row.peer.displayName} url={row.peer.avatarUrl} />
                <div className="sw-grow">
                  <strong>{row.peer.displayName}</strong>
                  <p>{row.messageRequest?.body}</p>
                </div>
                <ArrowRight size={15} />
              </button>
            ))
          ) : (
            <Empty icon={MessageCircle} title="暂时没有新招呼。">
              愿下一声你好，来自刚好同路的人。
            </Empty>
          )}
          {inbox.data?.plansNeedingYourAction ? (
            <Link href="/web/plans" className="sw-message-plan-notice">
              <CalendarPlus size={16} />
              {inbox.data.plansNeedingYourAction} 个计划等你回复
              <ArrowRight size={14} />
            </Link>
          ) : null}
        </aside>
        <section className="sw-chat-panel">
          {selected ? (
            <ChatThread
              key={viewer.id + ":" + selected}
              connectionId={selected}
              refreshInbox={inbox.reload}
            />
          ) : (
            <div className="sw-chat-placeholder">
              <span className="sw-chat-art">
                <MessageCircle size={70} strokeWidth={1} />
                <span>hello.</span>
              </span>
              <h2>让文字，成为见面的开场白。</h2>
              <p>选一段对话，接着聊吧。</p>
              <Link href="/web/together" className="sw-text-button">
                去找同路的人
                <ArrowRight size={14} />
              </Link>
            </div>
          )}
        </section>
      </div>
      {greeting ? (
        <GreetingModal
          opportunity={greeting}
          close={() => setGreeting(null)}
          onSaved={inbox.reload}
        />
      ) : null}
    </>
  );
}
type ChatSendAttempt = {
  key: string;
  session: string | null;
  message: { type: "TEXT"; body: string; revision: number } |
    { type: "IMAGE"; file: File; uploadKey: string; url?: string };
};

function renderedChatSession() {
  return document.querySelector("[data-sideseat-session]")?.getAttribute("data-sideseat-session") ?? null;
}

const readUpdateNotice = "请刷新网页以同步已读状态。消息仍可正常收发。";

function ChatThread({
  connectionId,
  refreshInbox,
}: {
  connectionId: string;
  refreshInbox: () => void;
}) {
  const user = useWebUser(),
    router = useRouter();
  const [data, setData] = useState<ChatData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [readError, setReadError] = useState("");
  const needsReadUpdate = readError === readUpdateNotice;
  const [readRetry, setReadRetry] = useState(0);
  const [failedSend, setFailedSend] = useState<{ attempt: ChatSendAttempt; reason: string } | null>(null);
  const activeSend = useRef<AbortController | null>(null);
  const windowRef = useRef<MessageWindow<ChatMessage> | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const followLatest = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const scrollAnchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const draftRevision = useRef(0);
  const [text, setText] = useState(""),
    [error, setError] = useState(""),
    [sending, setSending] = useState(false),
    [plan, setPlan] = useState(false),
    [direct, setDirect] = useState<DirectPlan | null>(null),
    [menu, setMenu] = useState(false),
    [blocking, setBlocking] = useState(false),
    [remark, setRemark] = useState(false),
    [olderAvailable, setOlderAvailable] = useState(true),
    [loadingEarlier, setLoadingEarlier] = useState(false);
  const scroll = useRef<HTMLDivElement>(null),
    file = useRef<HTMLInputElement>(null),
    lastReadID = useRef<string | null>(null);
  const messages = data?.messages ?? [];

  const load = useCallback(async (older = false) => {
    if (older) {
      activeRequest.current?.abort();
      setLoadingEarlier(true);
    } else if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const previous = windowRef.current;
    const path = `/api/v1/connections/${encodeURIComponent(connectionId)}/messages?limit=50&readCursor=message`;
    const fetchPage = async (before?: string) => {
      const result = await webEnvelope<ChatData>(
        path + (before ? "&cursor=" + encodeURIComponent(before) : ""), "GET", undefined, controller.signal,
      );
      return {
        connection: result.data.connection,
        messages: result.data.messages,
        hasMore: !!result.meta?.hasMore,
        revision: result.meta?.realtimeCursor,
      };
    };
    try {
      const page = await fetchPage(older ? previous?.messages[0]?.id : undefined);
      const next = older && previous
        ? { ...page, messages: [...page.messages, ...previous.messages], revision: previous.revision }
        : await readMessageWindow(page, previous, fetchPage);
      if (controller.signal.aborted) return;
      if (older && scroll.current) {
        const node = scroll.current.querySelector<HTMLElement>("[data-chat-row]");
        if (node) scrollAnchor.current = { node, top: node.getBoundingClientRect().top };
      }
      windowRef.current = next;
      setData({ connection: page.connection, messages: next.messages });
      setOlderAvailable(next.hasMore);
      setLoadError("");
    } catch (cause) {
      if (controller.signal.aborted) return;
      // The workspace hides immediately and independently confirms a 401.
      // Keep unsent text until then so a temporary outage is recoverable.
      if (cause instanceof WebApiError && cause.status === 401) return closeStaleWorkspace();
      if (cause instanceof WebApiError && [403, 404].includes(cause.status)) {
        windowRef.current = null;
        setData(null);
        setDirect(null);
        activeSend.current?.abort();
        activeSend.current = null;
        setFailedSend(null);
        setSending(false);
        setText("");
      }
      setLoadError(messageOf(cause));
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        if (older) setLoadingEarlier(false);
      }
    }
  }, [connectionId]);

  useEffect(() => {
    const reload = () => { if (document.visibilityState === "visible") void load(); };
    void load();
    const timer = window.setInterval(reload, 5000);
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", reload);
    window.addEventListener("sideseat:web-refresh", reload);
    return () => {
      activeSend.current?.abort();
      activeSend.current = null;
      activeRequest.current?.abort();
      activeRequest.current = null;
      window.clearInterval(timer);
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", reload);
      window.removeEventListener("sideseat:web-refresh", reload);
    };
  }, [load]);

  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    if (anchor && scroll.current) {
      scroll.current.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top;
      scrollAnchor.current = null;
    } else if (followLatest.current && scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight;
    }
  }, [data?.messages]);
  const chatCovered = plan || direct !== null || remark || blocking;
  const lastMessageID = messages.at(-1)?.id;
  useEffect(() => {
    // Polling an unchanged window must not reset the retry budget. Every
    // attempt rechecks the visible bottom, including after reconnecting.
    const id = lastMessageID;
    if (!id || chatCovered || needsReadUpdate || !atBottom || lastReadID.current === id) return;
    const reader = watchDirectRead(() => {
      const view = scroll.current;
      return !!view?.isConnected && view.clientHeight > 0 &&
        windowRef.current?.messages.at(-1)?.id === id &&
        view.scrollHeight - view.scrollTop - view.clientHeight <= 2;
    }, async signal => {
      try {
        await webRequest(`/api/v1/connections/${connectionId}/read`, "POST", { lastReadMessageId: id }, signal);
      } catch (cause) {
        if (signal.aborted) return "done";
        setReadError(cause instanceof WebApiError && cause.code === "CLIENT_UPDATE_REQUIRED"
          ? readUpdateNotice : "未能同步已读状态，请重试。");
        return cause instanceof WebApiError && cause.status < 500 ? "done" : "retry";
      }
      if (!signal.aborted) {
        lastReadID.current = id;
        setReadError("");
        refreshInbox();
      }
      return "done";
    });
    void reader.check();
    return reader.dispose;
  }, [lastMessageID, connectionId, refreshInbox, atBottom, chatCovered, needsReadUpdate, readRetry]);
  function sendText() {
    const revision = draftRevision.current;
    const previous = failedSend?.attempt;
    if (previous?.message.type === "TEXT" && previous.message.revision === revision) {
      return send(previous);
    }
    return send({ key: crypto.randomUUID(), session: renderedChatSession(),
      message: { type: "TEXT", body: text.trim(), revision } });
  }
  async function send(attempt: ChatSendAttempt) {
    if (activeSend.current) return;
    const controller = new AbortController();
    activeSend.current = controller;
    setSending(true);
    setError("");
    setFailedSend(null);
    const currentSession = () => {
      if (attempt.session !== renderedChatSession()) throw new Error("登录状态已变更，请重新打开对话。");
    };
    let message = attempt.message;
    try {
      currentSession();
      if (message.type === "IMAGE" && !message.url) {
        const form = new FormData();
        form.set("file", message.file);
        const response = await apiFetch(`/api/connections/${connectionId}/chat-images`, {
          method: "POST", headers: { "Idempotency-Key": message.uploadKey },
          body: form, signal: controller.signal,
        });
        const payload = await response.json();
        if (!response.ok || !payload.data?.url)
          throw new Error(typeof payload.error === "string" ? payload.error : "图片上传失败。");
        message = { ...message, url: payload.data.url };
      }
      if (controller.signal.aborted) return;
      currentSession();
      const body = message.type === "TEXT" ? { type: "TEXT", body: message.body }
        : { type: "IMAGE", imageUrl: message.url };
      await webRequest(`/api/v1/connections/${connectionId}/messages`, "POST", body, controller.signal, attempt.key);
      if (controller.signal.aborted) return;
      currentSession();
      if (message.type === "TEXT" && message.revision === draftRevision.current) setText("");
      followLatest.current = true;
      refreshWebData();
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (attempt.session !== renderedChatSession()) setError("登录状态已变更，请重新打开对话。");
      else setFailedSend({ attempt: { ...attempt, message }, reason: messageOf(cause) });
    } finally {
      if (activeSend.current === controller) {
        activeSend.current = null;
        setSending(false);
      }
    }
  }
  return (
    <>
      <header className="sw-chat-header">
        <Link
          href="/web/messages"
          className="sw-chat-back sw-icon-button"
          aria-label="返回聊天列表"
        >
          <ArrowLeft size={19} />
        </Link>
        {data ? (
          <>
            <Avatar
              name={data.connection.displayName}
              url={data.connection.peer.avatarUrl}
            />
            <div className="sw-grow">
              <h2>{data.connection.displayName}</h2>
              <p>和手机端延续同一段对话</p>
            </div>
          </>
        ) : (
          <div className="sw-grow" />
        )}
        <button
          className="sw-icon-button"
          aria-label="发起双人计划"
          onClick={() => setPlan(true)}
        >
          <CalendarPlus size={20} />
        </button>
        <div className="sw-menu-anchor">
          <button
            className="sw-icon-button"
            aria-label="聊天选项"
            onClick={() => setMenu((value) => !value)}
          >
            <MoreHorizontal size={20} />
          </button>
          {menu ? (
            <div className="sw-menu">
              <button
                onClick={async () => {
                  try {
                    await webRequest(
                      `/api/v1/connections/${connectionId}/pin`,
                      "POST",
                    );
                    refreshInbox();
                    setMenu(false);
                  } catch (cause) {
                    setError(messageOf(cause));
                  }
                }}
              >
                <Pin size={14} />
                置顶 / 取消置顶
              </button>
              <button
                onClick={() => {
                  setMenu(false);
                  setRemark(true);
                }}
              >
                编辑联系人备注
              </button>
              <button
                onClick={() => {
                  setMenu(false);
                  setBlocking(true);
                }}
              >
                <Shield size={14} />
                屏蔽对方
              </button>
            </div>
          ) : null}
        </div>
      </header>
      {failedSend ? (
        <ErrorNotice message={failedSend.reason}
          retryLabel={failedSend.attempt.message.type === "IMAGE" ? "重试原图" : "重试原消息"}
          retry={() => void send(failedSend.attempt)} />
      ) : !error && !loadError && needsReadUpdate ? (
        <ErrorNotice message={readUpdateNotice} />
      ) : <ErrorNotice message={error || loadError || readError} retry={() => {
        if (!error && !loadError && readError) setReadRetry(value => value + 1);
        else void load();
      }} />}
      <div className="sw-chat-scroll" ref={scroll} onScroll={event => {
        const view = event.currentTarget;
        const remaining = view.scrollHeight - view.scrollTop - view.clientHeight;
        followLatest.current = remaining < 48;
        setAtBottom(remaining <= 2);
      }}>
        {!data && !loadError ? (
          <Loading />
        ) : !messages.length ? (
          <Empty icon={MessageCircle} title="好久不见，或初次见面。">
            从共同想做的事，接着聊下去。
          </Empty>
        ) : (
          <>
            {olderAvailable ? (
              <button
                className="sw-load-earlier"
                disabled={loadingEarlier}
                onClick={() => void load(true)}
              >
                {loadingEarlier ? "加载中…" : "查看更早的消息"}
                <ChevronDown size={12} />
              </button>
            ) : null}
            {messages.map((message, index) => {
              const own = message.sender.id === user.id;
              const newDay =
                index === 0 ||
                new Date(messages[index - 1].createdAt).toDateString() !==
                  new Date(message.createdAt).toDateString();
              return (
                <div key={message.id} data-chat-row>
                  {newDay ? (
                    <div className="sw-chat-day">
                      {prettyDate(message.createdAt)}
                    </div>
                  ) : null}
                  <div className={`sw-chat-message ${own ? "is-own" : ""}`}>
                    {!own ? (
                      <Avatar
                        name={
                          message.sender.nickname || message.sender.username
                        }
                        url={message.sender.avatarUrl}
                        size="small"
                      />
                    ) : null}
                    <div>
                      <div
                        className={`sw-bubble ${message.planRequest ? "sw-plan-bubble" : ""}`}
                      >
                        {message.deletedAt ? (
                          <span className="sw-muted">这条消息已撤回</span>
                        ) : message.planRequest ? (
                          <button
                            className="sw-chat-plan"
                            onClick={() => setDirect(message.planRequest)}
                          >
                            <CalendarPlus size={25} />
                            <strong>{message.planRequest.title}</strong>
                            <span>
                              {prettyDate(message.planRequest.startTime)}{" "}
                              {clockWithOffset(message.planRequest.startTime, browserTimeZone())}
                            </span>
                            <small>
                              查看计划与回复
                              <ArrowRight size={12} />
                            </small>
                          </button>
                        ) : message.imageUrl ? (
                          <a
                            href={message.imageUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <Image
                              unoptimized
                              width={300}
                              height={240}
                              className="sw-chat-image"
                              src={message.imageUrl}
                              alt="聊天图片"
                              style={{ width: "auto", height: "auto" }}
                            />
                          </a>
                        ) : message.location ? (
                          <a
                            href={`https://www.google.com/maps?q=${message.location.latitude},${message.location.longitude}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <MapPin size={16} />
                            {message.location.name || "查看位置"}
                          </a>
                        ) : (
                          <ChatText body={message.body} type={message.type} />
                        )}
                      </div>
                      <div className="sw-row">
                        <small className="sw-message-time" style={{ flex: 1 }}>{clock(message.createdAt)}</small>
                        {!own && !message.deletedAt && message.type !== "SYSTEM" ? (
                          <SafetyActions target={{ kind: "message", messageId: message.id, connectionId, reportedUserId: message.sender.id }} />
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
      <form
        className="sw-chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (!sending && text.trim()) void sendText();
        }}
      >
        <div className="sw-chat-tools">
          <button
            className="sw-icon-button"
            type="button"
            aria-label="发送图片"
            disabled={sending}
            onClick={() => file.current?.click()}
          >
            <ImagePlus size={19} />
          </button>
          <button
            className="sw-text-button"
            type="button"
            onClick={() => setPlan(true)}
          >
            <CalendarPlus size={17} />
            约个时间
          </button>
          <input
            ref={file}
            hidden
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              if (event.target.files?.[0]) void send({ key: crypto.randomUUID(), session: renderedChatSession(),
                message: { type: "IMAGE", file: event.target.files[0], uploadKey: crypto.randomUUID() } });
              event.target.value = "";
            }}
          />
        </div>
        <textarea
          aria-label="聊天消息"
          placeholder="从一句话开始…"
          value={text}
          maxLength={500}
          onChange={(event) => { draftRevision.current++; setText(event.target.value); }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              if (text.trim() && !sending)
                void sendText();
            }
          }}
        />
        <div className="sw-chat-compose-bottom">
          <small>Enter 发送 · Shift + Enter 换行</small>
          <button
            className="sw-button sw-primary sw-small"
            disabled={sending || !text.trim()}
          >
            发送
            <Send size={13} />
          </button>
        </div>
      </form>
      {plan ? (
        <CreateDirectPlan
          connectionId={connectionId}
          close={() => setPlan(false)}
          done={() => void load()}
        />
      ) : null}
      {direct ? (
        <DirectPlanModal
          key={direct.id}
          plan={direct}
          close={() => setDirect(null)}
          changed={() => void load()}
        />
      ) : null}
      {remark ? (
        <Modal title="联系人备注" onClose={() => setRemark(false)}>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              try {
                await webRequest(
                  `/api/v1/connections/${connectionId}/contact-remark`,
                  "PATCH",
                  { remark: String(form.get("remark")).trim() || null },
                );
                void load();
                refreshInbox();
                setRemark(false);
              } catch (cause) {
                setError(messageOf(cause));
              }
            }}
          >
            <Field label="备注（只对你可见，留空则清除）">
              <input
                name="remark"
                maxLength={60}
                placeholder="如何称呼这位朋友？"
              />
            </Field>
            <button className="sw-button sw-primary">保存备注</button>
          </form>
        </Modal>
      ) : null}
      {blocking ? (
        <Modal title="屏蔽这位同学？" onClose={() => setBlocking(false)}>
          <p className="sw-muted">
            {blockNotice}
          </p>
          <ErrorNotice message={error} />
          <div className="sw-form-actions">
            <button className="sw-button" onClick={() => setBlocking(false)}>
              取消
            </button>
            <button
              className="sw-button sw-danger"
              onClick={async () => {
                try {
                  await webRequest(
                    `/api/v1/connections/${connectionId}/block`,
                    "POST",
                    {},
                  );
                  refreshInbox();
                  router.replace("/web/messages");
                } catch (cause) {
                  setError(messageOf(cause));
                }
              }}
            >
              确认屏蔽
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
function ChatText({ body, type }: { body: string | null; type: string }) {
  const shared = sharedPlanFromMessage(
    body,
    typeof window === "undefined" ? "" : window.location.host,
  );
  return shared ? (
    <Link className="sw-chat-plan" href={`/web/plans/${shared.token}`}>
      <CalendarPlus size={25} />
      <strong>{shared.title}</strong>
      <small>
        打开同一个计划
        <ArrowRight size={12} />
      </small>
    </Link>
  ) : (
    <p>{body || `[${type === "SYSTEM" ? "系统消息" : "计划相关消息"}]`}</p>
  );
}
