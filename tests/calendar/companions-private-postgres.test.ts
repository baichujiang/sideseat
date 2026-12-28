import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import type { CalendarEventInput } from "../../lib/validators/calendar";

const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.endsWith("_test") &&
  [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));

async function calendarServices() {
  const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
  const original = resolver._resolveFilename;
  resolver._resolveFilename = function (request, ...args) {
    return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : original.call(this, request, ...args);
  };
  try {
    return await Promise.all([
      import("../../lib/calendar/create-calendar-event"),
      import("../../lib/api/v1/calendar-event-service"),
    ]);
  } finally {
    resolver._resolveFilename = original;
  }
}

test("calendar companions remain private notes through creation, removal and re-selection", {
  skip: !isolated && "requires an isolated local test database",
}, async t => {
  const [{ createCalendarEventForUser }, { updateCalendarEventForUser, InvalidCalendarCompanionsError }] =
    await calendarServices();
  const db = new PrismaClient();
  const prefix = "qa_comp_" + randomUUID().slice(0, 8);
  const ids: string[] = [];
  t.after(async () => {
    try {
      await db.user.deleteMany({ where: { id: { in: ids }, username: { startsWith: prefix } } });
    } finally {
      await db.$disconnect();
    }
  });
  async function account(role: string) {
    const user = await db.user.create({
      data: { username: prefix + role, nickname: role, hashedPassword: "isolated" }, select: { id: true },
    });
    ids.push(user.id);
    return user;
  }
  const owner = await account("owner");
  const peer = await account("peer");
  const stranger = await account("other");
  const connection = await db.connection.create({ data: { userAId: peer.id, userBId: owner.id } });
  const values: CalendarEventInput = {
    title: "Lunch", repeat: "NONE", startAt: "2030-10-14T10:00:00Z", endAt: "2030-10-14T11:00:00Z",
    withUserIds: [peer.id, peer.id],
  };
  const create = (withUserIds: string[]) =>
    db.$transaction(tx => createCalendarEventForUser(owner, { ...values, withUserIds }, tx));
  await assert.rejects(create([peer.id, stranger.id]), /INVALID_COMPANIONS/);
  assert.equal(await db.calendarEntry.count({ where: { userId: owner.id } }), 0);
  assert.equal(await create(values.withUserIds), 1);
  const event = await db.calendarEntry.findFirstOrThrow({ where: { userId: owner.id } });
  const edit = (userId: string, withUserIds: string[]) =>
    db.$transaction(tx => updateCalendarEventForUser(tx, {
      eventId: event.id, userId, scope: "this", values: { ...values, withUserIds },
    }));

  async function assertPrivate(included: boolean) {
    const rows = await db.calendarEntry.findMany({
      where: { userId: { in: ids } },
      select: { id: true, userId: true, companions: { select: { userId: true, displayName: true } } },
    });
    assert.deepEqual(rows, [{
      id: event.id, userId: owner.id, companions: included ? [{ userId: peer.id, displayName: "peer" }] : [],
    }]);
    assert.equal(await db.notificationOutbox.count({ where: { recipientId: { in: ids } } }), 0);
    assert.equal(await db.message.count({ where: { connectionId: connection.id } }), 0);
    assert.equal(await db.planRequest.count({ where: { connectionId: connection.id } }), 0);
    assert.equal(await db.timePollInvitation.count({ where: { userId: { in: ids } } }), 0);
    assert.equal(await db.invitation.count({ where: { receiverId: { in: ids } } }), 0);
  }

  await assertPrivate(true);
  assert.equal(await edit(peer.id, []), null);
  await assert.rejects(edit(owner.id, [stranger.id]), InvalidCalendarCompanionsError);
  await assertPrivate(true);
  await edit(owner.id, []);
  await assertPrivate(false);
  await edit(owner.id, [peer.id, peer.id]);
  await assertPrivate(true);
  await db.connection.update({ where: { id: connection.id }, data: { status: "ENDED" } });
  await assert.rejects(create([peer.id]), /INVALID_COMPANIONS/);
  await assert.rejects(edit(owner.id, [peer.id]), InvalidCalendarCompanionsError);
  await assertPrivate(true);
});
