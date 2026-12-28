import { formatInTimeZone } from "date-fns-tz";

const pattern = "yyyy-MM-dd'T'HH:mm";

export function pollBoundaryOptions(date: string, minute: number, zone: string) {
  const local = new Date(Date.parse(date + "T00:00:00Z") + minute * 60_000).toISOString().slice(0, 16);
  return pollLocalInstants(local, zone);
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
    const localSample = formatInTimeZone(sample, zone, pattern);
    const instant = wall + sample - Date.parse(localSample + ":00Z");
    if (formatInTimeZone(instant, zone, pattern) === local) candidates.add(instant);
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
