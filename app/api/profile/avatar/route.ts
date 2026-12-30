import { requireUser } from "@/lib/auth/session";
import { isTrustedUserAvatarBlobUrl, isValidAvatarId } from "@/lib/constants/avatars";
import { prisma } from "@/lib/db/prisma";
import { error, ok } from "@/lib/http";
import { queueMediaDeletion, processMediaDeletionJobs } from "@/lib/media/lifecycle";

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const { avatarId } = (await request.json().catch(() => ({}))) as { avatarId?: unknown };

    if (!isValidAvatarId(avatarId)) {
      return error("Pick one of the available avatars.");
    }

    const previous = await prisma.$transaction(async tx => {
      // Capture the exact photo this write replaces, even if an upload just committed.
      const [profile] = await tx.$queryRaw<{ avatarUrl: string | null }[]>`
        SELECT "avatarUrl" FROM "User" WHERE "id" = ${user.id} FOR NO KEY UPDATE
      `;
      if (profile?.avatarUrl === avatarId) return null;
      await tx.user.update({ where: { id: user.id }, data: { avatarUrl: avatarId } });
      const old = profile?.avatarUrl;
      if (!old || !isTrustedUserAvatarBlobUrl(user.id, old)) return null;
      await queueMediaDeletion(tx, [old]);
      return old;
    });
    if (previous) {
      try {
        await processMediaDeletionJobs({ urls: [previous] });
      } catch {
        // The preset and deletion job have already committed. Leave the job for retry.
        console.warn("Preset avatar saved. Immediate media cleanup unavailable.");
      }
    }

    return ok({ avatarId });
  } catch {
    console.error("Could not save preset avatar.");
    return error("Could not save avatar.");
  }
}
