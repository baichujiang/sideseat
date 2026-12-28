import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { StudentVerificationStatus } from "@prisma/client";

import { prisma } from "@/lib/db/prisma";
import { deleteVerificationProof } from "@/lib/media/verification-proof-storage";
import { schoolAddressTaken, mirrorSchoolVerificationToUser, upsertSchoolVerificationState } from "@/lib/verification/school-state";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");

  if (!token) {
    return NextResponse.redirect(new URL("/profile?verification=invalid", request.url));
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  let verification = await prisma.schoolEmailVerification.findUnique({
    where: {
      token: tokenHash,
    },
    include: {
      user: {
        select: { school: true },
      },
    },
  });

  // Keep already-issued development links working across this security upgrade.
  if (!verification && process.env.NODE_ENV !== "production") {
    verification = await prisma.schoolEmailVerification.findUnique({
      where: { token },
      include: {
        user: {
          select: { school: true },
        },
      },
    });
  }

  if (!verification || verification.status !== "PENDING" || verification.expiresAt < new Date()) {
    return NextResponse.redirect(new URL("/profile?verification=expired", request.url));
  }

  const verifiedAt = new Date();
  const existingState = await prisma.userSchoolVerification.findUnique({
    where: {
      userId_school: {
        userId: verification.userId,
        school: verification.school,
      },
    },
    select: { manualReviewProofUrl: true },
  });

  const verified = await prisma.$transaction(async (tx) => {
    // Preserve one verified owner even if two pending links are used together.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${verification.email}))`;
    if (await schoolAddressTaken(tx, verification.email, verification.userId)) return false;
    const updated = await tx.schoolEmailVerification.updateMany({
      where: { id: verification.id, status: "PENDING", expiresAt: { gt: verifiedAt } },
      data: {
        status: "VERIFIED",
        verifiedAt,
      },
    });

    if (!updated.count) return false;
    await upsertSchoolVerificationState(tx, verification.userId, verification.school, {
      email: verification.email,
      verifiedStudent: true,
      studentVerificationStatus: StudentVerificationStatus.VERIFIED,
      studentVerificationMethod: "SCHOOL_EMAIL",
      studentVerifiedAt: verifiedAt,
      emailVerifiedAt: verifiedAt,
      studentVerificationNotes: "School identity verified by school email.",
      manualReviewProofUrl: null,
      manualReviewProofFilename: null,
      manualReviewRequestedAt: null,
    });

    const account = await tx.user.findUnique({ where: { id: verification.userId }, select: { school: true } });
    if (account?.school === verification.school) {
      await mirrorSchoolVerificationToUser(tx, verification.userId, verification.school);
    }
    return true;
  });
  if (!verified) return NextResponse.redirect(new URL("/profile?verification=expired", request.url));

  if (existingState?.manualReviewProofUrl) {
    try {
      await deleteVerificationProof(existingState.manualReviewProofUrl);
    } catch (cause) {
      console.error("[verification] failed to delete proof after email verification", cause);
    }
  }

  return NextResponse.redirect(new URL("/profile?verification=success", request.url));
}
