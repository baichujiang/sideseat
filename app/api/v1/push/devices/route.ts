import { createHash } from "node:crypto";
import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { prisma } from "@/lib/db/prisma";
import { defaultApnsEnvironment } from "@/lib/push/apns-env";
import {
  nativePushRegisterSchema,
  nativePushUnregisterSchema,
} from "@/lib/validators/native-push-device";

export const dynamic = "force-dynamic";

function revokeDigest(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

/** Register an APNs device token for the authenticated native client. */
export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;

  const parsed = await parseV1Json(request, nativePushRegisterSchema);
  if (!parsed.ok) return parsed.response;

  const { token, platform, environment, userAgent, revocationKey, deviceId } = parsed.data;
  const revocationHash = revocationKey ? revokeDigest(revocationKey) : null;
  const resolvedEnvironment = environment ?? defaultApnsEnvironment();
  const saved = await prisma.$transaction(async (tx) => {
    if (platform === "ios") {
      // Hold the session until the binding is written. A concurrent password
      // change either removes it afterwards or wins before this check.
      const active = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Session"
        WHERE "userId" = ${auth.user.id} AND "clientKind" = 'IOS'
          AND "revokedAt" IS NULL AND "expiresAt" > (NOW() AT TIME ZONE 'UTC')
          AND (${deviceId ?? null}::text IS NULL OR "deviceId" = ${deviceId ?? null})
        LIMIT 1 FOR SHARE`;
      if (!active.length) return false;
    }
    await tx.nativePushDevice.upsert({
      where: { token },
      create: {
        userId: auth.user.id,
        revocationHash,
        token,
        platform,
        environment: resolvedEnvironment,
        userAgent: userAgent ?? request.headers.get("user-agent")?.slice(0, 512) ?? null,
      },
      update: {
        userId: auth.user.id,
        revocationHash,
        platform,
        environment: resolvedEnvironment,
        userAgent: userAgent ?? request.headers.get("user-agent")?.slice(0, 512) ?? null,
      },
    });
    return true;
  });
  if (!saved) return v1Error(request, {
    status: 401, code: "AUTHENTICATION_REQUIRED", message: "Sign in again to enable notifications.",
  });
  return v1Success({ saved: true }, { request, status: 201 });
}

/** Offline logout keeps only this registration's removal capability. A new
 * registration replaces the digest, so delayed cleanup cannot remove it. */
export async function DELETE(request: Request) {
  const parsed = await parseV1Json(request, nativePushUnregisterSchema);
  if (!parsed.ok) return parsed.response;
  const { token, revocationKey } = parsed.data;
  if (revocationKey) {
    await prisma.nativePushDevice.deleteMany({ where: { token, revocationHash: revokeDigest(revocationKey) } });
  } else {
    const auth = await requireV1User(request);
    if (!auth.ok) return auth.response;
    await prisma.nativePushDevice.deleteMany({ where: { userId: auth.user.id, token } });
  }
  return v1Success({ removed: true }, { request });
}
