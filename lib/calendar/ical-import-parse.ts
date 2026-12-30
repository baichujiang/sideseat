import { fromZonedTime } from "date-fns-tz";
import ical, { type ParameterValue, type VEvent } from "node-ical";

import { unfoldIcs } from "@/lib/calendar/ical-shared";
import { SCHEDULE_DISPLAY_TZ } from "@/lib/calendar/schedule-berlin";

export type ParsedIcsEvent = {
  start: Date;
  end: Date;
  allDay: boolean;
  title: string;
  location: string | null;
  note: string | null;
};

function isAllDayEvent(event: VEvent): boolean {
  return event.datetype === "date" || event.start.dateOnly === true;
}

function isCancelled(event: VEvent): boolean {
  // Calendar invitations can be cancelled by METHOD alone.
  return String(event.method).toUpperCase() === "CANCEL" || String(event.status).toUpperCase() === "CANCELLED";
}

function localDateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** node-ical exposes date-only values at process-local midnight; pin that civil day to Berlin. */
function normalizeAllDayBoundary(date: Date): Date {
  return fromZonedTime(`${localDateKey(date)}T00:00:00`, SCHEDULE_DISPLAY_TZ);
}

function nextAllDayBoundary(date: Date): Date {
    const next = new Date(date);
    next.setDate(next.getDate() + 1);
    return normalizeAllDayBoundary(next);
}

function localDayOrdinal(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / (24 * 60 * 60 * 1_000);
}

function allDaySpanDays(event: VEvent): number {
  if (!event.start || !event.end) return 1;
  const span = Math.round(localDayOrdinal(event.end) - localDayOrdinal(event.start));
  return Math.max(1, span);
}

function recurringAllDayEnd(start: Date, event: VEvent): Date {
  const endDate = new Date(start);
  endDate.setDate(endDate.getDate() + allDaySpanDays(event));
  return normalizeAllDayBoundary(endDate);
}

function eventInterval(event: VEvent): { start: Date; end: Date; allDay: boolean } | null {
  if (!event.start) return null;
  const allDay = isAllDayEvent(event);
  const start = allDay ? normalizeAllDayBoundary(event.start) : new Date(event.start);
  const end = event.end
    ? allDay
      ? normalizeAllDayBoundary(event.end)
      : new Date(event.end)
    : allDay
      ? nextAllDayBoundary(event.start)
      : new Date(start.getTime() + 60 * 60 * 1_000);

  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
    return null;
  }
  return { start, end, allDay };
}

// Resolve floating class times before node-ical can interpret them in the
// server's zone. Recurrence keys and exclusions must use the same wall clock.
// Keep explicit zones, UTC, all-day dates and embedded timezone rules intact.
function parseCalendar(raw: string) {
  // node-ical expands \n before decoding literal backslashes, turning a
  // path like C:\\new into a line break. Reserve NUL (not valid iCalendar
  // text) while parsing these fields, then restore it in subscriptionText.
  const unfolded = unfoldIcs(raw).replaceAll("\0", "\uFFFD").replace(
    /^(?:SUMMARY|LOCATION|DESCRIPTION)[;:].*$/gim,
    line => line.replaceAll("\\\\", "\0"),
  );
  if (/^BEGIN:VTIMEZONE$/im.test(unfolded)) return ical.sync.parseICS(unfolded);
  const local = unfolded.replace(
    /^(DTSTART|DTEND|RECURRENCE-ID|EXDATE|RDATE)((?:;VALUE=DATE-TIME)?):(\d{8}T\d{6}(?:,\d{8}T\d{6})*)$/gim,
    "$1$2;TZID=" + SCHEDULE_DISPLAY_TZ + ":$3",
  );
  return ical.sync.parseICS(local);
}

