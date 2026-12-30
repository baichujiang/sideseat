import { berlinTimeOnDateKey, scheduleDateKeyInBerlin } from "@/lib/calendar/schedule-berlin";

// TUM academic calendar convention:
// - Summer Semester (SS):  April 1 – September 30  →  "SS 2026"
// - Winter Semester (WS):  October 1 – March 31   →  "WS 2026/27" (spans 2 calendar years)
//
// Both catalogue labels and enrolment expiry follow the Berlin civil date.
//
// **Recurring class sessions** on Home / course mirror / .ics use **Vorlesungszeit**
// (lecture period), not these full semester months — see `lib/constants/vorlesungszeit.ts`.

function semesterAt(now: Date) {
  const date = scheduleDateKeyInBerlin(now);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  if (month >= 4 && month <= 9) return { term: "SS", year } as const;
  return { term: "WS", year: month < 4 ? year - 1 : year } as const;
}

export function getCurrentSemesterLabel(now: Date = new Date()): string {
  const { term, year } = semesterAt(now);
  return term === "SS" ? `SS ${year}` : `WS ${year}/${String(year + 1).slice(-2)}`;
}

/** activeUntil is inclusive to the millisecond immediately before the next term. */
export function semesterDateRange(term: "SS" | "WS", year: number) {
  const start = berlinTimeOnDateKey(term === "SS" ? `${year}-04-01` : `${year}-10-01`, 0);
  const next = berlinTimeOnDateKey(term === "SS" ? `${year}-10-01` : `${year + 1}-04-01`, 0);
  return { start, end: new Date(next.getTime() - 1) };
}

export function getCurrentSemesterDateRange(now: Date = new Date()) {
  const { term, year } = semesterAt(now);
  return semesterDateRange(term, year);
}
