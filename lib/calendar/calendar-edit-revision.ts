import { createHash } from "node:crypto";

type Timing = { startAt: Date; endAt: Date };
type Recurrence = { repeatRule: string; repeatUntil: Date | null };
type EditableEntry = Timing & Recurrence & {
  title: string;
  location: string | null;
  note: string | null;
  categoryId: string | null;
  companions: { userId: string | null; displayName: string }[];
};

// Hash the occurrence visible to the editor. A generated occurrence has its
// own dates, while a moved occurrence inherits the rule from its master.
// Reminder receipts and ordering of companions must not invalidate an edit.
export function calendarEditRevision(
  id: string, entry: EditableEntry, timing: Timing = entry, recurrence: Recurrence = entry,
) {
  return createHash("sha256").update(JSON.stringify([
    id, entry.title, entry.location, entry.note, entry.categoryId,
    entry.companions.map(row => row.userId ?? "guest:" + row.displayName).sort(),
    timing.startAt, timing.endAt, recurrence.repeatRule, recurrence.repeatUntil,
  ])).digest("hex");
}
