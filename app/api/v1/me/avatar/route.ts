import { MediaUploadRateLimitError } from "@/lib/media/upload-allowance";
import { MediaStorageUnavailableError } from "@/lib/media/private-blob";
import { queueMediaDeletion, processMediaDeletionJobs } from "@/lib/media/lifecycle";
import { Prisma } from "@prisma/client";

import { requireV1User } from "@/lib/api/v1/auth";
import { v1Error, v1Success } from "@/lib/api/v1/http";
import {
  claimIdempotency,
  completeIdempotency,
  hashIdempotencyRequest,
  idempotencyRecordId,
  lookupReceipt,
  readIdempotencyKey,
} from "@/lib/api/v1/idempotency";
import {
  consumeV1RateLimit,
  rateLimitHeaders,
  rateLimitSubject,
} from "@/lib/api/v1/rate-limit";
import { currentProfileDto, loadNativeCurrentProfile } from "@/lib/api/v1/profile-service";
import {
  isTrustedUserAvatarBlobUrl,
  userCustomAvatarBlobPrefix,
} from "@/lib/constants/avatars";
import { prisma } from "@/lib/db/prisma";
import {
  NativeImageUploadError,
  uploadNativeImage,
  validateNativeImageFile,
} from "@/lib/media/native-image-upload";

export const dynamic = "force-dynamic";

const PROFILE_MEDIA_WRITE_LIMIT = 12;
const PROFILE_MEDIA_WRITE_WINDOW_MS = 60_000;

function localeFromRequest(request: Request): "en" | "zh-CN" {
  const language = request.headers.get("accept-language")?.toLowerCase() ?? "";
  return language.startsWith("zh") ? "zh-CN" : "en";
}

class AvatarChanged extends Error {}

// Provider and ORM messages can include the image URL or the upload payload.
function uploadErrorKind(cause: unknown) {
  return cause instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,62}Error$/.test(cause.name)
    ? cause.name : "UnknownError";
}

function receiptAvatarUrl(body: Prisma.JsonValue) {
  // Both the original profile snapshot and the compact receipt carry this URL.
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const avatar = body.avatar;
  if (!avatar || typeof avatar !== "object" || Array.isArray(avatar)) return null;
  return typeof avatar.url === "string" ? avatar.url : null;
}

function avatarMutationResponse(
  request: Request,
  result:
    | { kind: "updated"; status: number; body: Prisma.InputJsonValue; oldAvatarUrl: string | null; nextAvatarUrl: string }
    | { kind: "conflict" }
    | { kind: "in_progress" },
) {
  switch (result.kind) {
    case "updated":
      return v1Success(result.body, { request, status: result.status });
    case "conflict":
      return v1Error(request, {
        code: "IDEMPOTENCY_CONFLICT",
        message: "This Idempotency-Key was already used for another request.",
        status: 409,
      });
    case "in_progress":
      return v1Error(request, {
        code: "REQUEST_IN_PROGRESS",
        message: "The matching request is still being processed.",
        status: 409,
        retryable: true,
        headers: { "Retry-After": "1" },
      });
  }
}

