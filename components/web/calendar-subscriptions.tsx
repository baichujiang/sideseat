"use client";

import { useEffect, useMemo, useState } from "react";
import { formatInTimeZone } from "date-fns-tz";
import { closeStaleWorkspace } from "@/lib/auth/workspace-change";
import { SCHEDULE_DISPLAY_TZ as zone } from "@/lib/calendar/schedule-berlin";
import type { HomeSchedulePayload, HomeStudyEntry } from "@/lib/home/home-schedule-dto";
import { WebApiError, webRequest } from "@/lib/web/client";
import { ErrorNotice, Modal } from "./ui";

type Source = { id: string; icsSubscriptionUrl: string };
type FeedResponse = {
  studyEntries: HomeStudyEntry[];
  failedCategoryIds?: string[];
  truncatedCategoryIds?: string[];
  sources?: Source[];
  sourceChangeDetected?: boolean;
};
export type SubscribedEntry = HomeStudyEntry & { feedSource: string };
type Snapshot = { stamp: string; entries: SubscribedEntry[]; error: string };
const empty: SubscribedEntry[] = [];

function within(row: HomeStudyEntry, from: string, to: string) {
  const start = Date.parse(row.startISO), end = Date.parse(row.endISO);
  return start < end && start < Date.parse(to) && end > Date.parse(from);
}

// Keep only confirmed source identities in this signed-in page's memory.
// An empty successful feed replaces its rows. A failed one can reuse its own
// overlapping rows, never rows of another URL that reused the category ID.
function reconcile(
  previous: SubscribedEntry[], requested: Map<string, string>, data: FeedResponse, from: string, to: string,
) {
  const confirmed = new Map((data.sources ?? []).map(row => [row.id, row.icsSubscriptionUrl]));
  // A truncated feed is a fresh, partial result. Do not mix in older items
  // even when a response also lists this source as failed.
  const truncated = new Set(data.truncatedCategoryIds?.filter(id =>
    requested.has(id) && requested.get(id) === confirmed.get(id)));
  const failed = new Set(data.failedCategoryIds?.filter(id => !truncated.has(id)));
  const changed = data.sourceChangeDetected || requested.size !== confirmed.size ||
    [...requested].some(([id, url]) => confirmed.get(id) !== url);
  const matching = (id: string, url: string) => requested.get(id) === url && confirmed.get(id) === url;
  const rows = new Map<string, SubscribedEntry>();
  for (const row of previous) {
    const id = row.categoryId;
    if (id && failed.has(id) && matching(id, row.feedSource) && within(row, from, to)) rows.set(row.id, row);
  }
  const retained = rows.size;
  for (const row of data.studyEntries) {
    const id = row.categoryId;
    const url = id && requested.get(id);
    if (!id || !url || !matching(id, url) || failed.has(id) || !row.id.startsWith("icsfeed:" + id + ":") ||
        !within(row, from, to)) continue;
    rows.set(row.id, { ...row, feedSource: url });
  }
  const issue = changed ? "日历订阅来源已变更，请刷新后查看。"
    : retained ? "部分订阅更新失败，已保留同一来源上次加载的日程。"
    : failed.size ? "部分订阅加载失败，请稍后重试。" : "";
  const limit = truncated.size ? "部分订阅日程不完整。每个来源最多显示 400 项，请到原日历查看全部日程。" : "";
  return { entries: [...rows.values()], error: [issue, limit].filter(Boolean).join(" ") };
}

