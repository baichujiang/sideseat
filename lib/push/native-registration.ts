import "server-only";
import { createHash } from "node:crypto";
import type { NativePushDevice, Prisma } from "@prisma/client";
import { lockSessionOwner } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";
import { defaultApnsEnvironment } from "@/lib/push/apns-env";
import { pushLeaseExpiry } from "@/lib/push/lease";
import type { NativePushRegisterInput, NativePushUnregisterInput } from "@/lib/validators/native-push-device";

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function capability(data: NativePushUnregisterInput) {
  const installationHash = data.installationId ? digest("installation:" + data.installationId.toLowerCase()) : null;
  const revocationHash = data.revocationKey ? digest(data.revocationKey) : null;
  const bindingHash = revocationHash ? digest(data.token + ":" + revocationHash) : null;
  return { installationHash, revocationHash, bindingHash, generation: data.generation ?? 0 };
}

// A row lock cannot protect the first write. Serialize both the token (also
// used by old clients) and the installation across token or account changes.
async function lock(tx: Prisma.TransactionClient, token: string, installationHash: string | null, revocationHash: string | null) {
  const tokenHash = digest("token:" + token);
  if (installationHash) await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${installationHash}, 0))`;
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${tokenHash}, 0))`;
  if (revocationHash) await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${revocationHash}, 0))`;
  // The expiry job, owner cascade and provider invalidation lock the device
  // before the DELETE trigger compacts its generation. Follow the same order
  // and read the generation only after any such deletion has committed.
  return tx.$queryRaw<Pick<NativePushDevice, "id" | "token" | "userId" | "installationHash" | "revocationHash" | "sessionFamilyId">[]>`
    SELECT "id", "token", "userId", "installationHash", "revocationHash", "sessionFamilyId"
    FROM "NativePushDevice"
    WHERE "token" = ${token} OR "installationHash" = ${installationHash} OR "revocationHash" = ${revocationHash}
    ORDER BY "id" FOR UPDATE`;
}

export async function saveNativeDevice(
  userId: string, data: NativePushRegisterInput, userAgent: string | null,
  source: "native" | "capacitor", authenticatedFamilyId?: string,
) {
  const { token, platform, deviceId } = data;
  const { installationHash, revocationHash, bindingHash, generation } = capability(data);
  const id = installationHash ?? bindingHash;
  return prisma.$transaction(async tx => {
    if (!await lockSessionOwner(tx, userId)) return "unauthorized";
    let sessionFamilyId: string | null = null;
    if (source === "native" && platform === "ios") {
      if (!authenticatedFamilyId) return "unauthorized";
      // Password changes/revocation must either win before this read or
      // invalidate the committed registration afterwards.
      const [active] = await tx.$queryRaw<{ familyId: string }[]>`
        SELECT "familyId" FROM "Session"
        WHERE "userId" = ${userId} AND "clientKind" = 'IOS'
          AND "revokedAt" IS NULL AND "replacedBySessionId" IS NULL
          AND "expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
          AND (${deviceId ?? null}::text IS NULL OR "deviceId" = ${deviceId ?? null})
          AND "familyId" = ${authenticatedFamilyId}
          AND "familyExpiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
        LIMIT 1 FOR SHARE`;
      if (!active) return "unauthorized";
      // Older iOS clients may omit the device id. Their bearer still proves
      // this exact family, so logout and remote removal must revoke it too.
      sessionFamilyId = active.familyId;
    }
    const devices = await lock(tx, token, installationHash, revocationHash);
    const current = devices.find(device => device.token === token);
    if (revocationHash && devices.some(device => device.revocationHash === revocationHash
      && device.token !== token && (!installationHash || device.installationHash !== installationHash))) return "stale";
    // A shell's unbound legacy registration must not discard a native
    // session, even on clients too old to have a revocation key.
    if (!sessionFamilyId && current?.sessionFamilyId) return "stale";
    // Never let an unversioned write downgrade a protected registration.
    if ((!installationHash && current?.installationHash) || (!revocationHash && current?.revocationHash)) return "stale";

    const sessionHash = digest(userId + ":" + (sessionFamilyId ?? ""));
    const state = id && await tx.nativePushRegistration.findUnique({ where: { id } });
    if (state && (state.generation > generation || (state.generation === generation
      && (state.revokedAt || state.bindingHash !== bindingHash || state.sessionHash !== sessionHash)))) return "stale";

    // Delete superseded addresses BEFORE setting the next generation. The
    // trigger erases the previous binding, even when its owner disappeared.
    // Give each new binding a fresh row ID so queued reminders cannot follow.
    const retired = devices.filter(device => device.token !== token || device.userId !== userId
      || device.installationHash !== installationHash || device.revocationHash !== revocationHash
      || device.sessionFamilyId !== sessionFamilyId || (state && state.generation < generation));
    if (retired.length) {
      await tx.nativePushDevice.deleteMany({ where: { id: { in: retired.map(device => device.id) } } });
    }
    if (id && bindingHash) {
      const next = { generation, bindingHash, sessionHash, revokedAt: null };
      await tx.nativePushRegistration.upsert({ where: { id }, create: { id, ...next }, update: next });
    }
    const values = {
      userId, platform, revocationHash, installationHash, sessionFamilyId,
      environment: data.environment ?? defaultApnsEnvironment(),
      userAgent: data.userAgent ?? userAgent?.slice(0, 512) ?? null,
      leaseExpiresAt: pushLeaseExpiry(),
    };
    await tx.nativePushDevice.upsert({ where: { token }, create: { token, ...values }, update: values });
    return "saved";
  });
}

// Keyed logout does not need a bearer token. A successful DELETE records
// the revoked generation even if the corresponding POST never arrived.
export async function revokeNativeDevice(data: NativePushUnregisterInput) {
  const { token } = data;
  const { installationHash, revocationHash, bindingHash, generation } = capability(data);
  if (!bindingHash || !revocationHash) return;
  const id = installationHash ?? bindingHash;
  await prisma.$transaction(async tx => {
    await lock(tx, token, installationHash, revocationHash);
    const state = await tx.nativePushRegistration.findUnique({ where: { id } });
    if (state && (state.generation > generation || (state.generation === generation
      && (state.revokedAt || state.bindingHash !== bindingHash)))) return;
    // A newer removal can arrive before its registration. Retire the older
    // address of this installation too, even if the APNs token changed.
    await tx.nativePushDevice.deleteMany({
      where: installationHash ? { installationHash } : { token, revocationHash, installationHash: null },
    });
    const revoked = { generation, bindingHash: null, sessionHash: null, revokedAt: new Date() };
    await tx.nativePushRegistration.upsert({ where: { id }, create: { id, ...revoked }, update: revoked });
  });
}
