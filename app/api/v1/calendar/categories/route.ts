import { requireV1User } from "@/lib/api/v1/auth";
import {
  calendarCategoryDomainError,
  limitCalendarCategoryWrite,
  requireCalendarCategoryIdempotencyKey,
} from "@/lib/api/v1/calendar-category-route";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import {
  createCalendarCategoryForUser,
  listCalendarCategoriesForUser,
  normalizeCalendarCategoryCreateInput,
} from "@/lib/calendar/calendar-category-service";
import { ensureUserCalendarCategories } from "@/lib/calendar/default-user-calendar-categories";
import { prisma } from "@/lib/db/prisma";
import { calendarCategoryCreateSchema } from "@/lib/validators/calendar";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  try {
    const categories = await listCalendarCategoriesForUser(prisma, auth.user.id);
    return v1Success({ categories }, { request });
  } catch (cause) {
    console.error("GET /api/v1/calendar/categories", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendars could not be loaded.",
      status: 500,
      retryable: true,
    });
  }
}

export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const idempotency = requireCalendarCategoryIdempotencyKey(request);
  if (!idempotency.ok) return idempotency.response;
  const check = request.headers.get("Idempotency-Replay-Only");
  if (check !== null && check !== "true") {
    return v1Error(request, { code: "INVALID_REQUEST", field: "Idempotency-Replay-Only",
      message: "Only true is valid for Idempotency-Replay-Only.", status: 422 });
  }
  const parsed = await parseV1Json(request, calendarCategoryCreateSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const input = normalizeCalendarCategoryCreateInput(parsed.data);
    const userId = auth.user.id;
    if (!check) {
      const limited = await limitCalendarCategoryWrite(request, userId);
      if (limited) return limited;
    }
    return await runTransactionalV1Mutation({
      request, actorId: userId, requestBody: input, status: 201, replayOnly: check === "true",
      scope: "native-calendar-category:create",
      finalizeExpired: () => ensureUserCalendarCategories(prisma, userId).then(() => {}),
      execute: tx => createCalendarCategoryForUser(tx, { userId, input }),
      projectReceipt: category => ({ id: category.id }),
      onReplay: async receipt => {
        const id = receipt && typeof receipt === "object" && !Array.isArray(receipt) && receipt.id;
        const current = typeof id === "string" && await prisma.userCalendarCategory.findFirst({
          where: { userId, id },
          select: { id: true, name: true, color: true, sortOrder: true, presetKey: true, icsSubscriptionUrl: true },
        });
        if (!current) throw new RemovedCategory();
        return current;
      },
    });
  } catch (cause) {
    if (cause instanceof RemovedCategory) {
      return v1Error(request, { code: "NOT_FOUND", field: "categoryId",
        message: "The calendar was removed after creation.", status: 404 });
    }
    const domainError = calendarCategoryDomainError(request, cause);
    if (domainError) return domainError;
    console.error("POST /api/v1/calendar/categories", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar could not be created.",
      status: 500,
      retryable: true,
    });
  }
}

class RemovedCategory extends Error {}
