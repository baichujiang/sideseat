import "server-only";

import type { Prisma, ProductFeedbackTopic } from "@prisma/client";

import { getFeedbackInboxEmail } from "@/lib/constants/support";
import { prisma } from "@/lib/db/prisma";
import { emailDeliveryConfigured } from "@/lib/email/resend";
import { sendProductFeedback } from "@/lib/email/send-product-feedback";
import { supportScope, type SupportViewer } from "@/lib/feedback/access";

export class FeedbackServiceError extends Error {
  constructor(
    readonly code: "FORBIDDEN" | "INVALID_REQUEST" | "NOT_FOUND",
    readonly messageText: string,
  ) {
    super(messageText);
    this.name = "FeedbackServiceError";
  }
}

function topicLabel(topic: ProductFeedbackTopic) {
  switch (topic) {
    case "BUG":
      return "bug";
    case "IDEA":
      return "idea";
    default:
      return "other";
  }
}

function topicFromInput(raw: string | undefined): ProductFeedbackTopic {
  switch (raw) {
    case "bug":
      return "BUG";
    case "idea":
      return "IDEA";
    default:
      return "OTHER";
  }
}

const titleSegments = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function feedbackTitle(title: string | null, message: string) {
  const explicit = title?.trim();
  if (explicit) return explicit;
  const firstLine = message.trim().split(/[\r\n\u2028\u2029]/, 1)[0].trimEnd();
  if (!firstLine) return "Feedback";

  // Match iOS String.prefix(80) without splitting a surrogate pair or a joined emoji.
  if (firstLine.length <= 80) return firstLine;
  let length = 0;
  for (const { index } of titleSegments.segment(firstLine)) {
    if (length === 80) return firstLine.slice(0, index).trimEnd();
    length += 1;
  }
  return firstLine;
}

