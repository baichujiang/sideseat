import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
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
async function lock(tx: Prisma.TransactionClient, token: string, installationHash: string | null) {
  const tokenHash = digest("token:" + token);
  if (installationHash) await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${installationHash}, 0))`;
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${tokenHash}, 0))`;
}

export async function saveNativeDevice(
  userId: string, data: NativePushRegisterInput, userAgent: string | null,
  source: "native" | "capacitor",
) {
  const { token, platform, deviceId } = data;
  const { installationHash, revocationHash, bindingHash, generation } = capability(data);
  const id = installationHash ?? bindingHash;
  return prisma.$transaction(async tx => {
    let sessionFamilyId: string | null = null;
    if (source === "native" && platform === "ios") {
      // Password changes/revocation must either win before this read or
      // invalidate the committed registration afterwards.
      const [active] = await tx.$queryRaw<{ familyId: string | null }[]>`
        SELECT "familyId" FROM "Session"
        WHERE "userId" = ${userId} AND "clientKind" = 'IOS'
          AND "revokedAt" IS NULL AND "expiresAt" > (NOW() AT TIME ZONE 'UTC')
          AND (${deviceId ?? null}::text IS NULL OR "deviceId" = ${deviceId ?? null})
          AND (${installationHash}::text IS NULL OR ("familyId" IS NOT NULL AND "familyExpiresAt" > (NOW() AT TIME ZONE 'UTC')))
        ORDER BY "createdAt" DESC LIMIT 1 FOR SHARE`;
      if (!active) return "unauthorized";
      if (deviceId) sessionFamilyId = active.familyId;
    }
    await lock(tx, token, installationHash);
    const current = await tx.nativePushDevice.findUnique({ where: { token } });
    // Never let an unversioned write downgrade a protected registration.
    if ((!installationHash && current?.installationHash) || (!revocationHash && current?.revocationHash)) return "stale";

    if (id && bindingHash) {
      const sessionHash = digest(userId + ":" + (sessionFamilyId ?? ""));
      const state = await tx.nativePushRegistration.findUnique({ where: { id } });
      if (state && (state.generation > generation || (state.generation === generation
        && (state.revokedAt || state.bindingHash !== bindingHash || state.sessionHash !== sessionHash)))) return "stale";
      const next = { generation, bindingHash, sessionHash, revokedAt: null };
      await tx.nativePushRegistration.upsert({ where: { id }, create: { id, ...next }, update: next });
    }
    if (current?.revocationHash && current.revocationHash !== revocationHash) {
      const previous = current.installationHash ?? digest(token + ":" + current.revocationHash);
      if (previous !== id) {
        await tx.nativePushRegistration.updateMany({ where: { id: previous, revokedAt: null }, data: { revokedAt: new Date() } });
      }
    }
    if (installationHash) {
      // Rotate the row ID too. Pending reminders for an older binding must
      // not transfer to a new device or a later login, even for one account.
      await tx.nativePushDevice.deleteMany({
        where: { installationHash, NOT: { token } },
      });
    }
    if (current && (current.userId !== userId || current.revocationHash !== revocationHash)) {
      await tx.nativePushDevice.deleteMany({ where: { id: current.id } });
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
    await lock(tx, token, installationHash);
    const state = await tx.nativePushRegistration.findUnique({ where: { id } });
    if (state && (state.generation > generation || (state.generation === generation && state.bindingHash !== bindingHash))) return;
    const revoked = { generation, bindingHash, sessionHash: null, revokedAt: new Date() };
    await tx.nativePushRegistration.upsert({ where: { id }, create: { id, ...revoked }, update: revoked });
    await tx.nativePushDevice.deleteMany({ where: { token, revocationHash, installationHash } });
  });
}