/** Import standalone events. Subscription expansion is handled separately. */
export function parseIcsForImport(raw: string): { events: ParsedIcsEvent[]; skipped: number } {
  const events: ParsedIcsEvent[] = [];
  let skipped = 0;
  let parsed: ReturnType<typeof ical.sync.parseICS>;

  try {
    parsed = parseCalendar(raw);
  } catch {
    return { events, skipped: 1 };
  }

  for (const component of Object.values(parsed)) {
    if (!component || component.type !== "VEVENT") continue;
    const event = component as VEvent;
    if (isCancelled(event) || event.rrule || event.exdate || "rdate" in event) {
      skipped += 1;
      continue;
    }

    const interval = eventInterval(event);
    if (!interval) {
      skipped += 1;
      continue;
    }

    events.push({
      ...interval,
      title: subscriptionText(event.summary, 120) ?? "Imported event",
      location: subscriptionText(event.location, 120),
      note: subscriptionText(event.description, 500),
    });
  }

  return { events, skipped };
}

const MAX_SUBSCRIPTION_EVENTS = 400;
const MAX_DURATION_MS_SUB = 48 * 60 * 60 * 1000;
const MAX_ALL_DAY_DURATION_MS_SUB = (31 * 24 + 2) * 60 * 60 * 1000;

function parameterText(value: ParameterValue | undefined): string | null {
  if (value == null) return null;
  return typeof value === "string" ? value : value.val;
}

function subscriptionText(value: ParameterValue | undefined, maxLength: number): string | null {
  const normalized = parameterText(value)?.replaceAll("\0", "\\").trim();
  if (!normalized) return null;
  const clipped = normalized.slice(0, maxLength);
  return /[\uD800-\uDBFF]$/.test(clipped) ? clipped.slice(0, -1) || null : clipped;
}

/**
 * Parses VEVENTs for read-only subscription display. Recurrence expansion applies
 * RRULE, EXDATE and RECURRENCE-ID overrides while preserving source time zones.
 * Date-only events are normalized to Berlin midnight for the native all-day band.
 */
export function parseIcsForSubscriptionWindow(
  raw: string,
  windowStart: Date,
  windowEnd: Date,
): { events: ParsedIcsEvent[]; skipped: number; truncated?: true } {
  const parsed = parseCalendar(raw);
  const events: ParsedIcsEvent[] = [];
  let skipped = 0;
  let truncated = false;

  components: for (const component of Object.values(parsed)) {
    if (!component || component.type !== "VEVENT") continue;
    const event = component as VEvent;
    if (isCancelled(event)) {
      skipped += 1;
      continue;
    }

    let instances;
    try {
      instances = ical.expandRecurringEvent(event, {
        from: windowStart,
        to: windowEnd,
        includeOverrides: true,
        excludeExdates: true,
        expandOngoing: true,
      });
    } catch {
      skipped += 1;
      continue;
    }

    let accepted = 0;
    for (const instance of instances) {
      if (isCancelled(instance.event)) continue;

      const allDay = instance.isFullDay || instance.start.dateOnly === true;
      const start = allDay ? normalizeAllDayBoundary(instance.start) : new Date(instance.start);
      // node-ical expands recurring date-only DTEND by elapsed milliseconds. Around
      // a process-local DST boundary that can land at 23:00 or 01:00 and change the
      // apparent civil date. Preserve the source event's day span instead.
      const end = allDay
        ? recurringAllDayEnd(instance.start, instance.event)
        : new Date(instance.end);
      const duration = end.getTime() - start.getTime();
      const maximumDuration = allDay ? MAX_ALL_DAY_DURATION_MS_SUB : MAX_DURATION_MS_SUB;
      // node-ical includes both endpoints. Count only entries occupying
      // time inside the displayed window, after Berlin day normalization.
      if (
        !Number.isFinite(start.getTime()) ||
        !Number.isFinite(end.getTime()) ||
        start >= windowEnd ||
        end <= windowStart ||
        duration <= 0 ||
        duration > maximumDuration
      ) {
        continue;
      }

      // Reaching the limit alone does not mean anything was left out.
      if (events.length >= MAX_SUBSCRIPTION_EVENTS) {
        truncated = true;
        break components;
      }
      events.push({
        start,
        end,
        allDay,
        title: subscriptionText(instance.summary, 120) ?? "Calendar event",
        location: subscriptionText(instance.event.location, 120),
        note: subscriptionText(instance.event.description, 500),
      });
      accepted += 1;
    }

    if (accepted === 0) skipped += 1;
  }

  events.sort((a, b) => a.start.getTime() - b.start.getTime());
  return truncated ? { events, skipped, truncated } : { events, skipped };
}
