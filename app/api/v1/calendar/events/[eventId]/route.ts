import { z } from "zod";

import { requireV1User } from "@/lib/api/v1/auth";
import {
  CalendarSeriesConflict,
  deleteCalendarEventForUser,
  InvalidCalendarCategoryError,
  InvalidCalendarCompanionsError,
  type CalendarDeleteScope,
  type CalendarExceptionChoice,
  type CalendarUpdateScope,
  updateCalendarEventForUser,
} from "@/lib/api/v1/calendar-event-service";
import { parseV1Json, v1Error } from "@/lib/api/v1/http";
import { readIdempotencyKey } from "@/lib/api/v1/idempotency";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import { parseCalendarOccurrenceId } from "@/lib/calendar/calendar-occurrence-id";
import { calendarEventSchema, type CalendarEventInput } from "@/lib/validators/calendar";

export const dynamic = "force-dynamic";

const eventIdSchema = z.string().refine(
  (value) => z.string().cuid().safeParse(value).success || Boolean(parseCalendarOccurrenceId(value)),
  "Invalid calendar event identifier.",
);
const mutationScopeSchema = z.enum(["this", "future", "all"]);

function missingIdempotencyKey(request: Request) {
  return v1Error(request, {
    code: "IDEMPOTENCY_KEY_REQUIRED",
    message: "A valid Idempotency-Key header is required.",
    status: 422,
    field: "Idempotency-Key",
  });
}

