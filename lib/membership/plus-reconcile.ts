import "server-only";
import { prisma } from "@/lib/db/prisma";
import { PLUS_PRODUCT_ID } from "./plus-config";
import { applyVerifiedCharge } from "./plus-ledger";
import { verifyLatestSubscription, type PlusCharge } from "./plus-storekit";

const HOUR = 3_600_000;
const LIMIT = 24;
const PARALLEL = 3;
const BUDGET_MS = 180_000;

type Candidate = Pick<PlusCharge, "environment" | "transactionId" | "originalTransactionId" | "appAccountToken"> & {
  updatedAt: Date;
};

// Backstop for missing Apple server notifications. This never starts a purchase.
// Rotate through active and recently ended chains, including recent refunds.
// updatedAt records the attempt, signedAt alone orders Apple's decisions.
export async function duePlusSubscriptions(started = Date.now()) {
  const recent = new Date(started - 7 * 24 * HOUR);
  const due = new Date(started - 6 * HOUR);
  const sandbox = (process.env.STOREKIT_PLUS_SANDBOX_USER_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
  return prisma.$queryRaw<Candidate[]>`
    WITH latest AS (
      SELECT DISTINCT ON (t.environment, t."originalTransactionId")
        t.environment, t."transactionId", t."originalTransactionId", t."updatedAt", s."appAccountToken"
      FROM "StoreKitPlusTransaction" t
      JOIN "StoreKitPlusSubscription" s USING (environment, "originalTransactionId")
      JOIN "StoreKitPlusAccount" a USING ("appAccountToken")
      WHERE t."productId" = ${PLUS_PRODUCT_ID} AND t."expiresAt" >= ${recent}
        AND (t.environment = 'Production' OR (t.environment = 'Sandbox' AND a."userId" = ANY(${sandbox}::text[])))
      ORDER BY t.environment, t."originalTransactionId", t."purchaseDate" DESC, t."signedAt" DESC
    )
    SELECT * FROM latest WHERE "updatedAt" <= ${due}
    ORDER BY "updatedAt", environment, "originalTransactionId" LIMIT ${LIMIT}`;
}

export async function reconcilePlus(candidates?: Candidate[]) {
  const started = Date.now();
  const rows = candidates ?? await duePlusSubscriptions(started);
  let attempted = 0, failed = 0;
  for (let offset = 0; offset < Math.min(rows.length, LIMIT); offset += PARALLEL) {
    // Apple's SDK has separate 30 s timeouts for the API and certificate checks.
    if (Date.now() - started >= BUDGET_MS) throw new Error("Plus reconciliation timed out.");
    const results = await Promise.allSettled(rows.slice(offset, Math.min(offset + PARALLEL, LIMIT)).map(async row => {
      // Compare and set prevents overlapping invocations and recently updated
      // notifications from double-consuming the quota. Never hold a DB lock over HTTP.
      const claimed = await prisma.storeKitPlusTransaction.updateMany({
        where: { environment: row.environment, transactionId: row.transactionId, updatedAt: row.updatedAt },
        data: { updatedAt: new Date() },
      });
      if (claimed.count !== 1) return;
      attempted++;
      const current = await verifyLatestSubscription(row);
      await applyVerifiedCharge(current);
    }));
    failed += results.filter(result => result.status === "rejected").length;
  }
  if (failed) throw new Error("Plus reconciliation failed.");
  return { attempted };
}
