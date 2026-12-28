import { type Prisma } from "@prisma/client";
import { INTERNAL_ACCOUNT_PREFIXES, INTERNAL_ACCOUNT_USERNAMES, isInternalAccount } from "@/lib/analytics/layer2-outcome-pilot";

export const exploreAudienceSelect = {
  username: true, school: true, verifiedStudent: true, onboardingComplete: true, isGuest: true,
  hideFromDiscovery: true, hideFromRecommendations: true,
  moderationBlocks: { where: { isActive: true }, take: 1, select: { id: true } },
} satisfies Prisma.UserSelect;

type AudienceMember = Prisma.UserGetPayload<{ select: typeof exploreAudienceSelect }>;

export function canBrowseExplore(user: AudienceMember) {
  return !!user.school && user.verifiedStudent && user.onboardingComplete && !user.isGuest &&
    !user.hideFromDiscovery && !user.hideFromRecommendations && !user.moderationBlocks.length;
}

// Matching may be cross-school. An existing match or saved card is never
// permission to read the other person's current same-school description.
export function sharesExploreAudience(viewer: AudienceMember, author: AudienceMember) {
  return canBrowseExplore(viewer) && canBrowseExplore(author) && viewer.school === author.school &&
    (isInternalAccount(viewer.username) || !isInternalAccount(author.username));
}

export function realExploreIntentWhere(
  userId: string,
  viewer: { username: string; school: string },
  now: Date,
): Prisma.WeeklyIntentWhereInput {
  return {
    userId: { not: userId }, status: "ACTIVE", exploreVisible: true,
    exploreResponseToId: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    user: {
      school: viewer.school, onboardingComplete: true, isGuest: false, verifiedStudent: true,
      hideFromDiscovery: false, hideFromRecommendations: false,
      moderationBlocks: { none: { isActive: true } },
      ...(!isInternalAccount(viewer.username) ? { NOT: { OR: [
        { username: { in: [...INTERNAL_ACCOUNT_USERNAMES], mode: "insensitive" as const } },
        ...INTERNAL_ACCOUNT_PREFIXES.map(prefix => ({ username: { startsWith: prefix, mode: "insensitive" as const } })),
      ] } } : {}),
    },
  };
}
