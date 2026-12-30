import "server-only";

import type { Prisma } from "@prisma/client";
import { v1Error, v1Success } from "@/lib/api/v1/http";
import { hashIdempotencyRequest, readIdempotencyKey } from "@/lib/api/v1/idempotency";
import { runV1Mutation } from "@/lib/api/v1/mutation";

/** A local write and its receipt commit together. Only the original writer
 * runs post-commit work, after the database transaction has finished. */
export async function runTransactionalV1Mutation<T extends Prisma.InputJsonValue>(options: {
  request: Request;
  actorId: string;
  scope: string;
  requestBody: unknown;
  status: 200 | 201;
  execute: (tx: Prisma.TransactionClient) => Promise<T>;
  afterCommit?: (body: T) => Promise<void>;
}) {
  const { request } = options;
  const key = readIdempotencyKey(request);
  if (!key) return v1Error(request, {
    code: "IDEMPOTENCY_KEY_REQUIRED", message: "A valid Idempotency-Key header is required.",
    status: 422, field: "Idempotency-Key",
  });
  const result = await runV1Mutation({
    actorId: options.actorId, scope: options.scope, key,
    requestHash: hashIdempotencyRequest(options.requestBody),
    execute: async tx => ({ status: options.status, body: await options.execute(tx) }),
  });
  switch (result.kind) {
    case "completed":
      await options.afterCommit?.(result.body);
      return v1Success(result.body, { request, status: result.status });
    case "replay":
      return v1Success(result.body, {
        request, status: result.status, headers: { "Idempotency-Replayed": "true" },
      });
    case "conflict":
      return v1Error(request, {
        code: "IDEMPOTENCY_CONFLICT", message: "Idempotency key was reused with a different body.", status: 409,
      });
    case "in_progress":
      return v1Error(request, {
        code: "REQUEST_IN_PROGRESS", message: "The same request is still in progress.",
        status: 409, retryable: true, headers: { "Retry-After": "1" },
      });
    case "not_found":
      return v1Error(request, { code: "NOT_FOUND", message: "Resource not found.", status: 404 });
  }
}
