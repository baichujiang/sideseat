import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { readIdempotencyKey } from "@/lib/api/v1/idempotency";
import { consumeV1RateLimit, rateLimitHeaders, rateLimitSubject } from "@/lib/api/v1/rate-limit";
import { performPollSafetyAction, pollSafetySchema } from "@/lib/api/v1/time-poll-safety";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const { token } = await params;
  const unavailable = () => v1Error(request, { status: 404, code: "NOT_FOUND", message: "Plan unavailable." });
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return unavailable();
  const key = readIdempotencyKey(request);
  if (!key) return v1Error(request, {
    status: 422, code: "IDEMPOTENCY_KEY_REQUIRED", message: "A valid Idempotency-Key header is required.", field: "Idempotency-Key",
  });
  const parsed = await parseV1Json(request, pollSafetySchema);
  if (!parsed.ok) return parsed.response;
  try {
    const rate = await consumeV1RateLimit({
      scope: "time-poll-safety-" + parsed.data.action, subject: rateLimitSubject(auth.user.id), limit: 20, windowMs: 60_000,
    });
    if (!rate.allowed) return v1Error(request, {
      status: 429, code: "RATE_LIMITED", message: "Too many requests. Please retry shortly.",
      retryable: true, headers: rateLimitHeaders(rate),
    });
    const result = await performPollSafetyAction(auth.user.id, token, parsed.data, key);
    switch (result.kind) {
      case "completed": return v1Success(result.body, { request, status: result.status });
      case "replay": return v1Success(result.body, { request, status: result.status, headers: { "Idempotency-Replayed": "true" } });
      case "not_found": return unavailable();
      case "conflict": return v1Error(request, {
        code: "IDEMPOTENCY_CONFLICT", status: 409, message: "This identifier was already used for a different request.",
      });
      case "in_progress": return v1Error(request, {
        code: "REQUEST_IN_PROGRESS", status: 409, message: "This request is still in progress.",
        retryable: true, headers: { "Retry-After": "1" },
      });
    }
  } catch {
    return v1Error(request, { code: "INTERNAL_ERROR", message: "The safety action could not be completed.", status: 500, retryable: true });
  }
}
