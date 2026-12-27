import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

function createPrismaClient() {
  // PostgreSQL errors can include the entire rejected row. Keep the failure
  // signal without letting Prisma print row contents ahead of route handlers.
  const client = new PrismaClient({
    log: [
      { level: "error", emit: "event" },
      ...(process.env.NODE_ENV === "development" ? ["warn" as const] : []),
    ],
  });
  client.$on("error", () => console.error("database.operation.failed"));
  return client;
}

/**
 * In dev, Next keeps `globalThis.prisma` across hot reloads. After `prisma generate`
 * adds new models, the cached instance is still the old class shape — new delegates
 * are undefined until we construct a fresh client.
 *
 * Do not cache the client in a module-level `const prisma = getPrisma()`: Fast Refresh
 * often reloads route modules without re-running this file, so that const would keep
 * pointing at a stale client forever. Resolve through `getPrisma()` on every access.
 */
function getPrisma(): PrismaClient {
  const existing = globalForPrisma.prisma;
  const delegates = existing as unknown as {
    courseRoomMessage?: unknown;
    classmatePostSave?: unknown;
    scheduleShareLink?: unknown;
    discoverActivity?: unknown;
    userLifePhoto?: unknown;
    courseCatalogSyncRun?: unknown;
    calendarRecurrenceCancellation?: unknown;
    calendarRecurrenceReminderReceipt?: unknown;
    mutualOpportunityMessageRequest?: unknown;
    membershipInviteCode?: unknown;
    membershipInviteBatch?: unknown;
    mediaDeletionJob?: unknown;
  } | undefined;
  const staleDevSingleton =
    process.env.NODE_ENV !== "production" &&
    Boolean(existing) &&
    (typeof delegates?.courseRoomMessage === "undefined" ||
      typeof delegates?.classmatePostSave === "undefined" ||
      typeof delegates?.scheduleShareLink === "undefined" ||
      typeof delegates?.discoverActivity === "undefined" ||
      typeof delegates?.userLifePhoto === "undefined" ||
      typeof delegates?.courseCatalogSyncRun === "undefined" ||
      typeof delegates?.calendarRecurrenceCancellation === "undefined" ||
      typeof delegates?.calendarRecurrenceReminderReceipt === "undefined" ||
      typeof delegates?.mutualOpportunityMessageRequest === "undefined" ||
      typeof delegates?.membershipInviteCode === "undefined" ||
      typeof delegates?.membershipInviteBatch === "undefined" ||
      typeof delegates?.mediaDeletionJob === "undefined");

  if (existing && !staleDevSingleton) {
    return existing;
  }

  if (staleDevSingleton && existing) {
    void existing.$disconnect().catch(() => {});
  }

  const client = createPrismaClient();

  // The lazy proxy resolves through this slot on every property access. It must
  // be populated in production too; otherwise each `prisma.user`/`prisma.$transaction`
  // lookup constructs another pool and quickly exhausts database connections.
  globalForPrisma.prisma = client;

  return client;
}

function createPrismaProxy(): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, prop, receiver) {
      const client = getPrisma();
      const value = Reflect.get(client, prop, receiver) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(client) : value;
    },
  });
}

export const prisma = createPrismaProxy();
