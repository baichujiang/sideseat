import type { Prisma } from "@prisma/client";
import { adminUserIds } from "@/lib/constants/app";

export type SupportViewer = { id: string; email: string | null; username: string };

/** Older posts have no consent for sharing. Both API generations use the
 * same support inbox; peers never get a read grant from a vote or comment. */
export function supportScope(viewer: SupportViewer) {
  // A renamed account or recycled email must never inherit support access.
  const support = adminUserIds.includes(viewer.id);
  const where: Prisma.ProductFeedbackWhereInput = {
    audience: "SUPPORT_ONLY",
    ...(support ? {} : { userId: viewer.id }),
  };
  // Do not expose historical peer comments, identities or counts to the author.
  const comments: Prisma.ProductFeedbackCommentWhereInput = support ? {} : {
    OR: [{ userId: viewer.id }, { isOfficial: true }],
  };
  return { support, where, comments, votes: { userId: viewer.id } };
}
