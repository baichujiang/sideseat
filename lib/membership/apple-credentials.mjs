import { createPrivateKey } from "node:crypto";

// Local structural validation only. Only an authenticated Apple lookup can
// confirm that this key is authorized for the app and matches the issuer.
export function storeKitKey(env = process.env) {
  const issuer = env.STOREKIT_APPLE_ISSUER_ID?.trim() ?? "";
  const id = env.STOREKIT_APPLE_KEY_ID?.trim() ?? "";
  const raw = env.STOREKIT_APPLE_PRIVATE_KEY?.trim() ?? "";
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(issuer) ||
      !/^[A-Z0-9]{10}$/.test(id) || !raw) return null;
  const pem = raw.includes("BEGIN PRIVATE KEY") ? raw.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").trim() :
    ["-----BEGIN PRIVATE KEY-----", ...(raw.replace(/\s+/g, "").match(/.{1,64}/g) ?? []), "-----END PRIVATE KEY-----"].join("\n");
  if (!/^-----BEGIN PRIVATE KEY-----\s+[a-zA-Z0-9+/=\s]+-----END PRIVATE KEY-----$/.test(pem)) return null;
  try {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    return { issuer, id, pem };
  } catch {
    return null;
  }
}