export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;

  const key = readIdempotencyKey(request);
  const replayOnly = request.headers.get("Idempotency-Replay-Only");
  if (replayOnly !== null && replayOnly !== "true") {
    return v1Error(request, {
      code: "INVALID_REQUEST", field: "Idempotency-Replay-Only", status: 422,
      message: "Only true is valid for Idempotency-Replay-Only.",
    });
  }
  if (!key) {
    return v1Error(request, {
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "A valid Idempotency-Key header is required.",
      status: 422,
      field: "Idempotency-Key",
    });
  }

  try {
    const rateLimit = await consumeV1RateLimit({
      scope: "native-profile-media-write",
      subject: rateLimitSubject(auth.user.id),
      limit: PROFILE_MEDIA_WRITE_LIMIT,
      windowMs: PROFILE_MEDIA_WRITE_WINDOW_MS,
    });
    if (!rateLimit.allowed) {
      return v1Error(request, {
        code: "RATE_LIMITED",
        message: "Too many profile photos were uploaded. Try again shortly.",
        status: 429,
        retryable: true,
        headers: rateLimitHeaders(rateLimit),
      });
    }

    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: "Choose a JPG, PNG, or WEBP image.",
        status: 422,
        field: "file",
      });
    }

    const image = await validateNativeImageFile(file);
    const locale = localeFromRequest(request);
    const scope = "native-profile-avatar-upload";
    const requestHash = hashIdempotencyRequest({
      contentType: image.contentType,
      width: image.width,
      height: image.height,
      byteSize: image.bytes.byteLength,
      bytes: image.bytes.toString("base64"),
    });
    let uploadedAvatarUrl: string | undefined;
    const write = () => prisma.$transaction(async (tx) => {
      await tx.apiIdempotencyRecord.deleteMany({ where: { expiresAt: { lt: new Date() } } });
      const claim = await claimIdempotency(tx, { scope, actorId: auth.user.id, key, requestHash });
      if (claim.kind !== "owner") return claim;

      const oldProfile = await tx.user.findUnique({
        where: { id: auth.user.id },
        select: { avatarUrl: true },
      });
      if (!oldProfile) throw new AvatarChanged();
      const uploaded = await uploadNativeImage({
        userId: auth.user.id,
        image,
        blobPrefix: userCustomAvatarBlobPrefix(auth.user.id),
        logScope: "v1/me/avatar",
      });
      uploadedAvatarUrl = uploaded.url;

      const profile = await tx.user.update({
        // A preset or another upload may have won while the file was in flight.
        // Refuse to overwrite it and use the same rollback cleanup as a failed write.
        where: { id: auth.user.id, avatarUrl: oldProfile.avatarUrl },
        data: { avatarUrl: uploaded.url },
        include: {
          lifePhotos: {
            orderBy: { sortOrder: "asc" },
            select: { id: true, url: true, sortOrder: true },
          },
          userLanguages: {
            orderBy: { tag: "asc" },
            select: { tag: true, proficiency: true },
          },
        },
      }).catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
          throw new AvatarChanged();
        }
        throw error;
      });
      const blockedCount = await tx.block.count({ where: { blockerId: auth.user.id } });
      const oldAvatarUrl = oldProfile.avatarUrl && isTrustedUserAvatarBlobUrl(auth.user.id, oldProfile.avatarUrl)
        ? oldProfile.avatarUrl : null;
      if (oldAvatarUrl) await queueMediaDeletion(tx, [oldAvatarUrl]);
      const body = {
        avatar: uploaded,
        profile: currentProfileDto(profile, { blockedCount, locale }),
      } satisfies Prisma.InputJsonObject;
      await completeIdempotency(tx, claim, {
        status: 201,
        body: { avatar: uploaded },
      });
      return {
        kind: "updated",
        status: 201,
        body,
        oldAvatarUrl,
        nextAvatarUrl: uploaded.url,
      } as const;
    }).catch(async (cause) => {
      if (uploadedAvatarUrl) {
        try {
          // Outside the failed transaction; keep the existing in-use reference check.
          await queueMediaDeletion(prisma, [uploadedAvatarUrl]);
          await processMediaDeletionJobs({ urls: [uploadedAvatarUrl] });
        } catch (cleanupCause) {
          console.error("Failed avatar upload cleanup remains unconfirmed", {
            error: uploadErrorKind(cleanupCause),
          });
        }
      }
      throw cause;
    });

    const result = replayOnly
      ? await lookupReceipt(prisma, idempotencyRecordId(scope, auth.user.id, key), requestHash)
      : await write();
    if (result.kind === "not_found") {
      return v1Error(request, {
        code: "NOT_FOUND", field: "Idempotency-Key", status: 404, message: "Avatar upload receipt not found.",
      });
    }
    if (result.kind === "replay") {
      const url = receiptAvatarUrl(result.body);
      if (!url || !isTrustedUserAvatarBlobUrl(auth.user.id, url)) throw new AvatarChanged();
      const profile = await loadNativeCurrentProfile({ user: auth.user, locale });
      if (!profile || profile.avatarUrl !== url) throw new AvatarChanged();
      // The exact validated bytes were matched by the claim. Never replay a
      // stored copy of profile details, even for receipts from older clients.
      const avatar = { url, contentType: image.contentType, width: image.width, height: image.height, byteSize: image.bytes.byteLength };
      return v1Success({ avatar, profile }, {
        request, status: result.status, headers: { "Idempotency-Replayed": "true" },
      });
    }
    const response = avatarMutationResponse(request, result);
    if (
      result.kind === "updated" &&
      result.oldAvatarUrl &&
      result.oldAvatarUrl !== result.nextAvatarUrl
    ) {
      try {
        await processMediaDeletionJobs({ urls: [result.oldAvatarUrl] });
      } catch {
        // The committed job will retry. Its delivery cannot undo this upload.
        console.error("Avatar saved. Deferred cleanup remains queued.");
      }
    }
    return response;
  } catch (cause) {
    if (cause instanceof AvatarChanged) {
      return v1Error(request, {
        code: "STATE_CONFLICT", message: "Your avatar changed. Refresh your profile before saving again.", status: 409,
      });
    }
    if (cause instanceof MediaUploadRateLimitError) return v1Error(request, { code: "RATE_LIMITED", message: cause.message, status: 429, retryable: true, headers: cause.headers });
    if (cause instanceof MediaStorageUnavailableError) return v1Error(request, { code: "INTERNAL_ERROR", message: cause.message, status: 503, retryable: true });
    if (cause instanceof NativeImageUploadError) {
      return v1Error(request, {
        code: "INVALID_REQUEST",
        message: cause.message,
        status: 422,
        field: cause.field,
      });
    }
    console.error("POST /api/v1/me/avatar", { error: uploadErrorKind(cause) });
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The profile photo could not be uploaded.",
      status: 500,
      retryable: true,
    });
  }
}
