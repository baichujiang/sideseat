import "server-only";

import { SignJWT, jwtVerify } from "jose";

import { ACCESS_TOKEN_TTL_MINUTES } from "@/lib/constants/app";

function accessSecretKey() {
  const raw = process.env.ACCESS_TOKEN_SECRET ?? process.env.SESSION_SECRET;
  if (raw && raw.length >= 16) {
    return new TextEncoder().encode(raw);
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Set ACCESS_TOKEN_SECRET (>= 16 chars), or SESSION_SECRET of sufficient length, for JWT access tokens.",
    );
  }
  return new TextEncoder().encode("dev-access-token-secret-min-32-chars!");
}

const alg = "HS256";

// Include only public row identifiers. A native refresh rotates the row but
// keeps its family; web logout deletes the exact browser session.
type AccessBinding = { kind: "WEB"; sessionId: string } | { kind: "IOS"; familyId: string };

export async function signAccessToken(
  userId: string,
  binding: AccessBinding,
): Promise<{ token: string; expiresIn: number }> {
  const expiresIn = ACCESS_TOKEN_TTL_MINUTES * 60;
  const sid = binding.kind === "WEB" ? binding.sessionId : binding.familyId;
  const token = await new SignJWT({ typ: "access", client: binding.kind, sid })
    .setProtectedHeader({ alg })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_MINUTES}m`)
    .sign(accessSecretKey());
  return { token, expiresIn };
}

/** Old subject-only access tokens need a normal refresh. Never infer a
 * binding from another session that happens to belong to the same user. */
export async function verifyAccessToken(token: string): Promise<{ userId: string; binding: AccessBinding } | null> {
  try {
    const { payload } = await jwtVerify(token, accessSecretKey(), { algorithms: [alg] });
    if (payload.typ !== "access" || typeof payload.sub !== "string" || !payload.sub || typeof payload.exp !== "number"
      || typeof payload.sid !== "string" || !payload.sid) return null;
    if (payload.client === "WEB") return { userId: payload.sub, binding: { kind: "WEB", sessionId: payload.sid } };
    if (payload.client === "IOS") return { userId: payload.sub, binding: { kind: "IOS", familyId: payload.sid } };
    return null;
  } catch {
    return null;
  }
}
