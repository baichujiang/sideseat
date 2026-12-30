import "server-only";

import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { activeDirectConnectionWhere, createDirectMessageRecord, PeerReplyRequiredError } from "@/lib/chat/direct-message-service";
import { scheduleNewDirectChatMessageNotification } from "@/lib/push/notify-user";
import { hasPlanningBlock, lockPollPlan } from "@/lib/time-polls/planning";
import { timePollPhase } from "@/lib/time-polls/lifecycle";
import { getTimePoll, pollShareRevision, TimePollError } from "@/lib/api/v1/time-poll-service";

type ShareInput = { connectionIds: string[]; version: number; expectedShareRevision?: string };
const deliveriesSchema = z.array(z.object({ connectionId: z.string(), messageId: z.string() }));
const receiptSchema = z.union([
  z.object({ pollId: z.string(), deliveries: deliveriesSchema }),
  // Pre-upgrade receipts included the whole plan. Read identifiers only.
  z.object({ poll: z.object({ token: z.string(), supportReference: z.string().optional() }), deliveries: deliveriesSchema }),
]);

function unavailable(): never {
  throw new TimePollError(404, "One of these contacts is unavailable. Refresh your contacts.");
}

async function lockRecipients(tx: Prisma.TransactionClient, token: string, userId: string, input: ShareInput) {
  const ids = [...new Set(input.connectionIds)].sort();
  if (!ids.length) unavailable();
  const where: Prisma.ConnectionWhereInput = {
    ...activeDirectConnectionWhere("", userId), id: { in: ids },
    friendLink: { is: { status: "ACCEPTED" } },
  };
  const pairs = await tx.connection.findMany({
    where, select: { id: true, userAId: true, userBId: true }, orderBy: { id: "asc" },
  });
  if (pairs.length !== ids.length) unavailable();
  const peerId = (row: typeof pairs[number]) => row.userAId === userId ? row.userBId : row.userAId;
  const peers = pairs.map(peerId);
  if (peers.includes(userId)) unavailable();
  const poll = await lockPollPlan(tx, token, userId, peers);
  if (!poll || poll.creatorId !== userId) throw new TimePollError(404, "Plan unavailable.");

  // Check again under the same ordered row locks as delivery. A concurrent
  // end or friendship change must not slip between eligibility and the write.
  await tx.$queryRaw`SELECT id FROM "Connection" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "FriendLink" WHERE "connectionId" IN (${Prisma.join(ids)})
    ORDER BY "connectionId" FOR UPDATE`;
  const person = { select: { id: true, nickname: true, username: true } };
  const current = await tx.connection.findMany({
    where, include: { userA: person, userB: person }, orderBy: { id: "asc" },
  });
  if (current.length !== ids.length || current.some((row, i) => peerId(row) !== peers[i]) ||
      await hasPlanningBlock(tx, [userId, ...peers])) unavailable();
  return { poll, current, peers };
}

