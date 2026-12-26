import { error, ok } from "@/lib/http";
import { reconcilePlus } from "@/lib/membership/plus-reconcile";
import { runObservedCron } from "@/lib/ops/cron-observability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return error("Unauthorized.", 401);
  try {
    return ok(await runObservedCron("plus-reconcile", () => reconcilePlus()));
  } catch {
    return error("Plus reconciliation failed.", 500);
  }
}
