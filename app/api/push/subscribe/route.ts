import { randomUUID } from "node:crypto";
import { z } from "zod";

import { lockWebPushSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";
import { error, ok, parseBody } from "@/lib/http";
import { pushLeaseExpiry } from "@/lib/push/lease";
import { isSupportedWebPushDestination, pushSubscribeSchema, pushUnsubscribeSchema } from "@/lib/validators/push-subscription";

// This is the account displayed when the user clicked. It is a stale-tab
// guard, never a source of identity. Older foreground renewals can still
// refresh an existing registration, but cannot activate or remove one.
const userId = z.string().min(1);
const enable = pushSubscribeSchema.extend({ userId });
const renew = pushSubscribeSchema.extend({ userId: userId.optional() });
const disable = pushUnsubscribeSchema.extend({ userId: userId.optional() });

function accountChanged() {
  return error("Your account has changed. Refresh the page.", 409, "STATE_CONFLICT");
}

async function change(request: Request, action: "enable" | "renew" | "disable") {
  // Read the body before taking a database connection or locking a session.
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return error("Expected JSON.", 415);
  }
  const body: unknown = await request.json().catch(() => null);
  try {
    return await prisma.$transaction(async tx => {
      const session = await lockWebPushSession(tx, request);
      if (!session) return error("Sign in is required.", 401);
      const expected = request.headers.get("x-sideseat-web-session");
      if ((action !== "renew" || expected !== null) && expected !== session.sessionId) return accountChanged();

      if (action === "disable") {
        const parsed = parseBody(body, disable);
        if (!parsed.ok) return error(parsed.error, 400);
        if (parsed.data.userId && parsed.data.userId !== session.userId) return accountChanged();
        // A paused pre-migration row may be removed by its owner. Never
        // remove an active binding associated with a different browser.
        await tx.pushSubscription.deleteMany({ where: {
          userId: session.userId, endpoint: parsed.data.endpoint,
          OR: [{ sessionId: session.sessionId }, { sessionId: null }],
        } });
        return ok({ removed: true });
      }

      const parsed = parseBody(body, action === "enable" ? enable : renew);
      if (!parsed.ok) return error(parsed.error, 400);
      if (parsed.data.userId && (expected === null || parsed.data.userId !== session.userId)) return accountChanged();
      const { endpoint, keys, userAgent } = parsed.data;
      const binding = { ...session, endpoint, p256dh: keys.p256dh, auth: keys.auth };
      if (!isSupportedWebPushDestination(binding)) {
        return action === "renew" ? ok({ saved: false }) : error("Unsupported push subscription.", 400);
      }

      if (action === "renew") {
        // Never create, transfer, or revive a suspended or expired binding.
        const result = await tx.pushSubscription.updateMany({
          where: { ...binding, leaseExpiresAt: { gt: new Date() } },
          data: { leaseExpiresAt: pushLeaseExpiry() },
        });
        return ok({ saved: result.count === 1 });
      }

      // Each explicit opt-in starts a fresh registration. An outstanding
      // reminder or provider response for the old id cannot follow it.
      const values = {
        ...binding, id: randomUUID(), createdAt: new Date(), leaseExpiresAt: pushLeaseExpiry(),
        userAgent: userAgent ?? request.headers.get("user-agent")?.slice(0, 512) ?? null,
      };
      await tx.pushSubscription.upsert({ where: { endpoint }, create: values, update: values });
      return ok({ saved: true }, { status: 201 });
    });
  } catch {
    // Database exceptions may include the browser endpoint and both keys.
    return error("Unable to update push subscription.", 503);
  }
}

export function POST(request: Request) {
  return change(request, "enable");
}

export function PATCH(request: Request) {
  return change(request, "renew");
}

export function DELETE(request: Request) {
  return change(request, "disable");
}
