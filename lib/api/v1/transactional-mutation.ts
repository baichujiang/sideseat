import "server-only";

import type { Prisma } from "@prisma/client";
import { v1Error, v1Success } from "@/lib/api/v1/http";
import { hashIdempotencyRequest, idempotencyRecordId, readIdempotencyKey } from "@/lib/api/v1/idempotency";
import { runV1Mutation, type V1MutationResult } from "@/lib/api/v1/mutation";
import { prisma } from "@/lib/db/prisma";

// Unlike a retry, an explicit receipt lookup may never acquire a new claim.
// In particular, keep the expired record untouched and skip cleanup hooks.
async function lookupReceipt(id: string, requestHash: string): Promise<Exclude<V1MutationResult<never>, { kind: "completed" }>> {
  const record = await prisma.apiIdempotencyRecord.findUnique({
    where: { id }, select: { expiresAt: true, requestHash: true, responseStatus: true, responseBody: true },
  });
  if (!record || record.expiresAt <= new Date()) return { kind: "not_found" };
  if (record.requestHash !== requestHash) return { kind: "conflict" };
  if (record.responseStatus === null || record.responseBody === null) return { kind: "in_progress" };
  return { kind: "replay", status: record.responseStatus, body: record.responseBody };
}

/** A local write and its receipt commit together. Only the original writer
 * runs post-commit work, after the database transaction has finished. */
export async function runTransactionalV1Mutation<T extends Prisma.InputJsonValue>(options: {
  request: Request;
  actorId: string;
  scope: string;
  requestBody: unknown;
  status: 200 | 201;
  replayOnly?: boolean;
  /** Independent, idempotent expiry work that must not nest a worker transaction. */
  finalizeExpired?: () => Promise<void>;
  execute: (tx: Prisma.TransactionClient) => Promise<T>;
  afterCommit?: (body: T) => Promise<void>;
  /** Omit receipt-only context from the initial response. */
  projectCompleted?: (body: T) => Prisma.InputJsonValue;
} & (
  | { projectReceipt?: never; onReplay?: (body: Prisma.JsonValue) => Promise<Prisma.JsonValue> }
  | { projectReceipt: (body: T) => Prisma.InputJsonValue; onReplay: (body: Prisma.JsonValue) => Promise<Prisma.JsonValue> }
)) {
  const { request } = options;
  const key = readIdempotencyKey(request);
  if (!key) return v1Error(request, {
    code: "IDEMPOTENCY_KEY_REQUIRED", message: "A valid Idempotency-Key header is required.",
    status: 422, field: "Idempotency-Key",
  });
  if (!options.replayOnly && options.finalizeExpired) {
    // This read only skips unnecessary expiry work. The authoritative claim,
    // request comparison and response write remain in one transaction.
    const receipt = await prisma.apiIdempotencyRecord.findUnique({
      where: { id: idempotencyRecordId(options.scope, options.actorId, key) },
      select: { expiresAt: true },
    });
    if (!receipt || receipt.expiresAt <= new Date()) await options.finalizeExpired();
  }
  const requestHash = hashIdempotencyRequest(options.requestBody);
  const result = options.replayOnly
    ? await lookupReceipt(idempotencyRecordId(options.scope, options.actorId, key), requestHash)
    : await runV1Mutation({
      actorId: options.actorId, scope: options.scope, key, requestHash,
      projectReceipt: options.projectReceipt,
      execute: async tx => ({ status: options.status, body: await options.execute(tx) }),
    });
  switch (result.kind) {
    case "completed":
      await options.afterCommit?.(result.body);
      return v1Success(options.projectCompleted ? options.projectCompleted(result.body) : result.body, {
        request, status: result.status,
      });
    case "replay":
      return v1Success(options.onReplay ? await options.onReplay(result.body) : result.body, {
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
      // Only a missing receipt allows a *confirmed* resubmission to reuse
      // the original key, which may still be committing on another connection.
      return v1Error(request, {
        code: "NOT_FOUND", message: "Resource not found.", status: 404,
        ...(options.replayOnly ? { field: "Idempotency-Key" } : {}),
      });
  }
}
