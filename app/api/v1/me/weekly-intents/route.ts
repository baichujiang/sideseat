import { requirePersistentIntentSupport } from "@/lib/api/v1/persistent-intents";
import type { Prisma } from "@prisma/client";

import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import { weeklyIntentCreateSchema } from "@/lib/validators/weekly-intent";
import { isV2FeatureEnabled } from "@/lib/v2/feature-flags";
import {
  createWeeklyIntentInTransaction,
  loadCurrentWeeklyIntent,
  autoMatchAfterMutation,
  WeeklyIntentError,
} from "@/lib/v2/weekly-intents";

export const dynamic = "force-dynamic";

function unavailable(request: Request) {
  return v1Error(request, {
    code: "FEATURE_UNAVAILABLE",
    message: "Weekly Intent is not available.",
    status: 404,
  });
}

function domainError(request: Request, cause: WeeklyIntentError) {
  switch (cause.code) {
    case "WEEKLY_INTENT_LIMIT_REACHED":
      return v1Error(request, {
        code: "STATE_CONFLICT",
        message: "End an existing Weekly Intent before adding another.",
        status: 409,
      });
    case "WEEKLY_INTENT_COURSE_INVALID":
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Choose a current course from your courses.",
        status: 422,
        field: "courseId",
      });
    case "WEEKLY_INTENT_WINDOW_INVALID":
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Choose future timing, or leave time undecided.",
        status: 422,
        field: "timeWindows",
      });
    case "WEEKLY_INTENT_ACTIVITY_INVALID":
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Describe the concrete activity for this intention.",
        status: 422,
        field: "activityText",
      });
    case "WEEKLY_INTENT_SPORT_INVALID":
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Choose a concrete sport. Other sports need a short description.",
        status: 422,
        field: "sportTag",
      });
    case "WEEKLY_INTENT_STUDY_GOAL_INVALID":
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "A study goal can only be set for a study intention.",
        status: 422,
        field: "studyGoal",
      });
    case "WEEKLY_INTENT_TOGETHER_MODE_INVALID":
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Parallel mode is currently available only for study intentions.",
        status: 422,
        field: "togetherMode",
      });
    default:
      return v1Error(request, {
        code: "STATE_CONFLICT",
        message: "The Weekly Intent changed. Reload and try again.",
        status: 409,
      });
  }
}

export async function GET(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const unsupportedClient = requirePersistentIntentSupport(request);
  if (unsupportedClient) return unsupportedClient;
  try {
    return v1Success(await loadCurrentWeeklyIntent(auth.user.id), { request });
  } catch (cause) {
    console.error("GET /api/v1/me/weekly-intents", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "Weekly Intent could not be loaded.",
      status: 500,
      retryable: true,
    });
  }
}

export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const unsupportedClient = requirePersistentIntentSupport(request);
  if (unsupportedClient) return unsupportedClient;
  if (!isV2FeatureEnabled("v2WeeklyIntent")) {
    return unavailable(request);
  }
  const parsed = await parseV1Json(request, weeklyIntentCreateSchema);
  if (!parsed.ok) return parsed.response;
  if (parsed.data.automaticMatching && (!isV2FeatureEnabled("v2AutomaticMatching") || !isV2FeatureEnabled("v2MutualOpportunity"))) return unavailable(request);
  if (parsed.data.timePreference && !isV2FeatureEnabled("v2FlexibleTiming")) return unavailable(request);
  try {
    return await runTransactionalV1Mutation({
      request,
      actorId: auth.user.id,
      scope: "weekly-intent-create-v1",
      requestBody: parsed.data,
      status: 201,
      execute: async tx => (await createWeeklyIntentInTransaction(
        tx, auth.user.id, parsed.data,
      )) as unknown as Prisma.InputJsonValue,
      afterCommit: () => autoMatchAfterMutation(auth.user.id),
    });
  } catch (cause) {
    if (cause instanceof WeeklyIntentError) return domainError(request, cause);
    console.error("POST /api/v1/me/weekly-intents", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "Weekly Intent could not be created.",
      status: 500,
      retryable: true,
    });
  }
}
