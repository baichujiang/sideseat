import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { localMinute, pollLocalInstants } from "../time-polls/local-time";

// This same resource is bundled in the native app for SI-08's offline draft.
import policy from "./CalendarSmartInputPolicy.json";
import { resolveCategoryFromPreset, type UserCategoryForMapping } from "./category-preset";
import {
  llmParsedEventSchema,
  type ExtractedScheduleEvent,
  type ParsedScheduleDraft,
  type ParseNaturalScheduleResult,
} from "./natural-language-schema";

export const SMART_INPUT_POLICY = policy;
const minute = 60_000;
const maximumDateMs = 8_640_000_000_000_000;
function truncateText(text: string, limit: number): string {
  let result = "";
  for (const character of text) {
    if (result.length + character.length > limit) break;
    result += character;
  }
  return result;
}
const day = 86_400_000;
const dateKey = (date: Date) => formatInTimeZone(date, policy.timeZone, "yyyy-MM-dd");
const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * day).toISOString().slice(0, 10);

function validDate(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function validClock(value: string | null | undefined): string | null {
  if (!value || !/^\d{1,2}:\d{2}$/.test(value)) return null;
  const [hour, minutes] = value.split(":").map(Number);
  return hour < 24 && minutes < 60 ? `${String(hour).padStart(2, "0")}:${String(minutes).padStart(2, "0")}` : null;
}

/** Wall time -> instant, independent of the server timezone. On the spring gap,
 * move forward by the gap; on the autumn overlap, consistently use the first occurrence. */
export function smartInputInstant(date: string, clock: string): Date {
  const wall = `${date}T${clock}:00`;
  let result = fromZonedTime(wall, policy.timeZone);
  const rendered = formatInTimeZone(result, policy.timeZone, "yyyy-MM-dd'T'HH:mm:ss");
  if (rendered < wall) result = new Date(+result + (Date.parse(`${wall}Z`) - Date.parse(`${rendered}Z`)));
  const previous = new Date(+result - 60 * minute);
  if (formatInTimeZone(previous, policy.timeZone, "yyyy-MM-dd'T'HH:mm:ss") === wall) result = previous;
  return result;
}

export function nextSmartInputBoundary(reference: Date): Date {
  // Advance on the instant timeline, checking Berlin wall minutes. This also
  // handles skipped/repeated hours without depending on the host's timezone.
  let result = new Date(Math.floor(+reference / minute) * minute + minute);
  while (Number(formatInTimeZone(result, policy.timeZone, "m")) % policy.roundingMinutes !== 0) {
    result = new Date(+result + minute);
  }
  return result;
}

function evidence<T>(fact: { text: string; value: T } | null | undefined, source: string): T | null {
  return fact && source.includes(fact.text) ? fact.value : null;
}

function numberInText(text: string): number {
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (text === "半") return 0.5;
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (text.includes("十")) {
    const [tens, units] = text.split("十");
    return (tens ? digits[tens] : 1) * 10 + (units ? digits[units] : 0);
  }
  return digits[text] ?? NaN;
}

function dayPart(source: string): "morning" | "noon" | "afternoon" | "evening" | null {
  if (/下午|afternoon|\bnachmittags?\b/i.test(source)) return "afternoon";
  if (/晚上|傍晚|今晚|明晚|evening|tonight|\babends?\b/i.test(source)) return "evening";
  if (/中午|noon|\bmittags?\b/i.test(source)) return "noon";
  if (/上午|早上|明早|morning|\b(?:vormittags?|morgens|heute morgen)\b/i.test(source)) return "morning";
  return null;
}

function defaultClock(part: ReturnType<typeof dayPart>): string {
  const hour = part === "afternoon" ? policy.afternoonHour : part === "evening" ? policy.eveningHour
    : part === "noon" ? policy.noonHour : policy.morningHour;
  return `${String(hour).padStart(2, "0")}:00`;
}

const monthNames = [
  ["jan", "january", "januar"], ["feb", "february", "februar"], ["mar", "march", "märz"],
  ["apr", "april"], ["may", "mai"], ["jun", "june", "juni"], ["jul", "july", "juli"],
  ["aug", "august"], ["sep", "sept", "september"], ["oct", "october", "okt", "oktober"],
  ["nov", "november"], ["dec", "december", "dez", "dezember"],
];
const monthPattern = "(" + monthNames.flat().join("|") + ")";
const monthFirst = new RegExp("\\b" + monthPattern + "\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?", "i");
const dayFirst = new RegExp("\\b(\\d{1,2})\\.?\\s+" + monthPattern + "\\b\\.?(?:\\s+(\\d{4})\\b)?", "i");

// Distinguish an invalid written date from an omitted one. A malformed
// recurrence cutoff must not turn a bounded series into an open-ended one.
function writtenDate(source: string, year: string) {
  const format = (y: string | undefined, m: string, d: string) => [y ?? year, m.padStart(2, "0"), d.padStart(2, "0")].join("-");
  const iso = source.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const german = source.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/);
  if (german) return format(german[3], german[2], german[1]);
  const chinese = source.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]?/);
  if (chinese) return format(chinese[1], chinese[2], chinese[3]);
  const monthThenDay = source.match(monthFirst);
  const named = monthThenDay ?? source.match(dayFirst);
  if (!named) return null;
  const name = named[monthThenDay ? 1 : 2].toLowerCase();
  const number = monthNames.findIndex(names => names.includes(name)) + 1;
  return format(named[3], String(number), named[monthThenDay ? 2 : 1]);
}

