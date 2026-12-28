import { recoveryReminder } from "@/lib/auth/recovery-transition";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";
import { error, ok } from "@/lib/http";

export const dynamic = "force-dynamic";

// The workspace only needs notice eligibility. Do not fetch a recovery
// address into pages where the person has not opened account settings.
export async function GET() {
  const user = await getSessionUser();
  if (!user || user.isGuest) return error("Sign in to manage recovery.", 401);
  return ok({ transitionEndsAt: await recoveryReminder(prisma, user) },
    { headers: { "Cache-Control": "private, no-store" } });
}
