import { fetchIcsSubscriptionText } from "@/lib/calendar/fetch-ics-subscription";
import { makeIcsFeedStudyEntryId } from "@/lib/calendar/ics-feed-event-id";
import { parseIcsForSubscriptionWindow } from "@/lib/calendar/ical-import-parse";
import type { CalendarRepeatRule } from "@prisma/client";

export type SubscriptionCategoryInput = {
  id: string;
  name: string;
  color: string;
  icsSubscriptionUrl: string | null;
};

export type SubscriptionStudyEntryShape = {
  id: string;
  title: string;
  location: string | null;
  withLabel: string | null;
  note: string | null;
  repeatRule: CalendarRepeatRule;
  repeatUntilISO: string | null;
  eventParticipants: Array<{ userId: string | null; name: string }>;
  startISO: string;
  endISO: string;
  categoryId: string | null;
  categoryColor: string | null;
  categoryName: string | null;
};

type SubscriptionLoadOptions = {
  categories: SubscriptionCategoryInput[];
  windowStart: Date;
  windowEnd: Date;
  /** Return completed feeds when the shared deadline expires. */
  maxWaitMs?: number;
};

export async function loadIcsSubscriptionSchedule(args: SubscriptionLoadOptions) {
  const feeds = args.categories.filter((cat) => cat.icsSubscriptionUrl?.trim());
  const loadFeed = async (cat: SubscriptionCategoryInput) => {
    try {
      const raw = await fetchIcsSubscriptionText(cat.icsSubscriptionUrl!.trim());
      const { events, truncated } = parseIcsForSubscriptionWindow(raw, args.windowStart, args.windowEnd);
      const entries: SubscriptionStudyEntryShape[] = events.map((ev, index) => ({
        id: makeIcsFeedStudyEntryId(cat.id, ev.start.getTime(), index),
        title: ev.title,
        location: ev.location,
        withLabel: null,
        note: ev.note,
        repeatRule: "NONE" as const,
        repeatUntilISO: null,
        eventParticipants: [],
        startISO: ev.start.toISOString(),
        endISO: ev.end.toISOString(),
        categoryId: cat.id,
        categoryColor: cat.color,
        categoryName: cat.name,
      }));
      return { entries, truncated };
    } catch {
      console.warn("ICS subscription could not be refreshed.");
      return null;
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = args.maxWaitMs != null && args.maxWaitMs > 0
    ? new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), args.maxWaitMs);
      })
    : null;
  try {
    // A successful empty feed must remove its events. Only failures and
    // unfinished requests should retain the corresponding cached entries.
    const results = await Promise.all(
      feeds.map((cat) => deadline ? Promise.race([loadFeed(cat), deadline]) : loadFeed(cat)),
    );
    const truncatedCategoryIds = feeds.filter((_, index) => results[index]?.truncated).map((cat) => cat.id);
    return {
      studyEntries: results.flatMap((result) => result?.entries ?? []),
      failedCategoryIds: feeds.filter((_, index) => results[index] === null).map((cat) => cat.id),
      ...(truncatedCategoryIds.length ? { truncatedCategoryIds } : {}),
    };
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

export async function loadIcsSubscriptionStudyEntries(args: SubscriptionLoadOptions) {
  return (await loadIcsSubscriptionSchedule(args)).studyEntries;
}
