import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error } from "@/lib/api/v1/http";
import { readIdempotencyKey } from "@/lib/api/v1/idempotency";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import {
  consumeV1RateLimit,
  rateLimitHeaders,
  rateLimitSubject,
} from "@/lib/api/v1/rate-limit";
import {
  createCalendarEventsBatchForUser,
  normalizeCalendarEventsBatch,
} from "@/lib/calendar/create-calendar-events-batch";
import { batchCalendarEventsSchema } from "@/lib/validators/calendar-natural";

export const dynamic = "force-dynamic";

const WRITE_LIMIT = 10;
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
  const parsed = await parseV1Json(request, batchCalendarEventsSchema);
  if (!parsed.ok) return parsed.response;
  const values = { events: normalizeCalendarEventsBatch(parsed.data.events) };
  const replayOnly = request.headers.get("Idempotency-Replay-Only");
  if (replayOnly !== null && replayOnly !== "true") {
    return v1Error(request, {
      code: "INVALID_REQUEST", field: "Idempotency-Replay-Only", status: 422,
      message: "Only true is valid for Idempotency-Replay-Only.",
    });
  }

  try {
    const rateLimit = await consumeV1RateLimit({
      scope: replayOnly ? "native-calendar-batch-check" : "native-calendar-batch-write",
      subject: rateLimitSubject(auth.user.id),
      limit: WRITE_LIMIT,
      windowMs: WRITE_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return v1Error(request, {
        code: "RATE_LIMITED",
        message: "Too many calendar batches were created. Try again shortly.",
        status: 429,
        retryable: true,
        headers: rateLimitHeaders(rateLimit),
      });
    }

    // Keep the original scope and normalized request hash for older receipts.
    // A check must never acquire a new claim, even after the receipt expires.
    return await runTransactionalV1Mutation({
      request, actorId: auth.user.id, scope: "native-calendar-event-batch-create",
      requestBody: values, status: 201, replayOnly: replayOnly === "true",
      execute: tx => createCalendarEventsBatchForUser(auth.user, values.events, tx),
    });
  } catch (cause) {
    if (cause instanceof Error && cause.message === "INVALID_COMPANIONS") {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Some selected classmates can no longer be added.",
        status: 422,
        field: "events.withUserIds",
      });
    }
    if (cause instanceof Error && cause.message === "INVALID_CATEGORY") {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Choose a valid calendar category.",
        status: 422,
        field: "events.categoryId",
      });
    }
    console.error("POST /api/v1/calendar/events/batch", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar events could not be created.",
      status: 500,
      retryable: true,
    });
  }
}
