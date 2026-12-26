import "server-only";
import type { Prisma } from "@prisma/client";
import { isPlusSandboxAccount } from "./plus-config";
import { isPlusMember } from "./status";

export const membershipSelect = {
  userId: true, plusExpiresAt: true, giftExpiresAt: true, subscriptionEnvironment: true,
} as const;

export type MembershipProjection = Prisma.UserMembershipGetPayload<{ select: typeof membershipSelect }>;

// Removing a reviewer from the allowlist takes effect immediately on every read,
// including badges and scheduled jobs. A separate gift remains available.
export function hiddenSandbox(row: MembershipProjection | null | undefined) {
  return row?.subscriptionEnvironment === "Sandbox" && !isPlusSandboxAccount(row.userId);
}

export function visiblePlusExpiry(row: MembershipProjection | null | undefined) {
  return hiddenSandbox(row) ? row?.giftExpiresAt ?? null : row?.plusExpiresAt ?? null;
}

export function hasPlusAccess(row: MembershipProjection | null | undefined, now = new Date()) {
  return isPlusMember(visiblePlusExpiry(row), now);
}
