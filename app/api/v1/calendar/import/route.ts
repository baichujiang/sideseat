import { z } from "zod";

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
  CalendarIcsImportError,
  MAX_ICS_IMPORT_BYTES,
  persistCalendarIcsImport,
  prepareCalendarIcsImport,
} from "@/lib/calendar/import-ics-events";

export const dynamic = "force-dynamic";

const importSchema = z.object({
  ics: z.string().min(1).max(MAX_ICS_IMPORT_BYTES),
});

const WRITE_LIMIT = 5;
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

  const parsed = await parseV1Json(request, importSchema);
  if (!parsed.ok) return parsed.response;

  const replayOnly = request.headers.get("Idempotency-Replay-Only");
  if (replayOnly !== null && replayOnly !== "true") {
    return v1Error(request, {
      code: "INVALID_REQUEST", field: "Idempotency-Replay-Only", status: 422,
      message: "Only true is valid for Idempotency-Replay-Only.",
    });
  }

  // A receipt still describes the original write if its dates have since
  // moved outside the import window. Only prepare events for a new write.
  let prepared: ReturnType<typeof prepareCalendarIcsImport> | undefined;
  try {
    if (!replayOnly) prepared = prepareCalendarIcsImport(parsed.data.ics);
  } catch (cause) {
    if (cause instanceof CalendarIcsImportError) {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: cause.message,
        status: 422,
        field: "ics",
      });
    }
    console.error("POST /api/v1/calendar/import parse", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar could not be read.",
      status: 500,
      retryable: true,
    });
  }

  try {
    const rateLimit = await consumeV1RateLimit({
      scope: replayOnly ? "native-calendar-import-check" : "native-calendar-import",
      subject: rateLimitSubject(auth.user.id),
      limit: WRITE_LIMIT,
      windowMs: WRITE_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return v1Error(request, {
        code: "RATE_LIMITED",
        message: "Too many calendar imports were requested. Try again shortly.",
        status: 429,
        retryable: true,
        headers: rateLimitHeaders(rateLimit),
      });
    }

    return await runTransactionalV1Mutation({
      request, actorId: auth.user.id, scope: "native-calendar-import",
      requestBody: parsed.data, status: 201, replayOnly: replayOnly === "true",
      execute: tx => {
        if (!prepared) throw new Error("Missing prepared calendar import.");
        return persistCalendarIcsImport(tx, auth.user.id, prepared);
      },
    });
  } catch (cause) {
    console.error("POST /api/v1/calendar/import", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar could not be imported.",
      status: 500,
      retryable: true,
    });
  }
}
