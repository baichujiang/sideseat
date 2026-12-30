import type { PollOptionKind } from "./collaboration";

type Options = readonly { id: string; kind: PollOptionKind }[];
export type ChoiceDraft = { optionKinds: PollOptionKind[]; optionIds: string[] };
const kinds: PollOptionKind[] = ["ACTIVITY", "LOCATION"];

function idsFor(options: Options, selected: Set<string>, groups: PollOptionKind[]) {
  return options.filter(option => groups.includes(option.kind) && selected.has(option.id))
    .map(option => option.id).sort();
}

/** A changed group replaces all its choices. An empty group is an explicit clear. */
export function choiceDraft(options: Options, selected: readonly string[], saved: readonly string[]): ChoiceDraft {
  const next = new Set(selected), before = new Set(saved);
  const optionKinds = kinds.filter(kind => options.some(option =>
    option.kind === kind && next.has(option.id) !== before.has(option.id)));
  return { optionKinds, optionIds: idsFor(options, next, optionKinds) };
}

/** Legacy guests stored optionIds, signed-in users stored ids. Both were full snapshots. */
export function readChoiceDraft(value: unknown): ChoiceDraft | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== undefined && raw.version !== 1) return null;
  const ids = raw.optionIds ?? raw.ids;
  if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) return null;
  const groups = raw.optionKinds ?? kinds;
  if (!Array.isArray(groups) || !groups.every(kind => kinds.includes(kind))) return null;
  return { optionKinds: kinds.filter(kind => groups.includes(kind)), optionIds: [...new Set<string>(ids)].sort() };
}

export function restoreChoiceDraft(options: Options, saved: readonly string[], draft: ChoiceDraft | null): string[] {
  const pending = new Set(draft?.optionIds), current = new Set(saved);
  return options.filter(option => (draft?.optionKinds.includes(option.kind) ? pending : current).has(option.id))
    .map(option => option.id).sort();
}

export function choiceDraftMatches(options: Options, saved: readonly string[], draft: ChoiceDraft): boolean {
  // Never filter the draft by an old receipt's option list. Another tab may
  // already have selected a suggestion that this receipt does not know.
  const acknowledged = idsFor(options, new Set(saved), draft.optionKinds);
  return acknowledged.length === draft.optionIds.length && acknowledged.every((id, i) => id === draft.optionIds[i]);
}
