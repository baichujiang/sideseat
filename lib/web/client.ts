"use client";
import { closeStaleWorkspace } from "@/lib/auth/workspace-change";
import { bindRenderedWebSession } from "@/lib/auth/rendered-web-session";
import { useCallback, useEffect, useRef, useState } from "react";
export class WebApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public field?: string,
    public retryable?: boolean,
  ) {
    super(message);
  }
}
/** The same versioned API and capability contract used by the native app. */
export async function webEnvelope<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  idempotencyKey?: string,
  options?: { replayOnly?: boolean; courseRevision?: string },
): Promise<{
  data: T;
  meta?: {
    hasMore?: boolean;
    nextCursor?: string;
    realtimeCursor?: string;
  };
}> {
  const headers = new Headers({
    "Accept-Language": "zh-CN",
    "X-SideSeat-Platform": "web",
    "X-SideSeat-Persistent-Intent": "1",
    "X-SideSeat-Flexible-Timing": "1",
    "X-SideSeat-Discovery-Matching": "1",
  });
  bindRenderedWebSession(headers, path, method);
  if (method !== "GET") headers.set("Idempotency-Key", idempotencyKey ?? crypto.randomUUID());
  if (options?.replayOnly) headers.set("Idempotency-Replay-Only", "true");
  if (options?.courseRevision) headers.set("X-Course-Revision", options.courseRevision);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  // Web sessions use the shared HttpOnly cookie; an expired in-memory native JWT
  // must never shadow a valid browser session or sign the user out after 15 min.
  const response = await fetch(path, {
    method,
    headers,
    credentials: "include",
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    cache: "no-store",
  });
  const payload = await response.json();
  if (!response.ok || payload.success === false) {
    const error = payload.error;
    throw new WebApiError(
      typeof error === "string"
        ? error
        : (error?.message ?? "暂时无法完成，请重试。"),
      response.status,
      error?.code,
      error?.field,
      error?.retryable,
    );
  }
  return payload;
}
export async function webRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  idempotencyKey?: string,
  options?: { replayOnly?: boolean; courseRevision?: string },
): Promise<T> {
  return (await webEnvelope<T>(path, method, body, signal, idempotencyKey, options)).data;
}
export function refreshWebData() {
  window.dispatchEvent(new Event("sideseat:web-refresh"));
}
/** Refresh on focus and while visible, so native changes arrive without a reload. */
export function useWebResource<T>(
  path: string | null,
  interval = 15000,
  { unavailableMessage }: { unavailableMessage?: string } = {},
) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!!path);
  const [revision, setRevision] = useState(0);
  const previousPath = useRef<string | null>(null);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!path) {
      setData(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    // Focus, explicit refreshes and polling can overlap. A newer completed
    // read (including a failure) wins. Merely starting one must not starve
    // updates on connections slower than the polling interval.
    let issued = 0, completed = 0;
    const load = async () => {
      const request = ++issued;
      const stale = () => controller.signal.aborted || request < completed;
      try {
        const next = await webRequest<T>(
          path,
          "GET",
          undefined,
          controller.signal,
        );
        if (!stale()) {
          setData(next);
          setError("");
        }
      } catch (cause) {
        if (stale()) return;
        if (cause instanceof WebApiError && cause.status === 401) {
          closeStaleWorkspace();
          return;
        }
        // Only opted-in detail views discard a previously authorized snapshot.
        // A dropped request or a server outage leaves edits and dialogs intact.
        if (unavailableMessage && cause instanceof WebApiError && (cause.status === 403 || cause.status === 404)) {
          setData(null);
          setError(unavailableMessage);
          return;
        }
        setError(cause instanceof Error ? cause.message : "加载失败，请重试。");
      } finally {
        if (!stale()) {
          completed = request;
          setLoading(false);
        }
      }
    };
    if (previousPath.current !== path) {
      setData(null);
      setLoading(true);
    }
    previousPath.current = path;
    setError("");
    void load();
    const visibleLoad = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", visibleLoad);
    window.addEventListener("sideseat:web-refresh", visibleLoad);
    if (interval) timer = setInterval(visibleLoad, interval);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", visibleLoad);
      window.removeEventListener("sideseat:web-refresh", visibleLoad);
    };
  }, [path, revision, interval, unavailableMessage]);
  return { data, setData, error, loading, reload };
}
export const browserTimeZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone;
export function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function localInput(iso: string | Date) {
  const date = new Date(iso);
  return `${dateKey(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
export function prettyDate(iso: string, zone?: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    weekday: "short",
    timeZone: zone,
  }).format(new Date(iso));
}
export function clock(iso: string, zone?: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: zone,
  }).format(new Date(iso));
}
export function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : "操作失败，请重试。";
}
