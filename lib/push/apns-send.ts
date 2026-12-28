import "server-only";

import { createSign } from "node:crypto";
import http2 from "node:http2";

import {
  apnsBundleId,
  apnsCredentialsForEnvironment,
  apnsHostForEnvironment,
  type ApnsCredentials,
  type ApnsEnvironment,
} from "@/lib/push/apns-env";
import { buildApnsPayload, type UserPushPayload } from "@/lib/push/apns-payload";

function normalizeP8Key(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes("BEGIN PRIVATE KEY")) {
    return trimmed.replace(/\\n/g, "\n");
  }
  const body = trimmed.replace(/\s+/g, "");
  const lines = body.match(/.{1,64}/g) ?? [body];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`;
}

function base64Url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

const cachedTokens = new Map<string, { value: string; expiresAtMs: number }>();

function createApnsProviderToken(
  credentials: ApnsCredentials,
  environment: ApnsEnvironment,
): string {
  const now = Math.floor(Date.now() / 1000);
  const cacheKey = `${environment}:${credentials.teamId}:${credentials.keyId}`;
  const cachedToken = cachedTokens.get(cacheKey);
  if (cachedToken && cachedToken.expiresAtMs > Date.now() + 30_000) {
    return cachedToken.value;
  }
  const key = normalizeP8Key(credentials.keyP8);
  const header = base64Url(JSON.stringify({ alg: "ES256", kid: credentials.keyId }));
  const payload = base64Url(JSON.stringify({ iss: credentials.teamId, iat: now }));
  const unsigned = `${header}.${payload}`;
  const signer = createSign("SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign({
    key,
    dsaEncoding: "ieee-p1363",
  });
  const token = `${unsigned}.${base64Url(signature)}`;
  cachedTokens.set(cacheKey, { value: token, expiresAtMs: (now + 50 * 60) * 1000 });
  return token;
}

export type ApnsSendResult =
  | { ok: true }
  | { ok: false; status: number; reason: string; invalidateToken: boolean };

/**
 * Send one alert notification to an APNs device token.
 * Returns invalidateToken=true for BadDeviceToken / Unregistered so callers can delete the row.
 */
export async function sendApnsNotification(
  deviceToken: string,
  payload: UserPushPayload,
  environment: ApnsEnvironment,
  stillActive?: () => Promise<boolean>,
): Promise<ApnsSendResult> {
  const topic = apnsBundleId();
  const result = await sendToApnsTopic(deviceToken, payload, environment, topic);
  // Preview is a separate development app. Older registrations have no bundle
  // metadata; APNs can identify this exact mismatch without altering stored tokens.
  if (environment === "sandbox" && topic === "app.sideseat.mobile" && !result.ok
      && result.reason === "DeviceTokenNotForTopic") {
    if (stillActive && !await stillActive()) return result;
    const preview = await sendToApnsTopic(deviceToken, payload, environment, "app.sideseat.mobile.preview");
    if (preview.ok) console.info("APNs accepted notification for Preview topic");
    return preview;
  }
  return result;
}

async function sendToApnsTopic(
  deviceToken: string, payload: UserPushPayload, environment: ApnsEnvironment, topic: string,
): Promise<ApnsSendResult> {
  const credentials = apnsCredentialsForEnvironment(environment);
  if (!credentials) {
    return {
      ok: false,
      status: 0,
      reason: `APNs is not configured for ${environment}.`,
      invalidateToken: false,
    };
  }

  const token = createApnsProviderToken(credentials, environment);
  const host = apnsHostForEnvironment(environment);
  const body = JSON.stringify(buildApnsPayload(payload));

  return await new Promise<ApnsSendResult>((resolve) => {
    const client = http2.connect(`https://${host}`);
    client.on("error", (err) => {
      client.close();
      resolve({
        ok: false,
        status: 0,
        reason: err instanceof Error ? err.message : "APNs connection failed.",
        invalidateToken: false,
      });
    });

    const req = client.request({
      ":method": "POST",
      ":path": `/3/device/${deviceToken}`,
      authorization: `bearer ${token}`,
      "apns-topic": topic,
      ...(payload.collapseId && { "apns-collapse-id": payload.collapseId }),
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": "0", // Never queue a private alert for a disconnected device.
      "content-type": "application/json",
    });

    let status = 0;
    let responseBody = "";
    req.setEncoding("utf8");
    req.on("response", (headers) => {
      status = Number(headers[":status"] ?? 0);
    });
    req.on("data", (chunk) => {
      responseBody += chunk;
    });
    req.on("end", () => {
      client.close();
      if (status === 200) {
        resolve({ ok: true });
        return;
      }
      let reason = responseBody || `HTTP ${status}`;
      try {
        const parsed = JSON.parse(responseBody) as { reason?: string };
        if (parsed.reason) reason = parsed.reason;
      } catch {
        // keep raw body
      }
      const invalidateToken =
        reason === "BadDeviceToken" ||
        reason === "Unregistered" ||
        reason === "ExpiredToken" ||
        status === 410;
      resolve({ ok: false, status, reason, invalidateToken });
    });
    req.on("error", (err) => {
      client.close();
      resolve({
        ok: false,
        status: 0,
        reason: err instanceof Error ? err.message : "APNs request failed.",
        invalidateToken: false,
      });
    });
    if (payload.collapseId) {
      req.setTimeout(10_000, () => {
        client.destroy();
        resolve({ ok: false, status: 0, reason: "APNs timeout", invalidateToken: false });
      });
    }
    req.end(body);
  });
}
