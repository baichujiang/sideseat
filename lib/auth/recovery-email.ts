import "server-only";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { verifyEmailOtp } from "@/lib/auth/email-otp";

export function recoveryAccount(email: string) {
  return prisma.user.findUnique({
    where: { recoveryEmail: email, recoveryEmailVerifiedAt: { not: null }, isGuest: false },
    select: { id: true, username: true, hashedPassword: true, recoveryEmailVerifiedAt: true, onboardingComplete: true },
  });
}

// Never copy a school address here. The OTP proves this specific account's
// new binding, and a concurrent password or address change invalidates it.
export async function bindRecoveryEmail(
  user: Pick<User, "id" | "hashedPassword" | "recoveryEmailVerifiedAt">,
  email: string,
  code: string,
) {
  if (!await verifyEmailOtp(email, code, "bind_recovery", user)) return false;
  const result = await prisma.user.updateMany({
    where: { id: user.id, isGuest: false, hashedPassword: user.hashedPassword,
      recoveryEmailVerifiedAt: user.recoveryEmailVerifiedAt },
    data: { recoveryEmail: email, recoveryEmailVerifiedAt: new Date() },
  });
  return result.count === 1;
}
