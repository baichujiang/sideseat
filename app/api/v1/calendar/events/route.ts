import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error } from "@/lib/api/v1/http";
import { readIdempotencyKey } from "@/lib/api/v1/idempotency";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import {
  consumeV1RateLimit,
  rateLimitHeaders,
  rateLimitSubject,
} from "@/lib/api/v1/rate-limit";
import { createCalendarEventForUser } from "@/lib/calendar/create-calendar-event";
import { calendarEventSchema, type CalendarEventInput } from "@/lib/validators/calendar";

export const dynamic = "force-dynamic";

const WRITE_LIMIT = 30;
const WRITE_WINDOW_MS = 60_000;

export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;

  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey) {
    return v1Error(request, {
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "A valid Idempotency-Key header is required.",
      status: 422,
      field: "Idempotency-Key",
    });
  }
  const parsed = await parseV1Json(request, calendarEventSchema);
  if (!parsed.ok) return parsed.response;
  const values = parsed.data as CalendarEventInput;

  const check = request.headers.get("Idempotency-Replay-Only");
  if (check !== null && check !== "true") {
    return v1Error(request, { code: "INVALID_REQUEST", field: "Idempotency-Replay-Only",
      message: "Only true is valid for Idempotency-Replay-Only.", status: 422 });
  }
  try {
    const rateLimit = await consumeV1RateLimit({
      scope: check ? "native-calendar-create-check" : "native-calendar-write",
      subject: rateLimitSubject(auth.user.id),
      limit: WRITE_LIMIT,
      windowMs: WRITE_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return v1Error(request, {
        code: "RATE_LIMITED",
        message: "Too many calendar changes were made. Try again shortly.",
        status: 429,
        retryable: true,
        headers: rateLimitHeaders(rateLimit),
      });
    }

    return await runTransactionalV1Mutation({
      request, actorId: auth.user.id, scope: "native-calendar-event-create",
      requestBody: values, status: 201, replayOnly: check === "true",
      execute: async tx => ({ count: await createCalendarEventForUser(auth.user, values, tx) }),
    });
  } catch (cause) {
    if (cause instanceof Error && cause.message === "INVALID_COMPANIONS") {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Some selected classmates can no longer be added.",
        status: 422,
        field: "withUserIds",
      });
    }
    if (cause instanceof Error && cause.message === "INVALID_CATEGORY") {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Choose a valid calendar category.",
        status: 422,
        field: "categoryId",
      });
    }
    console.error("POST /api/v1/calendar/events", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar event could not be created.",
      status: 500,
      retryable: true,
    });
  }
}
