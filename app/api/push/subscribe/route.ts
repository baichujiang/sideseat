import { requireOnboardedUser } from "@/lib/auth/guards";
import { getSessionUser } from "@/lib/auth/session";
import { pushLeaseExpiry } from "@/lib/push/lease";
import { prisma } from "@/lib/db/prisma";
import { error, ok, parseBody } from "@/lib/http";
import { pushSubscribeSchema, pushUnsubscribeSchema } from "@/lib/validators/push-subscription";

export async function POST(request: Request) {
  try {
    const user = await requireOnboardedUser();
    const raw = await request.json();
    const parsed = parseBody(raw, pushSubscribeSchema);
    if (!parsed.ok) {
      return error(parsed.error, 400);
    }
    const { endpoint, keys, userAgent } = parsed.data;
    const leaseExpiresAt = pushLeaseExpiry();

    await prisma.pushSubscription.upsert({
      where: { endpoint },
      create: {
        leaseExpiresAt,
        userId: user.id,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        userAgent: userAgent ?? request.headers.get("user-agent")?.slice(0, 512) ?? null,
      },
      update: {
        leaseExpiresAt,
        userId: user.id,
        p256dh: keys.p256dh,
        auth: keys.auth,
        userAgent: userAgent ?? request.headers.get("user-agent")?.slice(0, 512) ?? null,
      },
    });

    return ok({ saved: true }, { status: 201 });
  } catch (cause) {
    console.error(cause);
    return error("Unable to save push subscription.");
  }
}

// A service worker refresh can only renew the exact owner's subscription.
// It must neither claim a shared browser for another account nor recreate a
// deleted subscription. Only an explicit opt-in may do that.
export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user || user.isGuest || !user.onboardingComplete) return error("Sign in is required.", 401);
  const parsed = parseBody(await request.json().catch(() => null), pushSubscribeSchema);
  if (!parsed.ok) return error(parsed.error, 400);
  const { endpoint, keys } = parsed.data;
  const result = await prisma.pushSubscription.updateMany({
    where: { userId: user.id, endpoint, p256dh: keys.p256dh, auth: keys.auth },
    data: { leaseExpiresAt: pushLeaseExpiry() },
  });
  return ok({ saved: result.count === 1 });
}

export async function DELETE(request: Request) {
  try {
    const user = await requireOnboardedUser();
    const raw = await request.json();
    const parsed = parseBody(raw, pushUnsubscribeSchema);
    if (!parsed.ok) {
      return error(parsed.error, 400);
    }

    await prisma.pushSubscription.deleteMany({
      where: { userId: user.id, endpoint: parsed.data.endpoint },
    });

    return ok({ removed: true });
  } catch (cause) {
    console.error(cause);
    return error("Unable to remove push subscription.");
  }
}
