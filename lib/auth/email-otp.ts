import "server-only";
import { createHash, randomInt } from "crypto";
import type { User } from "@prisma/client";
import { consumeV1RateLimit, rateLimitSubject } from "@/lib/api/v1/rate-limit";

import { EMAIL_OTP_ERROR_CODES } from "@/lib/auth/email-otp-error-codes";
import { emailDeliveryConfigured } from "@/lib/email/resend";
import { sendLoginEmailChangeCodeEmail } from "@/lib/email/send-login-email-change-code";
import { sendPasswordResetCodeEmail } from "@/lib/email/send-password-reset-code";
import { sendSignupVerificationCodeEmail } from "@/lib/email/send-signup-verification-code";
import { prisma } from "@/lib/db/prisma";

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_SENDS_PER_HOUR = 8;

function otpPepper(): string {
  return process.env.SESSION_SECRET ?? process.env.ACCESS_TOKEN_SECRET ?? "dev-otp-pepper-change-me";
}

// A code belongs to a single purpose and a specific account binding, even if an
// address is later reused or moved back to the same account.
type Binding = Pick<User, "id" | "recoveryEmailVerifiedAt" | "hashedPassword">;
export function hashEmailOtp(email: string, code: string, purpose: EmailOtpPurpose, owner?: Binding): string {
  const values = [otpPepper(), purpose, email, code, owner?.id, owner?.recoveryEmailVerifiedAt, owner?.hashedPassword];
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

// Keep an abandoned challenge from retaining a user's mailbox after deletion.
export function emailOtpKey(email: string): string {
  return createHash("sha256").update(JSON.stringify([otpPepper(), "email-otp", email])).digest("hex");
}

function sixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export type EmailOtpPurpose = "signup" | "change_email" | "bind_recovery" | "reset_password";

export async function sendEmailOtp(
  email: string,
  purpose: EmailOtpPurpose,
  owner?: Binding,
): Promise<{ ok: true } | { ok: false; error: string; status?: number; code: string }> {
  if (purpose !== "signup" && !owner) throw new Error("Missing code owner");
  const recent = await consumeV1RateLimit({ scope: "email-send-" + purpose, subject: rateLimitSubject(email),
    limit: MAX_SENDS_PER_HOUR, windowMs: 60 * 60 * 1000 });
  if (!recent.allowed) {
    return {
      ok: false,
      error: "Too many codes sent. Try again in an hour.",
      status: 429,
      code: EMAIL_OTP_ERROR_CODES.RATE_LIMITED,
    };
  }

  const key = emailOtpKey(email);
  await prisma.emailOtpChallenge.deleteMany({ where: { email: key, purpose } });

  const code = sixDigitCode();
  const codeHash = hashEmailOtp(email, code, purpose, owner);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  const issued = await prisma.emailOtpChallenge.create({
    data: {
      email: key,
      codeHash,
      purpose,
      expiresAt,
    },
  });

  const mailed =
    purpose === "signup"
      ? await sendSignupVerificationCodeEmail({ email, code })
      : purpose === "change_email" || purpose === "bind_recovery"
        ? await sendLoginEmailChangeCodeEmail({ email, code, recovery: purpose === "bind_recovery" })
        : await sendPasswordResetCodeEmail({ email, code });
  if (mailed.sent) {
    return { ok: true };
  }

  console.error("[email OTP] delivery failed", purpose);
  await prisma.emailOtpChallenge.deleteMany({ where: { id: issued.id } });
  const configured = emailDeliveryConfigured();
  return {
    ok: false,
    error: configured
      ? "Could not send email. Try again later."
      : "Email is not configured on this server. Set RESEND_API_KEY and EMAIL_FROM.",
    status: 503,
    code: configured
      ? EMAIL_OTP_ERROR_CODES.EMAIL_SEND_FAILED
      : EMAIL_OTP_ERROR_CODES.EMAIL_NOT_CONFIGURED,
  };
}

export async function sendEmailSignupOtp(email: string) {
  return sendEmailOtp(email, "signup");
}

export async function verifyEmailOtp(
  email: string,
  code: string,
  purpose: EmailOtpPurpose,
  owner?: Binding,
): Promise<boolean> {
  if (purpose !== "signup" && !owner) return false;
  const attempts = await consumeV1RateLimit({ scope: "email-check-" + purpose, subject: rateLimitSubject(email),
    limit: 10, windowMs: OTP_TTL_MS });
  if (!attempts.allowed) return false;
  const row = await prisma.emailOtpChallenge.findFirst({
    where: { email: emailOtpKey(email), purpose, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!row) return false;
  if (hashEmailOtp(email, code, purpose, owner) !== row.codeHash) return false;
  const used = await prisma.emailOtpChallenge.deleteMany({ where: { id: row.id, expiresAt: { gt: new Date() } } });
  return used.count === 1;
}

export async function verifyEmailSignupOtp(email: string, code: string): Promise<boolean> {
  return verifyEmailOtp(email, code, "signup");
}