/** The route owns the transaction so the invitation, chat rows and receipt commit together. */
export async function writePollContactShare(tx: Prisma.TransactionClient, token: string, userId: string,
  input: ShareInput, appOrigin: string) {
  const { poll, current, peers } = await lockRecipients(tx, token, userId, input);
  const phase = timePollPhase(poll);
  if (!["COLLECTING", "INVITING", "CONFIRMED"].includes(phase)
    || (poll.chosenStart && poll.chosenStart <= new Date())) throw new TimePollError(409, "This plan has ended or expired.");
  if (poll.invitationVersion !== input.version ||
    (input.expectedShareRevision !== undefined && input.expectedShareRevision !== pollShareRevision(poll))) {
    throw new TimePollError(409, "This plan changed. Reopen it before inviting contacts.");
  }
  const selected = poll.invitations.filter(i => i.version === input.version && i.selected);
  const additions = peers.filter(id => !poll.invitations.some(i => i.userId === id));
  // A later batch must remain compatible with the same roster that replies
  // check. Otherwise even a previously accepted member could no longer leave.
  if (phase !== "COLLECTING" && additions.length && await hasPlanningBlock(tx, [
    userId, ...selected.flatMap(i => i.userId ? [i.userId] : []), ...additions,
  ])) unavailable();
  const members = new Set((phase === "COLLECTING" ? [...poll.responses, ...poll.invitations] : selected)
    .filter(person => person.userId !== userId).map(person => person.userId ? `user:${person.userId}` : `guest:${person.guestId}`));
  for (const peerId of additions) members.add(`user:${peerId}`);
  const capacity = phase === "COLLECTING" || poll.linkJoinOpen === true ? poll.expectedCount ?? 20 : 20;
  if (members.size + 1 > capacity) throw new TimePollError(409, "This plan's participant list is full. Choose fewer contacts.");
  const sent: { connectionId: string; messageId: string }[] = [];
  for (const contact of current) {
    const peer = contact.userAId === userId ? contact.userB : contact.userA;
    // A delivered card is durable membership even before the recipient opens it.
    const previous = poll.invitations.find(i => i.userId === peer.id);
    if (previous) continue;
    await tx.timePollInvitation.create({ data: { pollId: poll.id, userId: peer.id,
      displayName: peer.nickname?.trim() || peer.username, version: poll.invitationVersion,
      selected: phase !== "COLLECTING", status: phase === "COLLECTING" ? "SHARED" : "INVITED" } });
    try {
      const { message } = await createDirectMessageRecord(tx, { connectionId: contact.id, senderId: userId,
        input: { type: "TEXT", body: `📅 ${poll.title}\n${appOrigin}/time-polls/${poll.token}` } });
      sent.push({ connectionId: contact.id, messageId: message.id });
    } catch (cause) {
      if (cause instanceof PeerReplyRequiredError) throw new TimePollError(409, cause.message);
      throw cause;
    }
  }
  if (sent.length) await tx.timePoll.update({ where: { id: poll.id },
    data: { updatedAt: new Date(), firstSharedAt: poll.firstSharedAt ?? new Date() } });
  return { poll: await getTimePoll(token, userId, appOrigin, tx), deliveries: sent };
}

export async function replayPollContactShare(token: string, userId: string, input: ShareInput,
  appOrigin: string, body: Prisma.JsonValue) {
  const receipt = receiptSchema.safeParse(body);
  if (!receipt.success) unavailable();
  const saved = receipt.data;
  return prisma.$transaction(async tx => {
    const { poll, current } = await lockRecipients(tx, token, userId, input);
    if ("poll" in saved && saved.poll.token !== token) unavailable();
    const id = "pollId" in saved ? saved.pollId : saved.poll.supportReference;
    if (id !== undefined && id !== poll.id) unavailable();
    const allowed = new Set(current.map(c => c.id));
    if (saved.deliveries.some(d => !allowed.has(d.connectionId))) unavailable();
    // A changed version affects new invitations, not a lost receipt. Never
    // restore membership, consent, participant details or a past plan title.
    return { poll: await getTimePoll(token, userId, appOrigin, tx), deliveries: saved.deliveries };
  });
}

export function notifyPollContactShare(userId: string, result: Awaited<ReturnType<typeof writePollContactShare>>) {
  for (const delivery of result.deliveries) {
    scheduleNewDirectChatMessageNotification({
      connectionId: delivery.connectionId, senderId: userId, bodyPreview: result.poll.title,
      kind: "plan_invite", planTitle: result.poll.title,
      pollCard: { pollId: result.poll.supportReference, version: result.poll.invitationVersion, messageId: delivery.messageId },
    });
  }
}

/** Non-HTTP callers retain the same transaction and notification boundary. */
export async function sharePollWithContacts(token: string, userId: string, input: ShareInput, appOrigin: string) {
  const result = await prisma.$transaction(tx => writePollContactShare(tx, token, userId, input, appOrigin));
  notifyPollContactShare(userId, result);
  return result;
}
