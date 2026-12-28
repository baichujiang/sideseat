import type { PrismaClient, User } from "@prisma/client";

type Settings = { start?: string; days?: string };
type Account = Pick<User, "createdAt" | "isGuest" | "recoveryEmail" | "recoveryEmailVerifiedAt">;
type Window = { start: Date; end: Date; phase: "scheduled" | "active" | "ended" };
type Policy = Window | { phase: "disabled" | "unavailable" | "invalid" };

// The campaign affects presentation only. Authentication, proof and recovery
// must never depend on an environment switch or migration-table privileges.
export async function recoveryWindow(
  lookup: () => Promise<Date | null>, now = new Date(),
  settings: Settings = {
    start: process.env.RECOVERY_TRANSITION_START_AT,
    days: process.env.RECOVERY_TRANSITION_DAYS,
  },
): Promise<Policy> {
  const days = settings.days?.trim() || "30";
  if (days === "0") return { phase: "disabled" };
  if (!/^[1-9]\d{0,2}$/.test(days) || Number(days) > 365) return { phase: "invalid" };
  const value = settings.start?.trim();
  let start: Date | null;
  if (value) {
    start = new Date(value);
    const canonical = value.includes(".") ? value : value.replace(/Z$/, ".000Z");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value) ||
        !Number.isFinite(+start) || start.toISOString() !== canonical) return { phase: "invalid" };
  } else {
    try { start = await lookup(); } catch { return { phase: "unavailable" }; }
    if (!start || !Number.isFinite(+start)) return { phase: "unavailable" };
  }
  const end = new Date(+start + Number(days) * 86_400_000);
  return { start, end, phase: now < start ? "scheduled" : now < end ? "active" : "ended" };
}

export async function recoveryMigrationDate(db: PrismaClient) {
  const rows = await db.$queryRaw<{ finished_at: Date }[]>`
    SELECT finished_at FROM "_prisma_migrations"
    WHERE migration_name = '20261227011000_account_recovery_email'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1`;
  return rows[0]?.finished_at ?? null;
}

// One read per process, with a short negative cache on unavailable metadata.
// The optional reminder must never hold up the recovery settings.
const migrationDates = new WeakMap<PrismaClient, { date: Promise<Date | null>; retryAt: number }>();
async function optionalMigrationDate(db: PrismaClient) {
  let cached = migrationDates.get(db);
  if (!cached || cached.retryAt < Date.now()) {
    cached = { date: recoveryMigrationDate(db).catch(() => null), retryAt: Date.now() + 60_000 };
    migrationDates.set(db, cached);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const date = await Promise.race([
      cached.date,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 500); }),
    ]);
    if (date) cached.retryAt = Infinity;
    return date;
  } finally { clearTimeout(timer); }
}

export async function recoveryReminder(
  db: PrismaClient, account: Account, now = new Date(),
): Promise<string | null> {
  if (account.isGuest || account.recoveryEmail != null || account.recoveryEmailVerifiedAt != null) return null;
  const window = await recoveryWindow(() => optionalMigrationDate(db), now);
  return window.phase === "active" && account.createdAt < window.start ? window.end.toISOString() : null;
}
