import { signAccessToken } from "@/lib/auth/access-token";
import { isDatabaseUnreachable, warnDatabaseUnreachableThrottled } from "@/lib/db/prisma-errors";
import { prisma } from "@/lib/db/prisma";
import { error, ok } from "@/lib/http";
import { createHash } from "crypto";
import { cookies } from "next/headers";

import {
  LEGACY_SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from "@/lib/constants/app";

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Exchange refresh cookie for a new in-memory access JWT.
 * App startup calls this with credentials; 401 → client should send user to login.
 */
export async function POST() {
  try {
    const cookieStore = await cookies();
    const raw =
      cookieStore.get(REFRESH_COOKIE_NAME)?.value ?? cookieStore.get(LEGACY_SESSION_COOKIE_NAME)?.value ?? null;

    if (!raw) {
      return error("Not authenticated.", 401);
    }

    const tokenHash = hashToken(raw);
    const now = new Date();
    const active = { tokenHash, clientKind: "WEB" as const, revokedAt: null, expiresAt: { gt: now } };
    const user = await prisma.user.findFirst({
      where: { sessions: { some: active } },
      select: {
        id: true, isGuest: true, onboardingComplete: true,
        sessions: { where: active, select: { id: true }, take: 1 },
      },
    });
    const session = user?.sessions[0];
    if (!user || !session) {
      cookieStore.delete(REFRESH_COOKIE_NAME);
      cookieStore.delete(LEGACY_SESSION_COOKIE_NAME);
      await prisma.session.deleteMany({ where: { tokenHash, clientKind: "WEB", expiresAt: { lte: now } } });
      return error("Session expired.", 401);
    }

    const { token: accessToken, expiresIn } = await signAccessToken(user.id, { kind: "WEB", sessionId: session.id });
    return ok({
      accessToken,
      expiresIn,
      userId: user.id,
      onboardingComplete: user.onboardingComplete,
      isGuest: user.isGuest,
    });
  } catch (cause) {
    if (isDatabaseUnreachable(cause)) {
      warnDatabaseUnreachableThrottled("POST /api/auth/refresh");
      return error(
        "Cannot connect to the database. Check DATABASE_URL and that your Neon project is awake.",
        503,
      );
    }
    console.error(cause);
    throw cause;
  }
}
