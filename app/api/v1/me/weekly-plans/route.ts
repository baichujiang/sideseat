import { requireV1User } from "@/lib/api/v1/auth";
import { v1Success } from "@/lib/api/v1/http";
import { listWeeklyPlans, weeklyFailure } from "@/lib/api/v1/weekly-plan-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  try { return v1Success(await listWeeklyPlans(auth.user.id), { request }); }
  catch (cause) { return weeklyFailure(request, cause); }
}