export function useCalendarSubscriptions(
  data: (HomeSchedulePayload & { window?: { start: string; end: string } }) | null,
  from: string, to: string, refreshCalendar: () => void,
) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  // A routine refresh of the personal calendar must not re-fetch every
  // external feed. Only the displayed window and source identities matter.
  const currentPage = data && (!data.window || (data.window.start === from && data.window.end === to));
  const categories = currentPage ? data.initialCalendarCategories : [];
  const sources = JSON.stringify(categories.flatMap(row =>
    row.icsSubscriptionUrl ? [[row.id, row.icsSubscriptionUrl]] : []));
  const active = sources !== "[]";
  const stamp = JSON.stringify([from, to, sources, revision]);

  useEffect(() => {
    if (!active) return;
    const refresh = () => { if (!document.hidden) setRevision(n => n + 1); };
    const timer = window.setInterval(refresh, 300_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const requested = new Map(JSON.parse(sources) as [string, string][]);
    const request = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), 15_000);
    let stopped = false;
    async function read() {
      try {
        const query = new URLSearchParams({ windowStart: from, windowEnd: to });
        const response = await webRequest<FeedResponse>(
          "/api/v1/home/schedule/ics-subscriptions?" + query, "GET", undefined, request.signal,
        );
        if (stopped) return;
        if (!Array.isArray(response.studyEntries)) throw new Error("Missing subscription data");
        const matching = reconcile([], requested, response, from, to);
        setSnapshot(previous => ({
          stamp, ...(previous && response.failedCategoryIds?.length
            ? reconcile(previous.entries, requested, response, from, to) : matching),
        }));
      } catch (error) {
        if (stopped) return;
        if (error instanceof WebApiError && error.status === 401) closeStaleWorkspace();
        const unavailable = error instanceof WebApiError && [401, 403, 404].includes(error.status);
        setSnapshot(previous => ({
          stamp, error: "订阅日程加载失败，请检查网络后重试。",
          entries: unavailable ? [] : (previous?.entries ?? []).filter(row =>
            row.categoryId && requested.get(row.categoryId) === row.feedSource && within(row, from, to)),
        }));
      } finally { clearTimeout(timeout); }
    }
    void read();
    return () => {
      stopped = true;
      request.abort();
      clearTimeout(timeout);
    };
  }, [active, sources, stamp, from, to]);

  const entries = useMemo(() => {
    if (!active || !snapshot) return empty;
    const live = new Map(data?.initialCalendarCategories.map(cat => [cat.id, cat]));
    return snapshot.entries.flatMap(row => {
      const cat = row.categoryId && live.get(row.categoryId);
      return cat && cat.icsSubscriptionUrl === row.feedSource && within(row, from, to)
        ? [{ ...row, categoryName: cat.name, categoryColor: cat.color }] : [];
    });
  }, [snapshot, data, from, to, active]);
  // Once a primary read has confirmed removal, switching back to the same
  // URL must not resurrect the removed source if the new fetch fails.
  if (currentPage && snapshot && entries.length !== snapshot.entries.length) {
    setSnapshot({ ...snapshot, entries });
  }
  const loading = active && snapshot?.stamp !== stamp;
  const error = active && !loading ? snapshot?.error : "";
  function retry() {
    refreshCalendar();
    setRevision(n => n + 1);
  }
  const status = !active ? null : loading
    ? <p className="sw-muted" role="status">正在加载订阅日程…</p>
    : error ? <ErrorNotice message={error} retry={retry} retryLabel="重试订阅" />
    : <button className="sw-text-button" type="button" onClick={retry}>刷新订阅</button>;
  return { entries, status, incomplete: loading || !!error };
}

export function SubscriptionDetails({ opened, entries, close }: {
  opened: HomeStudyEntry & { feedSource?: string };
  entries: SubscribedEntry[];
  close: () => void;
}) {
  // Feed IDs include the index in this window. A different event at the
  // same instant can inherit that index after the original is removed.
  const event = entries.find(row => row.id === opened.id && row.feedSource === opened.feedSource &&
    row.categoryId === opened.categoryId && row.startISO === opened.startISO && row.endISO === opened.endISO &&
    row.title === opened.title && row.location === opened.location && row.note === opened.note);
  const time = (value: string) => formatInTimeZone(value, zone, "yyyy-MM-dd HH:mm");
  return <Modal title={event?.title ?? "订阅日程"} onClose={close}>
    {event ? <>
      <p className="sw-muted">{event.categoryName} · 只读订阅，请在原日历中修改。</p>
      <p>{time(event.startISO)} – {time(event.endISO)} · {zone}</p>
      {event.location && <p style={{ overflowWrap: "anywhere" }}>{event.location}</p>}
      {event.note && <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{event.note}</p>}
    </> : <p role="status">这条订阅日程已变更或已失效，请关闭后从日历重新打开。</p>}
  </Modal>;
}
