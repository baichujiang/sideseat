import { SCHEDULE_DISPLAY_TZ } from "@/lib/calendar/schedule-berlin";

// Web Calendar uses Berlin wall time. The server may run in UTC and the two
// occurrences of a repeated hour must remain distinguishable on the lock screen.
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: SCHEDULE_DISPLAY_TZ, month: "short", day: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset",
});

export function calendarReminderMessage(entry: { title: string; startAt: Date; location: string | null }) {
  const place = entry.location?.trim() || "starting soon";
  return {
    title: `Soon: ${entry.title}`,
    body: `${clock.format(entry.startAt)} · ${place}`,
    url: "/home",
  };
}