export async function listFeedbackPosts(options: {
  userId: string;
  email: string | null;
  username: string;
}) {
  const scope = supportScope({ id: options.userId, email: options.email, username: options.username });
  const rows = await prisma.productFeedback.findMany({
    where: scope.where,
    include: {
      user: { select: { id: true, username: true, nickname: true, avatarUrl: true } },
      votes: { where: scope.votes, select: { userId: true, value: true } },
      _count: { select: { comments: { where: scope.comments } } },
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });

  const posts = rows.map((row) => {
    const up = row.votes.filter((vote) => vote.value === "UP").length;
    const down = row.votes.filter((vote) => vote.value === "DOWN").length;
    return {
      id: row.id,
      topic: topicLabel(row.topic),
      title: feedbackTitle(row.title, row.message),
      message: row.message,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      author: {
        id: row.user.id,
        username: row.user.username,
        nickname: row.user.nickname,
        avatarUrl: row.user.avatarUrl,
      },
      score: up - down,
      up,
      down,
      commentCount: row._count.comments,
      myVote: row.votes.find((vote) => vote.userId === options.userId)?.value ?? null,
    };
  });

  return {
    posts,
    viewer: {
      isAdmin: scope.support,
    },
  };
}

type FeedbackInput = {
  userId: string;
  email: string | null;
  nickname: string | null;
  topic?: string;
  title?: string | null;
  message: string;
};

export async function createFeedbackPost(options: FeedbackInput, tx?: Prisma.TransactionClient) {
  const topic = topicFromInput(options.topic);
  const row = await (tx ?? prisma).productFeedback.create({
    data: {
      userId: options.userId,
      topic,
      title: options.title?.trim() || null,
      message: options.message,
    },
    select: { id: true },
  });

  // A transactional caller schedules notification after the receipt commits.
  if (!tx) await notifyFeedbackCreated(options, row.id);
  return { id: row.id };
}

export async function notifyFeedbackCreated(options: FeedbackInput, feedbackId: string) {
  try {
    const inbox = getFeedbackInboxEmail();
    if (!emailDeliveryConfigured() || !inbox) return;
    const result = await sendProductFeedback({
      to: inbox,
      userId: options.userId,
      userEmail: options.email,
      nickname: options.nickname,
      topic: options.topic ?? "other",
      message: options.message,
    });
    if (result.sent) {
      await prisma.productFeedback.update({
        where: { id: feedbackId },
        data: {
          emailSentAt: new Date(),
          emailProviderId: result.id ?? null,
        },
      });
    }
  } catch {
    // Delivery or recording the provider ID cannot invalidate a committed post.
    console.warn("feedback.notification.failed");
  }
}

export async function getFeedbackPost(options: {
  viewer: SupportViewer;
  feedbackId: string;
}) {
  const scope = supportScope(options.viewer);
  const row = await prisma.productFeedback.findFirst({
    where: { ...scope.where, id: options.feedbackId },
    include: {
      user: { select: { id: true, username: true, nickname: true, avatarUrl: true } },
      votes: { where: scope.votes, select: { userId: true, value: true } },
      comments: {
        where: scope.comments,
        include: {
          user: { select: { id: true, username: true, nickname: true, avatarUrl: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 50,
      },
      _count: { select: { comments: { where: scope.comments } } },
    },
  });
  if (!row) {
    throw new FeedbackServiceError("NOT_FOUND", "Feedback not found.");
  }

  const up = row.votes.filter((vote) => vote.value === "UP").length;
  const down = row.votes.filter((vote) => vote.value === "DOWN").length;
  return {
    post: {
      id: row.id,
      topic: topicLabel(row.topic),
      title: feedbackTitle(row.title, row.message),
      message: row.message,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      author: {
        id: row.user.id,
        username: row.user.username,
        nickname: row.user.nickname,
        avatarUrl: row.user.avatarUrl,
      },
      score: up - down,
      up,
      down,
      commentCount: row._count.comments,
      myVote: row.votes.find((vote) => vote.userId === options.viewer.id)?.value ?? null,
      comments: row.comments.reverse().map((comment) => ({
        id: comment.id,
        body: comment.body,
        isOfficial: comment.isOfficial,
        createdAt: comment.createdAt.toISOString(),
        author: {
          id: comment.user.id,
          username: comment.user.username,
          nickname: comment.user.nickname,
          avatarUrl: comment.user.avatarUrl,
        },
      })),
    },
  };
}

export async function voteFeedbackPost(options: {
  viewer: SupportViewer;
  feedbackId: string;
  value: "UP" | "DOWN" | null;
}) {
  const exists = await prisma.productFeedback.findUnique({
    where: { id: options.feedbackId, userId: options.viewer.id },
    select: { id: true },
  });
  if (!exists) {
    throw new FeedbackServiceError("NOT_FOUND", "Feedback not found.");
  }

  if (options.value === null) {
    await prisma.productFeedbackVote.deleteMany({
      where: { feedbackId: options.feedbackId, userId: options.viewer.id },
    });
  } else {
    await prisma.productFeedbackVote.upsert({
      where: {
        feedbackId_userId: {
          feedbackId: options.feedbackId,
          userId: options.viewer.id,
        },
      },
      create: {
        feedbackId: options.feedbackId,
        userId: options.viewer.id,
        value: options.value,
      },
      update: { value: options.value },
    });
  }

  return getFeedbackPost({
    viewer: options.viewer,
    feedbackId: options.feedbackId,
  });
}

export async function commentOnFeedbackPost(options: {
  userId: string;
  email: string | null;
  username: string;
  feedbackId: string;
  body: string;
}, tx: Prisma.TransactionClient = prisma) {
  const scope = supportScope({ id: options.userId, email: options.email, username: options.username });
  const exists = await tx.productFeedback.findFirst({
    where: { ...scope.where, id: options.feedbackId },
    select: { id: true },
  });
  if (!exists) {
    throw new FeedbackServiceError("NOT_FOUND", "Feedback not found.");
  }

  const comment = await tx.productFeedbackComment.create({
    data: {
      feedbackId: options.feedbackId,
      userId: options.userId,
      body: options.body,
      isOfficial: scope.support,
    },
    include: {
      user: { select: { id: true, username: true, nickname: true, avatarUrl: true } },
    },
  });

  await tx.productFeedback.update({
    where: { id: options.feedbackId },
    data: { updatedAt: new Date() },
    select: { id: true },
  });

  return {
    comment: {
      id: comment.id,
      body: comment.body,
      isOfficial: comment.isOfficial,
      createdAt: comment.createdAt.toISOString(),
      author: {
        id: comment.user.id,
        username: comment.user.username,
        nickname: comment.user.nickname,
        avatarUrl: comment.user.avatarUrl,
      },
    },
  };
}
