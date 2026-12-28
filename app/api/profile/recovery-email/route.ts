import { Prisma } from "@prisma/client";
import { consumeV1RateLimit, rateLimitSubject } from "@/lib/api/v1/rate-limit";
import { sendEmailOtp } from "@/lib/auth/email-otp";
import { verifyPassword } from "@/lib/auth/password";
import { bindRecoveryEmail } from "@/lib/auth/recovery-email";
import { getSessionUser } from "@/lib/auth/session";
import { recoveryReminder } from "@/lib/auth/recovery-transition";
import { prisma } from "@/lib/db/prisma";
import { error, ok } from "@/lib/http";
import { loginEmailChangeSchema, loginEmailSendOtpSchema } from "@/lib/validators/profile";
import { z } from "zod";

export const dynamic = "force-dynamic";
const sendSchema = loginEmailSendOtpSchema.extend({ currentPassword: z.string().min(1) });
const unauthorized = () => error("Sign in to manage recovery.", 401);

export async function GET() {
  const user = await getSessionUser();
  if (!user || user.isGuest) return unauthorized();
  const transitionEndsAt = await recoveryReminder(prisma, user);
  return ok({ email: user.recoveryEmailVerifiedAt ? user.recoveryEmail : null,
    ...(transitionEndsAt && { transitionEndsAt }) },
    { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user || user.isGuest) return unauthorized();
  const parsed = sendSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return error("Enter an email and current password.", 422);
  const rate = await consumeV1RateLimit({ scope: "bind-recovery", subject: rateLimitSubject(user.id),
    limit: 8, windowMs: 60 * 60 * 1000 });
  if (!rate.allowed) return error("Try again later.", 429);
  if (!await verifyPassword(parsed.data.currentPassword, user.hashedPassword)) {
    return error("Check your current password.", 403);
  }
  const sent = await sendEmailOtp(parsed.data.email, "bind_recovery", user);
  return sent.ok ? ok({ sent: true }) : error("Could not send code.", sent.status ?? 503);
}

export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user || user.isGuest) return unauthorized();
  const parsed = loginEmailChangeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return error("Enter the email and six-digit code.", 422);
  const { email, code } = parsed.data;
  try {
    if (!await bindRecoveryEmail(user, email, code)) return error("Invalid or expired code.", 400);
    return ok({ email });
  } catch (cause) {
    if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === "P2002") {
      return error("This address is unavailable.", 409);
    }
    return error("Please try again.", 503);
  }
}
