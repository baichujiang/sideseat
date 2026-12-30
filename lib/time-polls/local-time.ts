// Format the target zone directly. Converting through a Date in the device
// zone would shift a valid Berlin 02:30 during a New York spring transition.
let formatter: Intl.DateTimeFormat | undefined;
let formatterZone: string | undefined;
export function localMinute(instant: Date | number | string, zone: string) {
  if (!formatter || formatterZone !== zone) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    formatterZone = zone;
  }
  const parts = formatter.formatToParts(typeof instant === "string" ? Date.parse(instant) : instant);
  const part = (key: string) => parts.find(item => item.type === key)!.value;
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function minuteOffset(instant: Date, zone: string) {
  const offset = Date.parse(localMinute(instant, zone) + ":00Z") / 60_000 - Math.floor(+instant / 60_000);
  const magnitude = Math.abs(offset);
  return `${offset < 0 ? "-" : "+"}${String(Math.floor(magnitude / 60)).padStart(2, "0")}:${String(magnitude % 60).padStart(2, "0")}`;
}

export function pollBoundaryOptions(date: string, minute: number, zone: string) {
  const local = new Date(Date.parse(date + "T00:00:00Z") + minute * 60_000).toISOString().slice(0, 16);
  return pollLocalInstants(local, zone);
}

// Internal calendar-day expansion and reminder scheduling use the first real
// instant of a date. User-selected boundaries still require an exact match.
export function pollDayStart(day: string, zone: string) {
  const [midnight] = pollBoundaryOptions(day, 0, zone);
  if (midnight) return midnight;

  // Midnight was skipped. Search UTC for the first instant on or after the
  // target local date, including the case where the entire date was skipped.
  const utc = Date.parse(day);
  let before = utc - 86_400_000, after = utc + 86_400_000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localMinute(middle, zone).slice(0, 10) < day) before = middle;
    else after = middle;
  }
  return new Date(after);
}

// Weekly collections have no per-date offset. Both a gap and a fold need manual scheduling.
export function pollEndpoint(date: string, minute: number, zone: string): Date | null {
  const options = pollBoundaryOptions(date, minute, zone);
  return options.length === 1 ? options[0] : null;
}

// A local minute occurs zero, one or twice. Sample the offsets on both sides
// of the transition, then verify every candidate against the actual zone.
export function pollLocalInstants(local: string, zone: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) return [];
  const wall = Date.parse(local + ":00Z");
  if (!Number.isFinite(wall)) return [];
  const candidates = new Set<number>();
  for (const sample of [wall - 86_400_000, wall, wall + 86_400_000]) {
    const localSample = localMinute(sample, zone);
    const instant = wall + sample - Date.parse(localSample + ":00Z");
    if (localMinute(instant, zone) === local) candidates.add(instant);
  }
  return [...candidates].sort((a, b) => a - b).map(instant => new Date(instant));
}

export type FixedPollInstants = { start: Date; end: Date };

export function collectionTimeError(
  input: { dates: string[]; startMinute: number; endMinute: number; timeZone: string },
  now: Date,
  fixed?: FixedPollInstants,
) {
  let latest = -Infinity;
  for (const date of input.dates) {
    const starts = pollBoundaryOptions(date, input.startMinute, input.timeZone);
    const ends = pollBoundaryOptions(date, input.endMinute, input.timeZone);
    if (!starts.length || !ends.length) return "INVALID_LOCAL_TIME";
    const start = starts.length === 1 ? starts[0] : starts.find(time => +time === fixed?.start.getTime());
    const end = ends.length === 1 ? ends[0] : ends.find(time => +time === fixed?.end.getTime());
    if (!start || !end) return "AMBIGUOUS_LOCAL_TIME";
    if (start >= end) return "INVALID_LOCAL_TIME";
    latest = Math.max(latest, end.getTime());
  }
  return latest <= now.getTime() ? "EXPIRED" : null;
}
