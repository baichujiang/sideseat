import { generateKeyPairSync, randomUUID } from "node:crypto";

export function ephemeralAppleCredentials() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    STOREKIT_APPLE_ISSUER_ID: randomUUID(),
    STOREKIT_APPLE_KEY_ID: "LOCAL12345",
    STOREKIT_APPLE_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
