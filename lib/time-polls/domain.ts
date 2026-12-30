import { checkPublishedText } from "@/lib/validators/published-text";
import { fromZonedTime } from "date-fns-tz";
import { z } from "zod";
import { localMinute, minuteOffset, pollBoundaryOptions, pollDayStart, type FixedPollInstants } from "./local-time";
export { collectionTimeError } from "./local-time";

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(value + "T12:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Choose a valid date.");
export const pollCollaborationInputSchema = z.object({
  activity: z.boolean(), location: z.boolean(), time: z.boolean(),
  activityType: z.string().trim().max(120).superRefine(checkPublishedText).optional(),
  activityOptions: z.array(z.string().trim().min(1).max(120).superRefine(checkPublishedText)).max(20),
  locationOptions: z.array(z.string().trim().min(1).max(120).superRefine(checkPublishedText)).max(20),
}).strict();
export const createTimePollSchema = z.object({
  title: z.string().trim().min(1).max(120).superRefine(checkPublishedText),
  timeZone: z.string().max(80).refine((value) => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Choose a valid time zone."),
  dates: z.array(dateKey).min(1).max(31),
  startMinute: z.number().int().min(0).max(1425).multipleOf(15),
  endMinute: z.number().int().min(15).max(1440).multipleOf(15),
  location: z.string().trim().max(200).superRefine(checkPublishedText).optional(),
  durationMinutes: z.number().int().min(30).max(480).multipleOf(15).optional(),
  expectedCount: z.number().int().min(2).max(20).optional(),
  planningMode: z.enum(["COLLECT", "FIXED"]).optional(),
  fixedStart: z.string().datetime().optional(),
  chooseActivityTogether: z.boolean().optional(),
  collaboration: pollCollaborationInputSchema.optional(),
}).strict().refine(value => {
  if (value.endMinute > value.startMinute) return true;
  // Only an explicit, single-date fixed range can cross the repeated hour
  // with an equal or earlier wall-clock end. Never relax collection windows.
  const fixed = value.collaboration ? !value.collaboration.time : value.planningMode === "FIXED";
  if (!fixed || !value.fixedStart || !value.durationMinutes || value.dates.length !== 1) return false;
  const start = Date.parse(value.fixedStart);
  const end = start + value.durationMinutes * 60_000;
  try {
    return pollBoundaryOptions(value.dates[0], value.startMinute, value.timeZone).some(time => +time === start)
      && pollBoundaryOptions(value.dates[0], value.endMinute, value.timeZone).some(time => +time === end);
  } catch {
    return false; // Invalid dates and zones are reported by their own fields.
  }
}, { path: ["endMinute"], message: "End time must follow start time." });

export const suggestPollActivitySchema = z.object({
  title: z.string().trim().min(1).max(120).superRefine(checkPublishedText),
  location: z.string().trim().max(200).superRefine(checkPublishedText).optional(),
}).strict();
export const updateTimePollDetailsSchema = suggestPollActivitySchema.partial()
  .refine(value => value.title !== undefined || value.location !== undefined, "Choose a plan detail to change.");
export const pollActivityInterestSchema = z.object({
  ideaId: z.string().cuid(), interested: z.boolean(),
}).strict();
export const choosePollActivitySchema = z.object({ ideaId: z.string().cuid() }).strict();
export const suggestPollOptionSchema = z.object({ kind: z.enum(["ACTIVITY", "LOCATION"]), value: z.string().trim().min(1).max(120).superRefine(checkPublishedText) }).strict();
export const pollOptionInterestSchema = z.object({ optionId: z.string().cuid(), interested: z.boolean() }).strict();
export const pollPreferencesSchema = z.object({
  optionIds: z.array(z.string().cuid()).max(40),
  optionKinds: z.array(z.enum(["ACTIVITY", "LOCATION"])).max(2).optional(),
  slotIds: z.array(z.number().int().min(0)).max(3100).optional(),
}).strict();
export const saveTimePollResponseSchema = z.object({
  displayName: z.string().trim().min(1).max(60).superRefine(checkPublishedText),
  preserveDisplayName: z.boolean().optional(),
  slotIds: z.array(z.number().int().min(0)).max(3100),
}).strict();
export const timePollDisplayNameSchema = z.object({ displayName: saveTimePollResponseSchema.shape.displayName }).strict();

export const sharePollContactsSchema = z.object({
  connectionIds: z.array(z.string().cuid()).min(1).max(19),
  version: z.number().int().min(0),
  expectedShareRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export type PollSlot = { id: number; date: string; row: string; label: string; start: string; end: string };
export type PollParticipant = { id: string; displayName: string; slotIds: number[]; isMe: boolean };
export type PollWindow = { start: string; end: string; attendeeIds: string[]; count: number };

export const sendPollInvitationsSchema = z.object({
  start: z.string().datetime(),
  end: z.string().datetime().optional(),
  attendeeIds: z.array(z.string().min(1).max(100)).max(20),
  version: z.number().int().min(0),
  // A limit alone is the legacy first-invitation contract. Rescheduling must
  // never infer access from the time mode or reopen a previously closed roster.
  linkJoinOpen: z.boolean().optional(),
  previousAttendeeIds: z.array(z.string().min(1).max(100)).max(20).optional(),
  linkParticipantCount: z.number().int().min(2).max(20).optional(),
  arrangement: z.object({
    title: z.string().trim().min(1).max(120).superRefine(checkPublishedText),
    activityType: z.string().trim().min(1).max(120).superRefine(checkPublishedText),
    location: z.string().trim().max(200).superRefine(checkPublishedText),
  }).strict().optional(),
}).strict().refine(value => value.linkJoinOpen === undefined || value.linkJoinOpen === (value.linkParticipantCount !== undefined),
  { path: ["linkJoinOpen"], message: "Choose a participant limit only for open invitations." })
  .refine((value) => value.attendeeIds.length > 0 || value.linkParticipantCount !== undefined, { path: ["attendeeIds"], message: "Choose invitees or a participant count for the invitation link." })
  .refine((value) => !value.end || new Date(value.end) > new Date(value.start), { path: ["end"], message: "End time must follow start time." });
export const respondPollInvitationSchema = z.object({
  status: z.enum(["ACCEPTED", "DECLINED"]),
  version: z.number().int().min(1),
  expectedReplyRevision: z.union([z.literal("none"), z.string().datetime()]).optional(),
}).strict();
export const publishPollPlanSchema = z.object({ version: z.number().int().min(1) }).strict();
export const cancelPollPlanSchema = publishPollPlanSchema.extend({
  expectedPhase: z.enum(["INVITING", "CONFIRMED"]).optional(),
});

export function buildPollSlots(input: Pick<z.infer<typeof createTimePollSchema>, "dates" | "timeZone" | "startMinute" | "endMinute">, fixed?: FixedPollInstants): PollSlot[] {
  const slots: PollSlot[] = [];
  const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  for (const date of [...new Set(input.dates)].sort()) {
    const nextDay = new Date(date + "T12:00:00Z"); nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    // Respect explicit fixed-time choices without narrowing a legacy, wider survey window.
    const boundary = (day: string, minute: number, chosen?: Date) => {
      const local = `${day}T${clock(minute)}`;
      if (chosen && +chosen % 60_000 === 0 && localMinute(chosen, input.timeZone) === local) return chosen;
      return minute === 0 ? pollDayStart(day, input.timeZone) : fromZonedTime(local + ":00", input.timeZone);
    };
    const start = boundary(date, input.startMinute, fixed?.start);
    const end = boundary(input.endMinute === 1440 ? nextDay.toISOString().slice(0, 10) : date, input.endMinute % 1440, fixed?.end);
    const occurrences = new Map<string, number>();
    for (let instant = start.getTime(); instant < end.getTime(); instant += 900_000) {
      const label = localMinute(instant, input.timeZone).slice(11);
      const ordinal = occurrences.get(label) ?? 0; occurrences.set(label, ordinal + 1);
      slots.push({ id: slots.length, date, row: `${label}-${ordinal}`, label: ordinal ? `${label} ${minuteOffset(new Date(instant), input.timeZone)}` : label, start: new Date(instant).toISOString(), end: new Date(instant + 900_000).toISOString() });
    }
  }
  return slots;
}

/** Consecutive cells merge only when the same people can attend the whole window. */
// Final invitations may include hours not surveyed for availability. They must still
// be quarter-aligned and continuous across the plan's actual candidate dates.
export function isPollInvitationWindow(dates: string[], timeZone: string, start: Date, end: Date): boolean {
  if (!(end > start) || start.getTime() % 900_000 !== 0 || end.getTime() % 900_000 !== 0) return false;
  const first = localMinute(start, timeZone).slice(0, 10);
  const last = localMinute(end.getTime() - 1, timeZone).slice(0, 10);
  const range = buildPollSlots({ dates: dates.filter(date => date >= first && date <= last), timeZone, startMinute: 0, endMinute: 1440 })
    .filter(slot => slot.start >= start.toISOString() && slot.end <= end.toISOString());
  return range.length > 0 && range[0].start === start.toISOString() && range.at(-1)!.end === end.toISOString()
    && range.every((slot, index) => index === 0 || range[index - 1].end === slot.start);
}

export function summarizePoll(slots: PollSlot[], participants: PollParticipant[], durationMinutes?: number | null, expectedCount?: number | null) {
  const selections = participants.map((person) => new Set(person.slotIds));
  const attendance = slots.map((slot) => participants.filter((_, index) => selections[index].has(slot.id)).map((person) => person.id).sort());
  let maximum = Math.max(0, ...attendance.map((ids) => ids.length));
  const windows: PollWindow[] = [];
  if (durationMinutes) {
    const length = durationMinutes / 15;
    for (let index = 0; index + length <= slots.length; index++) {
      const slice = slots.slice(index, index + length);
      if (slice.some((slot, offset) => slot.date !== slice[0].date || (offset > 0 && slice[offset - 1].end !== slot.start))) continue;
      const ids = attendance[index].filter((id) => slice.every((slot) => attendance[slot.id].includes(id)));
      if (ids.length) windows.push({ start: slice[0].start, end: slice.at(-1)!.end, attendeeIds: ids, count: ids.length });
    }
    maximum = Math.max(0, ...windows.map((window) => window.count));
    return { counts: attendance.map((ids) => ids.length), participantCount: participants.length, maximum,
      common: maximum > 0 && maximum === participants.length && (!expectedCount || participants.length >= expectedCount),
      windows: windows.filter((window) => window.count === maximum) };
  }
  for (let index = 0; index < slots.length; index++) {
    const ids = attendance[index], slot = slots[index];
    if (!ids.length || ids.length !== maximum) continue;
    const previous = windows.at(-1);
    if (previous && previous.end === slot.start && slots[index - 1]?.date === slot.date && previous.attendeeIds.join(",") === ids.join(",")) previous.end = slot.end;
    else windows.push({ start: slot.start, end: slot.end, attendeeIds: ids, count: ids.length });
  }
  return { counts: attendance.map((ids) => ids.length), participantCount: participants.length, maximum, common: maximum > 0 && maximum === participants.length && (!expectedCount || participants.length >= expectedCount), windows };
}