function localDate(source: string, reference: Date): string | null {
  const today = dateKey(reference);
  // Explicit calendar dates and weekdays outrank colloquial relative words.
  const date = writtenDate(source, today.slice(0, 4));
  if (date) return validDate(date);
  const weekday = source.match(/(下下|下|本|这|每)?(?:周|星期)([一二三四五六日天])/);
  const english = source.match(/\b(?:(next|this|every)\s+)?(mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/i);
  const german = source.match(/\b(?:(nächsten|diesen|jeden)\s+)?(Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag)\b/i);
  if (weekday || english || german) {
    const target = weekday ? Math.min("一二三四五六日天".indexOf(weekday[2]), 6) + 1
      : german ? ["mo", "di", "mi", "do", "fr", "sa", "so"].indexOf(german[2].toLowerCase().slice(0, 2)) + 1
      : ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(english![2].toLowerCase().slice(0, 3)) + 1;
    const current = Number(formatInTimeZone(reference, policy.timeZone, "i"));
    const qualifier = weekday?.[1] ?? english?.[1]?.toLowerCase() ?? german?.[1]?.toLowerCase() ?? "";
    const offset = qualifier === "下下" ? 14 : ["下", "next", "nächsten"].includes(qualifier) ? 7
      : ["本", "这", "this", "diesen"].includes(qualifier) ? 0 : null;
    return shiftDate(today, offset === null ? (target - current + 7) % 7 : target - current + offset);
  }
  if (/后天|day after tomorrow|übermorgen\b/i.test(source)) return shiftDate(today, 2);
  if (/昨天|yesterday|\bgestern\b/i.test(source)) return shiftDate(today, -1);
  if (/\bheute\b/i.test(source)) return today;
  if (/明天|明早|明晚|tomorrow|\bmorgen\b/i.test(source)) {
    const early = Number(formatInTimeZone(reference, policy.timeZone, "H")) < policy.colloquialTomorrowBeforeHour;
    const colloquial = /明早|明天\s*(?:上午|下午)/.test(source);
    const explicitTomorrow = /不是今天[，,\s]*是明天|明天而不是今天/.test(source);
    return shiftDate(today, early && colloquial && !explicitTomorrow ? 0 : 1);
  }
  if (/今天|今晚|today|tonight/i.test(source)) return today;
  return null;
}

type ClockMatch = { clock: string | null; index: number; end: number; meridiem?: string };
const rangeSeparator = /到|至|[-–—~～]|\b(?:to|until|bis)\b/i;
function localClocks(source: string): ClockMatch[] {
  // Bare hours require a clock marker, so a date, duration or room number
  // cannot accidentally become a start or end.
  const pattern = /(?:(凌晨|早上|上午|中午|下午|晚上|傍晚)\s*)?(?:(\d{1,2})[:：](\d{2})|(\d{1,2}|[零一二两三四五六七八九十]{1,3})[点时](?:(半)|(\d{1,2}|[零一二两三四五六七八九十]{1,3})分?)?)(?:\s*(am|pm)\b)?|\b(\d{1,2})(?:\s*(am|pm)\b|(?=\s*(?:o'clock|Uhr)\b))|(?<=\b(?:at|from|um|von|bis|to|until|by)\s+)(\d{1,2})\b(?![:：]|\.\d|\s*(?:hours?|hrs?|minutes?|mins?|Stunden?|Minuten?)\b)/gi;
  const result: ClockMatch[] = [];
  for (const match of source.matchAll(pattern)) {
    let hour = numberInText(match[2] ?? match[4] ?? match[8] ?? match[10]);
    const minutes = match[3] ? Number(match[3]) : match[5] ? 30 : match[6] ? numberInText(match[6]) : 0;
    const part = match[1] ? dayPart(match[1]) : dayPart(source.slice(0, match.index));
    const marker = (match[7] ?? match[9])?.toLowerCase();
    // In "12:00 am Montag", am introduces the German weekday.
    const ampm = marker === "am" && /^\s+(?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag)\b/i
      .test(source.slice(match.index + match[0].length)) ? undefined : marker;
    if ((ampm === "pm" || (!ampm && (part === "afternoon" || part === "evening" || part === "noon"))) && hour < 12 && match[1] !== "凌晨") hour += 12;
    if ((ampm === "am" || match[1] === "凌晨") && hour === 12) hour = 0;
    result.push({ clock: validClock(`${hour}:${String(minutes).padStart(2, "0")}`), index: match.index, end: match.index + match[0].length, meridiem: ampm });
  }
  const [start, end] = result;
  if (start?.clock && end?.clock && !start.meridiem && end.meridiem === "pm"
    && rangeSeparator.test(source.slice(start.end, end.index))) {
    // "from 2 to 4 pm" shares pm, while "from 11 to 1 pm" crosses noon.
    const hour = Number(start.clock.slice(0, 2));
    const afternoon = (hour + 12) + start.clock.slice(2);
    if (hour < 12 && afternoon < end.clock) start.clock = afternoon;
  }
  return result;
}

function localDurations(source: string) {
  // Keep the relative delay separate from how long the event lasts, including
  // compound quantities such as "in 1 hour 30 minutes, study for 45 minutes".
  const pattern = /(\d+(?:[.,]\d+)?|[一二两三四五六七八九十]{1,3}|半)个?(半)?(?:小时|\s*(?:hours?|hrs?|Stunden?)\b)(半)?(?:\s*(?:(?:and|und)\s+|又)?(\d+|[一二两三四五六七八九十]{1,3})(?:分钟|\s*(?:minutes?|mins?|Minuten?)\b))?|(\d+|[一二两三四五六七八九十]{1,3})(?:分钟|\s*(?:minutes?|mins?|Minuten?)\b)/gi;
  let interval: number | null = null;
  let duration: number | null = null;
  for (const match of source.matchAll(pattern)) {
    const hours = match[1] ? numberInText(match[1].replace(",", ".")) : 0;
    const value = hours * 60 + (match[2] || match[3] ? 30 : 0) + numberInText(match[4] ?? match[5] ?? "0");
    const relative = /\bin\s+$/i.test(source.slice(0, match.index))
      || /^\s*(?:以?后|later\b)/i.test(source.slice(match.index + match[0].length));
    if (relative) interval ??= value;
    else duration ??= value;
  }
  return { interval, duration };
}

export function defaultSmartInputMinutes(source: string, eventType = "other"): number {
  // Explicitly recognized meaning outranks the model's broad classification.
  // Live Qwen QA classified generic "办事" as short_errand; SI-04 requires 30m.
  if (new RegExp(policy.shortErrandPattern, "i").test(source)) return policy.shortErrandMinutes;
  if (new RegExp(policy.activityPattern, "i").test(source)) return policy.activityMinutes;
  if (/办事|处理事情|\b(?:errands?|do something)\b/i.test(source)) return policy.defaultMinutes;
  if (eventType === "short_errand") return policy.shortErrandMinutes;
  if (["meal", "meeting", "study", "sport"].includes(eventType)) return policy.activityMinutes;
  return policy.defaultMinutes;
}

// A user's explicit wall clock must never be silently shifted through a gap.
// Keep smartInputInstant's inference policy for generated defaults.
export class MissingScheduleTime extends Error {
  constructor(readonly local: string, readonly reason: "gap" | "invalid-cutoff" = "gap") {
    super(reason === "invalid-cutoff"
      ? "Choose a valid repeat end date on or after the first event. Include the year."
      : `${local} does not exist in ${policy.timeZone}. Choose another time.`);
  }

  messageFor(locale: string) {
    if (this.reason === "invalid-cutoff" && locale === "zh-CN") return "请补全年份并检查重复截止日期。它必须是有效日期，且不能早于首次日程。";
    return locale === "zh-CN" ? `${this.local} 在 ${policy.timeZone} 不存在，请更换时间。` : this.message;
  }
}

function explicitClock(date: string, clock: string) {
  const [first] = pollLocalInstants(date + "T" + clock, policy.timeZone);
  if (!first) throw new MissingScheduleTime(date + " " + clock);
  // A preview is not a write. The form requires an explicit occurrence before saving.
  return first;
}

function recurrence(raw: ExtractedScheduleEvent, source: string, reference: Date) {
  let repeat = evidence(raw.repeat, source) ?? "NONE";
  if (/每天|每日|\bevery day\b|\bdaily\b|\b(?:jeden Tag|täglich)\b/i.test(source)) repeat = "DAILY";
  else if (/每两周|隔周|\b(?:every two weeks|biweekly)\b/i.test(source)) repeat = "BIWEEKLY";
  else if (/每周|每星期|\b(?:weekly|every week|wöchentlich)\b|\bjeden (?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag)\b|\bevery (?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/i.test(source)) repeat = "WEEKLY";
  else if (/每月|\b(?:monthly|every month|monatlich|jeden Monat)\b/i.test(source)) repeat = "MONTHLY";
  else if (/每年|\b(?:yearly|every year|jährlich|jedes Jahr)\b/i.test(source)) repeat = "YEARLY";
  // Keep the rejection local to this event. A frequency inside a negative
  // instruction ("don't repeat weekly") is not permission to create a series.
  const oneOff = /只(?:记|安排|添加|保存)?这?一次|仅此一次|只(?:有)?这次|(?:不要|不用|不需要|无需|不|别)\s*(?:再|设为|设置为)?\s*(?:重复|每|隔周|循环)/.test(source)
    || /\b(?:just this once|only once|one[- ]off|(?:do not|don['’]t|not|never|no)\s+(?:repeat\w*|recurr\w*|every|daily|weekly|biweekly|monthly|yearly))\b/i.test(source)
    || /\b(?:nur einmal|einmalig|(?:nicht|kein[e]?)\s+(?:wiederhol\w*|jeden|täglich\w*|wöchentlich\w*|monatlich\w*|jährlich\w*))\b/i.test(source);
  if (oneOff || /隔几天/.test(source)) repeat = "NONE";
  const until = evidence(raw.repeatUntil, source);
  if (repeat !== "NONE") {
    // A series cutoff is neither the first event's date nor its end clock.
    // Work backwards: "09:00 until 11:30 until 2026-10-30" has both.
    const markers = source.matchAll(/直到|持续到|截止到?|截至|\b(?:until|bis(?:\s+zum)?)\b/gi);
    for (const marker of [...markers].reverse()) {
      const ending = source.slice(marker.index + marker[0].length).trim();
      if (localClocks(ending)[0]?.index === 0 || (/^\d{1,2}(?:$|\s)/.test(ending) && !dayFirst.test(ending))) continue;
      const written = writtenDate(ending, dateKey(reference).slice(0, 4));
      if (written && !validDate(written)) throw new MissingScheduleTime(written, "invalid-cutoff");
      const date = written ?? localDate(ending, reference);
      if (date || (until && raw.repeatUntil && ending.includes(raw.repeatUntil.text))) {
        return { repeat, until: date ?? until, schedule: source.slice(0, marker.index) };
      }
    }
  }
  return { repeat, until, schedule: source };
}

function completeEvent(raw: ExtractedScheduleEvent, source: string, reference: Date, categories: UserCategoryForMapping[]): ParsedScheduleDraft {
  const { repeat, until, schedule } = recurrence(raw, source, reference);
  const clocks = localClocks(schedule);
  const onlyEnd = clocks.length === 1 && (
    /结束|到期|截止|\b(?:ends?|finishes|until|by|bis)\b/i.test(schedule)
    || (validClock(evidence(raw.endTime, schedule)) !== null && evidence(raw.startTime, schedule) === null)
  );
  const explicitRange = clocks.length > 1 && rangeSeparator.test(schedule.slice(clocks[0].end, clocks[1].index));
  const startClock = onlyEnd ? null : clocks[0]?.clock ?? validClock(evidence(raw.startTime, schedule));
  const endClock = (onlyEnd ? clocks[0]?.clock : explicitRange ? clocks[1]?.clock : null) ?? validClock(evidence(raw.endTime, schedule));
  const firstDateSource = explicitRange ? schedule.slice(0, clocks[0].end) : schedule;
  const date = localDate(firstDateSource, reference) ?? validDate(evidence(raw.date, schedule))
    ?? (explicitRange ? localDate(schedule.slice(clocks[1].end), reference) : null);
  const { interval, duration: localDuration } = localDurations(schedule);
  const duration = localDuration ?? evidence(raw.duration, schedule);
  const durationMinutes = duration && Number.isFinite(duration) && duration > 0 && duration * minute < maximumDateMs - Math.abs(+reference)
    ? duration : defaultSmartInputMinutes(source, raw.eventType);
  const part = dayPart(schedule) ?? evidence(raw.dayPart, schedule);
  const today = dateKey(reference);
  const resolveClock = (clock: string, explicitDate: string | null): Date => {
    if (explicitDate) return explicitClock(explicitDate, clock);
    // During the autumn fold a second instance may still be ahead today.
    const wall = today + "T" + clock;
    const options = pollLocalInstants(wall, policy.timeZone);
    const next = options.find(instant => +instant >= +reference);
    if (next) return next;
    if (!options.length && wall >= localMinute(reference, policy.timeZone)) throw new MissingScheduleTime(today + " " + clock);
    return explicitClock(shiftDate(today, 1), clock);
  };
  let start: Date;
  let end: Date;
  const endDate = validDate(evidence(raw.endDate, schedule))
    ?? (explicitRange ? localDate(schedule.slice(clocks[0].end), reference) : null);
  if (!startClock && endClock && !interval) {
    end = resolveClock(endClock, endDate ?? date);
    start = new Date(+end - durationMinutes * minute);
  } else {
    if (interval && Number.isFinite(interval) && interval > 0 && interval * minute < maximumDateMs - Math.abs(+reference)) {
      // The preview and editor show minutes. Re-parsing within the same
      // minute must not change the batch through hidden reference seconds.
      // Add elapsed time on the instant so a DST fold stays unambiguous.
      start = new Date((Math.floor(+reference / minute) + interval) * minute);
    } else if (startClock) start = resolveClock(startClock, date);
    else if (part) start = resolveClock(defaultClock(part), date);
    else if (date) {
      start = smartInputInstant(date, defaultClock(null));
      if (date === today && +start < +reference) start = nextSmartInputBoundary(reference);
    } else start = nextSmartInputBoundary(reference);
    end = endClock ? explicitClock(endDate ?? dateKey(start), endClock) : new Date(+start + durationMinutes * minute);
    // Only explicit overnight language may advance a backwards end to next day.
    if (endClock && +end <= +start && /跨天|通宵|次日|第二天|翌日|到凌晨|至凌晨|overnight|next day/i.test(source)) {
      end = explicitClock(shiftDate(dateKey(start), 1), endClock);
    }
    // A backwards-looking range can be real during a fold (02:50 first
    // occurrence to 02:10 second occurrence). Keep the user's ending clock.
    if (endClock && +end <= +start) {
      const options = pollLocalInstants(localMinute(end, policy.timeZone), policy.timeZone);
      end = options.find(instant => +instant > +start) ?? end;
    }
    if (+end <= +start) end = new Date(+start + durationMinutes * minute);
  }
  const repeatUntil = until && validDate(until) ? smartInputInstant(until, "23:59").toISOString()
    : until && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(until) && Number.isFinite(Date.parse(until)) ? new Date(until).toISOString() : "";
  if (repeat !== "NONE" && repeatUntil && Date.parse(repeatUntil) < +start) {
    throw new MissingScheduleTime(repeatUntil, "invalid-cutoff");
  }
  const mapped = resolveCategoryFromPreset(raw.categoryPreset, categories);
  return {
    title: truncateText(raw.title || source, 120),
    location: truncateText(raw.location && source.includes(raw.location.text) && source.includes(raw.location.value) ? raw.location.value : "", 120),
    note: truncateText(raw.note && source.includes(raw.note.text) && source.includes(raw.note.value) ? raw.note.value : "", 500),
    startAt: start.toISOString(), endAt: end.toISOString(), repeat,
    repeatUntil: repeat !== "NONE" ? repeatUntil : "",
    categoryId: mapped.status === "matched" ? mapped.categoryId : null,
    categoryPreset: mapped.status === "matched" ? mapped.presetKey : null,
  };
}

/** Pure preview policy. Never called when saving edited drafts (SI-01/SI-06). */
export function completeSmartInputDrafts(params: {
  text: string; referenceTime: Date; categories: UserCategoryForMapping[]; extracted?: unknown;
}): ParseNaturalScheduleResult {
  const source = params.text.trim();
  const fragments = source.split(/[;；\n]+/).map((part) => part.trim()).filter(Boolean);
  const payload = params.extracted as { events?: unknown } | null;
  const rawEvents = Array.isArray(payload?.events) && payload.events.length <= 10 ? payload.events : [];
  const entries = rawEvents.map((entry) => llmParsedEventSchema.safeParse(entry))
    .flatMap(result => result.success ? [result.data] : []);
  const fallback = llmParsedEventSchema.parse({});
  const complete = (text: string, raw = fallback) => completeEvent(raw, text, params.referenceTime, params.categories);
  if (!fragments.length || fragments.length > 10) return { events: [complete(source)], warnings: [] };
  // Keep each explicitly delimited event, even when extraction omitted or
  // reordered it. Within one line the model may identify additional events.
  // Match verbatim, non-overlapping spans once and in the user's order.
  const groups = fragments.flatMap(fragment => {
    const matches: ExtractedScheduleEvent[] = [];
    let cursor = 0;
    while (cursor < fragment.length && entries.length) {
      const first = entries.map((entry, index) => ({
        entry, index, start: entry.source ? fragment.indexOf(entry.source, cursor) : -1,
      })).filter(match => match.start >= 0)
        .sort((a, b) => a.start - b.start || b.entry.source.length - a.entry.source.length)[0];
      if (!first) break;
      matches.push(first.entry);
      entries.splice(first.index, 1);
      cursor = first.start + first.entry.source.length;
    }
    if (matches.length > 1) return matches.map(raw => ({ text: raw.source, raw }));
    const unnamed = fragments.length === 1 && entries.length === 1 && !entries[0].source ? entries[0] : fallback;
    return [{ text: fragment, raw: matches[0] ?? unnamed }];
  });
  // An oversized extraction falls back to one editable source draft rather
  // than silently truncating the batch at ten.
  return {
    events: groups.length > 10 ? [complete(source)] : groups.map(({ text, raw }) => complete(text, raw)),
    warnings: [],
  };
}
