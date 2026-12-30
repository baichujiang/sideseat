import { formatInTimeZone } from "date-fns-tz";
import { localMinute, pollBoundaryOptions, pollEndpoint as endpoint } from "./local-time";
import { z } from "zod";

export const weeklyPlanChange = z.object({
  action: z.enum(["ENABLE", "PAUSE", "RESUME", "SKIP", "STOP", "CONFIRM"]),
  occurrenceDate: z.string().date(),
  // A legacy retry can still read a receipt. The service requires a matching
  // snapshot for every state change, including the first enable.
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export type WeeklyPlanChange = z.infer<typeof weeklyPlanChange>;
export type WeeklyPlan = {
  /** Non-authorizing reference for matching a reminder to the owner's list. */
  sourceId: string;
  /** Opaque, owner-specific occurrence identifier. Missing on older servers. */
  weekId?: string;
  /** Older servers may omit this. Clients display those snapshots read-only. */
  revision?: string;
  sourceToken: string;
  title: string;
  location: string | null;
  timeZone: string;
  dates: string[];
  startMinute: number;
  endMinute: number;
  occurrenceDate: string;
  status: "PREVIEW" | "ACTIVE" | "PAUSED" | "STOPPED";
  isPlus: boolean;
  draftReady: boolean;
  skippedLocalDate?: string;
};
export type WeeklyPlanResult = { plan: WeeklyPlan; createdPollToken: string | null };

type Schedule = Pick<WeeklyPlan, "timeZone" | "startMinute" | "endMinute" | "dates"> & {
  planningMode?: string;
  chosenStart?: Date | null;
  chosenEnd?: Date | null;
};

// A fixed plan's original survey window may be much wider than its invitation.
// A new poll can encode one quarter-hour-aligned interval per local date.
export function weeklySchedule(source: Schedule) {
  if (source.planningMode !== "FIXED") return source;
  const { chosenStart, chosenEnd, timeZone } = source;
  if (!chosenStart || !chosenEnd || !(chosenEnd > chosenStart)) return null;
  const start = formatInTimeZone(chosenStart, timeZone, "yyyy-MM-dd'T'HH:mm:ss.SSS");
  const end = formatInTimeZone(chosenEnd, timeZone, "yyyy-MM-dd'T'HH:mm:ss.SSS");
  const date = start.slice(0, 10);
  const minutes = (value: string) => Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16));
  const startMinute = minutes(start);
  const endMinute = end.slice(0, 10) === date ? minutes(end)
    : end === moveDate(date, 1) + "T00:00:00.000" ? 1440 : -1;
  if (!start.endsWith(":00.000") || !end.endsWith(":00.000") ||
    endMinute <= startMinute || startMinute % 15 || endMinute % 15) return null;
  return { ...source, dates: [date], startMinute, endMinute };
}

export class UnsupportedWeeklyTime extends Error {}

const dayMs = 86_400_000;
// Arithmetic on local date keys only. Never offset a UTC meeting instant by 168h.
export function moveDate(date: string, days: number) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
}

export function minuteLabel(minute: number) {
  return [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function preparationStart(day: string, zone: string) {
  // Unlike an activity boundary, a reminder can use the first of two midnights.
  const [midnight] = pollBoundaryOptions(day, 0, zone);
  if (midnight) return midnight;

  // Midnight was skipped. Search UTC for the first instant on or after the
  // target local date, including the case where the entire date was skipped.
  const utc = Date.parse(day);
  let before = utc - dayMs, after = utc + dayMs;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localMinute(middle, zone).slice(0, 10) < day) before = middle;
    else after = middle;
  }
  return new Date(after);
}

/** One weekly timetable per distinct weekday. Skip any week with a missing
 * or repeated boundary. An unambiguous range may still span a clock change. */
export function weeklyWindow(source: Schedule, firstAllowed: string | null, now: Date) {
  const schedule = weeklySchedule(source);
  if (!schedule) throw new UnsupportedWeeklyTime("This time cannot be repeated as a weekly poll. Please create the next plan manually.");
  const { timeZone, startMinute, endMinute } = schedule;
  const first = [...schedule.dates].sort()[0];
  const offsets = [...new Set(schedule.dates.map(date =>
    ((Date.parse(date) - Date.parse(first)) / dayMs) % 7
  ))].sort((a, b) => a - b);
  const today = formatInTimeZone(now, timeZone, "yyyy-MM-dd");
  // A poll can cover a whole month. Keep its weekdays, but make the first
  // follow-up later than the date actually chosen for the original activity.
  const chosen = schedule.chosenStart ? formatInTimeZone(schedule.chosenStart, timeZone, "yyyy-MM-dd") : first;
  const sourceWeek = Math.max(0, Math.floor((Date.parse(chosen) - Date.parse(first)) / (7 * dayMs)));
  // An existing series may have saved a survey weekday before the fixed time was selected.
  const earliest = moveDate(first, 7 * (sourceWeek + 1));
  const requested = firstAllowed && schedule.planningMode === "FIXED"
    ? moveDate(earliest, Math.max(0, Math.ceil((Date.parse(firstAllowed) - Date.parse(earliest)) / (7 * dayMs))) * 7)
    : firstAllowed ?? earliest;
  const weeksMissed = Math.max(0, Math.ceil((Date.parse(today) - Date.parse(requested)) / (7 * dayMs)));
  let occurrenceDate = moveDate(requested, weeksMissed * 7);
  for (let week = 0; week < 3; week++, occurrenceDate = moveDate(occurrenceDate, 7)) {
    const dates = offsets.map(day => moveDate(occurrenceDate, day));
    const startsAt = endpoint(occurrenceDate, startMinute, timeZone);
    if (!startsAt || startsAt <= now) continue;
    if (dates.some(date => !endpoint(date, startMinute, timeZone) || !endpoint(date, endMinute, timeZone))) continue;
    const prepareAt = preparationStart(moveDate(occurrenceDate, -7), timeZone);
    // The series row already points to the valid week after a scheduler run.
    // Reconstruct a skipped local boundary so the reason survives a refresh.
    const previous = moveDate(occurrenceDate, -7);
    const skippedLocalDate = previous >= earliest ? offsets.map(day => moveDate(previous, day))
      .find(date => !endpoint(date, startMinute, timeZone) || !endpoint(date, endMinute, timeZone)) : undefined;
    return { occurrenceDate, dates, startsAt, prepareAt, startMinute, endMinute, ...(skippedLocalDate && { skippedLocalDate }) };
  }
  throw new Error("Unable to find valid local dates in the next three weeks.");
}
