import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { prisma } from "@/lib/db/prisma";
import { consumeV1RateLimit, getV1ClientIp, rateLimitHeaders, rateLimitSubject } from "@/lib/api/v1/rate-limit";
import { revokeNativeDevice, saveNativeDevice } from "@/lib/push/native-registration";
import {
  nativePushRegisterSchema,
  nativePushUnregisterSchema,
} from "@/lib/validators/native-push-device";

export const dynamic = "force-dynamic";

/** Register an APNs device token for the authenticated native client. */
export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;

  const parsed = await parseV1Json(request, nativePushRegisterSchema);
  if (!parsed.ok) return parsed.response;

  const result = await saveNativeDevice(auth.user.id, parsed.data, request.headers.get("user-agent"), "native");
  if (result === "stale") return v1Error(request, {
    status: 409, code: "STATE_CONFLICT", message: "This push registration is no longer current.",
  });
  if (result === "unauthorized") return v1Error(request, {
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
    const rate = await consumeV1RateLimit({
      scope: "push-revocation", subject: rateLimitSubject(getV1ClientIp(request)), limit: 120, windowMs: 60_000,
    });
    if (!rate.allowed) return v1Error(request, {
      status: 429, code: "RATE_LIMITED", message: "Please retry later.", retryable: true, headers: rateLimitHeaders(rate),
    });
    await revokeNativeDevice(parsed.data);
  } else {
    const auth = await requireV1User(request);
    if (!auth.ok) return auth.response;
    await prisma.nativePushDevice.deleteMany({ where: { userId: auth.user.id, token, installationHash: null } });
  }
  return v1Success({ removed: true }, { request });
}
