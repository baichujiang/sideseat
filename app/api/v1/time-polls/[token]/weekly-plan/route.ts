import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Success } from "@/lib/api/v1/http";
import { changeWeeklyPlan, getWeeklyPlan, weeklyFailure } from "@/lib/api/v1/weekly-plan-service";
import { weeklyPlanChange } from "@/lib/time-polls/weekly-plan";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ token: string }> };

export async function GET(request: Request, context: Context) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  try { return v1Success(await getWeeklyPlan(auth.user.id, (await context.params).token), { request }); }
  catch (cause) { return weeklyFailure(request, cause); }
}

export async function POST(request: Request, context: Context) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const body = await parseV1Json(request, weeklyPlanChange);
  if (!body.ok) return body.response;
  try { return v1Success(await changeWeeklyPlan(auth.user.id, (await context.params).token, body.data), { request }); }
  catch (cause) { return weeklyFailure(request, cause); }
}
