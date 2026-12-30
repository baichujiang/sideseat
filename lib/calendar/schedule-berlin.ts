import type { Weekday } from "@prisma/client";
import { endOfWeek, startOfDay, startOfWeek } from "date-fns";
import { formatInTimeZone, fromZonedTime, toZonedTime } from "date-fns-tz";

/** Home schedule uses German wall time for class recurrence alignment and ICS-friendly dates. */
export const SCHEDULE_DISPLAY_TZ = "Europe/Berlin";

const ISO_DOW_TO_WEEKDAY: Record<number, Weekday> = {
  1: "MON",
  2: "TUE",
  3: "WED",
  4: "THU",
  5: "FRI",
  6: "SAT",
  7: "SUN",
};

/** yyyy-MM-dd in Berlin — used for month dots and day matching. */
export function scheduleDateKeyInBerlin(d: Date): string {
  return formatInTimeZone(d, SCHEDULE_DISPLAY_TZ, "yyyy-MM-dd");
}

/** Enumerate the civil days touched by [start, end), independent of host DST. */
export function* berlinScheduleDays(start: Date, end: Date) {
  if (end <= start) return;
  const day = new Date(scheduleDateKeyInBerlin(start));
  const last = new Date(scheduleDateKeyInBerlin(new Date(end.getTime() - 1)));
  for (; day <= last; day.setUTCDate(day.getUTCDate() + 1)) {
    yield { dateKey: day.toISOString().slice(0, 10), weekday: ISO_DOW_TO_WEEKDAY[day.getUTCDay() || 7] };
  }
}

export function berlinTimeOnDateKey(dateKey: string, minuteOfDay: number): Date {
  if (minuteOfDay >= 24 * 60) {
    const day = new Date(dateKey);
    day.setUTCDate(day.getUTCDate() + 1);
    return fromZonedTime(`${day.toISOString().slice(0, 10)}T00:00:00`, SCHEDULE_DISPLAY_TZ);
  }
  const hours = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const minutes = String(minuteOfDay % 60).padStart(2, "0");
  return fromZonedTime(`${dateKey}T${hours}:${minutes}:00`, SCHEDULE_DISPLAY_TZ);
}

export function berlinClockMinutes(d: Date): number {
  const H = Number(formatInTimeZone(d, SCHEDULE_DISPLAY_TZ, "H"));
  const M = Number(formatInTimeZone(d, SCHEDULE_DISPLAY_TZ, "m"));
  return H * 60 + M;
}

export function berlinWeekdayFromInstant(d: Date): Weekday {
  const i = Number(formatInTimeZone(d, SCHEDULE_DISPLAY_TZ, "i"));
  return ISO_DOW_TO_WEEKDAY[i] ?? "MON";
}

/** Midnight at the start of the Berlin calendar day containing `instant`. */
export function berlinStartOfCalendarDay(instant: Date): Date {
  return startOfDay(toZonedTime(instant, SCHEDULE_DISPLAY_TZ));
}

/** Monday 00:00 in Europe/Berlin for the week containing `instant`. */
export function berlinStartOfWeek(instant: Date): Date {
  const zoned = toZonedTime(instant, SCHEDULE_DISPLAY_TZ);
  return startOfWeek(zoned, { weekStartsOn: 1 });
}

/** Sunday 23:59:59.999 in Europe/Berlin for the week containing `instant`. */
export function berlinEndOfWeek(instant: Date): Date {
  const zoned = toZonedTime(instant, SCHEDULE_DISPLAY_TZ);
  return endOfWeek(zoned, { weekStartsOn: 1 });
}