class MissingCalendarEvent extends Error {}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const { eventId } = await params;
  if (!eventIdSchema.safeParse(eventId).success) {
    return v1Error(request, {
      code: "INVALID_REQUEST",
      message: "The event identifier is invalid.",
      status: 422,
      field: "eventId",
    });
  }
  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey) return missingIdempotencyKey(request);
  const check = request.headers.get("Idempotency-Replay-Only");
  if (check !== null && check !== "true") {
    return v1Error(request, { code: "INVALID_REQUEST", field: "Idempotency-Replay-Only",
      message: "Only true is valid for Idempotency-Replay-Only.", status: 422 });
  }
  const parsed = await parseV1Json(request, calendarEventSchema);
  if (!parsed.ok) return parsed.response;
  const values = parsed.data as CalendarEventInput;
  const rawScope = new URL(request.url).searchParams.get("scope") ?? "this";
  const parsedScope = mutationScopeSchema.safeParse(rawScope);
  if (!parsedScope.success) {
    return v1Error(request, {
      code: "INVALID_REQUEST",
      message: "scope must be this, future, or all.",
      status: 422,
      field: "scope",
    });
  }
  const scope: CalendarUpdateScope = parsedScope.data;
  const query = new URL(request.url).searchParams;
  const editRevision = query.get("editRevision") ?? undefined;
  if (editRevision !== undefined && !/^[a-f0-9]{64}$/.test(editRevision)) {
    return v1Error(request, { status: 422, code: "INVALID_REQUEST", field: "editRevision",
      message: "Use the edit revision of the event you opened." });
  }
  const mode = query.get("exceptions");
  const revision = query.get("revision");
  let exceptions: CalendarExceptionChoice | undefined;
  if (mode !== null || revision !== null) {
    if (scope !== "this" && mode === "review" && revision === null) {
      exceptions = { mode };
    } else if (scope !== "this" && mode === "detach" && revision && /^[a-f0-9]{64}$/.test(revision)) {
      exceptions = { mode, revision };
    } else {
      return v1Error(request, { status: 422, code: "INVALID_REQUEST", field: "exceptions",
        message: "Choose review, or detach with the reviewed revision, for a recurring series." });
    }
  }

  try {
    return await runTransactionalV1Mutation({
      request, actorId: auth.user.id, scope: `native-calendar-event-update:${eventId}`,
      requestBody: { values, scope, ...(exceptions && { exceptions }), ...(editRevision && { editRevision }) },
      status: 200, replayOnly: check === "true",
      execute: async tx => {
        const result = await updateCalendarEventForUser(tx, {
          eventId, userId: auth.user.id, values, exceptions, scope, editRevision,
        });
        // A missing event must roll back the claim. It is distinct from a missing receipt.
        if (!result) throw new MissingCalendarEvent();
        return result;
      },
    });
  } catch (cause) {
    if (cause instanceof MissingCalendarEvent) {
      return v1Error(request, { code: "NOT_FOUND", message: "The calendar event was not found.", status: 404 });
    }
    if (cause instanceof CalendarSeriesConflict) {
      return v1Error(request, { status: 409, code: "STATE_CONFLICT",
        field: cause.review ? "exceptions." + cause.review.revision : cause.stale ? "editRevision" : "repeat",
        message: cause.description(request.headers.get("Accept-Language")) });
    }
    if (cause instanceof InvalidCalendarCompanionsError) {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Some selected classmates can no longer be added.",
        status: 422,
        field: "withUserIds",
      });
    }
    if (cause instanceof InvalidCalendarCategoryError) {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Choose a valid calendar category.",
        status: 422,
        field: "categoryId",
      });
    }
    console.error("PATCH /api/v1/calendar/events/[eventId]", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar event could not be updated.",
      status: 500,
      retryable: true,
    });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const { eventId } = await params;
  if (!eventIdSchema.safeParse(eventId).success) {
    return v1Error(request, {
      code: "INVALID_REQUEST",
      message: "The event identifier is invalid.",
      status: 422,
      field: "eventId",
    });
  }
  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey) return missingIdempotencyKey(request);
  const check = request.headers.get("Idempotency-Replay-Only");
  if (check !== null && check !== "true") {
    return v1Error(request, { code: "INVALID_REQUEST", field: "Idempotency-Replay-Only",
      message: "Only true is valid for Idempotency-Replay-Only.", status: 422 });
  }
  const rawScope = new URL(request.url).searchParams.get("scope") ?? "this";
  const parsedScope = mutationScopeSchema.safeParse(rawScope);
  if (!parsedScope.success) {
    return v1Error(request, {
      code: "INVALID_REQUEST",
      message: "scope must be this, future, or all.",
      status: 422,
      field: "scope",
    });
  }
  const scope: CalendarDeleteScope = parsedScope.data;
  const editRevision = new URL(request.url).searchParams.get("editRevision") ?? undefined;
  if (editRevision !== undefined && !/^[a-f0-9]{64}$/.test(editRevision)) {
    return v1Error(request, { status: 422, code: "INVALID_REQUEST", field: "editRevision",
      message: "Use the edit revision of the event you opened." });
  }

  try {
    return await runTransactionalV1Mutation({
      request, actorId: auth.user.id, scope: `native-calendar-event-delete:${eventId}`,
      requestBody: { eventId, scope, ...(editRevision && { editRevision }) },
      status: 200, replayOnly: check === "true",
      execute: async tx => {
        const result = await deleteCalendarEventForUser(tx, {
          eventId, userId: auth.user.id, scope, editRevision,
        });
        // A missing event must roll back the claim. It is distinct from a missing receipt.
        if (!result) throw new MissingCalendarEvent();
        return result;
      },
    });
  } catch (cause) {
    if (cause instanceof MissingCalendarEvent) {
      return v1Error(request, { code: "NOT_FOUND", message: "The calendar event was not found.", status: 404 });
    }
    if (cause instanceof CalendarSeriesConflict) {
      return v1Error(request, { status: 409, code: "STATE_CONFLICT", field: cause.stale ? "editRevision" : "repeat",
        message: cause.description(request.headers.get("Accept-Language")) });
    }
    console.error("DELETE /api/v1/calendar/events/[eventId]", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar event could not be deleted.",
      status: 500,
      retryable: true,
    });
  }
}
