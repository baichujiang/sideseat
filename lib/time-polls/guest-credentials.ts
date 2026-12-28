import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const guestCreationSchema = z.object({
  id: z.string().uuid(),
  previousGuestId: z.string().cuid(),
}).strict();
export type GuestCreation = z.infer<typeof guestCreationSchema>;

// The tab-local operation ID is never an access credential. Only the authenticated
// previous guest can create the handoff. Its independent recovery credential stays
// server-side or in the existing HttpOnly cookie until explicitly copied by its owner.
export function handoffSecret(token: string, operation: GuestCreation) {
  const key = process.env.SESSION_SECRET ?? process.env.ACCESS_TOKEN_SECRET;
  if (!key || key.length < 16) throw new Error("Missing guest creation signing key.");
  return createHmac("sha256", key)
    .update(JSON.stringify(["sideseat-guest-handoff-v1", token, operation.previousGuestId, operation.id]))
    .digest("base64url");
}

export const guestCredentialSchema = z.string().regex(/^c[a-z0-9]+\.[A-Za-z0-9_-]{43}$/).max(100);
export const guestSecret = () => randomBytes(32).toString("base64url");
export const guestDigest = (secret: string) => createHash("sha256").update(secret).digest("hex");
export const securedGuestHash = (secret: string) => `v2:${guestDigest(secret)}`;
export const pendingGuestHash = (secret: string) => `pending-v2:${guestDigest(secret)}`;
export function matchesGuestSecret(hash: string, secret: string, pending = false) {
  const expected = pending ? pendingGuestHash(secret) : securedGuestHash(secret);
  return hash.length === expected.length && timingSafeEqual(Buffer.from(hash), Buffer.from(expected));
}
export function parseGuestCredential(value: string | undefined) {
  if (!guestCredentialSchema.safeParse(value).success) return null;
  const [id, secret] = value!.split(".");
  return { id, secret };
}
export function guestRecoveryUrl(token: string, credential: string, origin: string) {
  // A distinct web-only path also works with already-cached iPhone association
  // rules for /time-polls/*, so installed apps cannot swallow a guest's key.
  const url = new URL(`/time-poll-recovery/${token}`, origin);
  // The private key stays out of request URLs, referrers and server access logs.
  url.hash = `recover=${credential}`;
  return url.toString();
}
