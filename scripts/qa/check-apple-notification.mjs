#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  AppStoreServerAPIClient, Environment, NotificationTypeV2, SendAttemptResult, SignedDataVerifier,
} from "@apple/app-store-server-library";
import { storeKitKey } from "../../lib/membership/apple-credentials.mjs";

const bundle = "app.sideseat.mobile";
const polls = 10;
const windowMs = 75_000;

function connect(key, environment, appId) {
  const roots = JSON.parse(readFileSync(new URL("../../lib/membership/apple-roots.json", import.meta.url), "utf8"));
  const certificates = Object.values(roots).map(value => Buffer.from(value, "base64"));
  return {
    api: new AppStoreServerAPIClient(key.pem, key.id, key.issuer, bundle, environment),
    verifier: new SignedDataVerifier(certificates, true, environment, bundle, appId),
  };
}

// No implicit environment, no argument containing a key, no retry of the POST.
// Return only fixed outcomes and fields explicitly selected for the release record.
export async function checkNotification(args, dependencies = {}) {
  const environment = args[1];
  if (args.length !== 4 || args[0] !== "--environment" ||
      ![Environment.SANDBOX, Environment.PRODUCTION].includes(environment) ||
      args[2] !== "--send-test" || args[3] !== "--on-duty") {
    return { result: "NOT_SENT", usage: "--environment Sandbox|Production --send-test --on-duty" };
  }

  let stage = "CONFIG";
  try {
    const env = dependencies.env ?? process.env;
    const raw = env.STOREKIT_APPLE_APP_ID?.trim() ?? "";
    const appId = Number(raw);
    const key = storeKitKey(env);
    if (!key || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(appId)) {
      return { result: "INVALID_CONFIGURATION", environment };
    }
    const { api, verifier } = (dependencies.connect ?? connect)(key, environment, appId);
    const wait = dependencies.wait ?? sleep;
    const start = Date.now();
    const recent = date => Number.isSafeInteger(date) && date >= start - 60_000 && date <= Date.now() + 60_000;
    stage = "REQUEST";
    const { testNotificationToken: token } = await api.requestTestNotification();
    if (typeof token !== "string" || !token.trim()) return { result: "NO_TEST_TOKEN", environment };

    for (let poll = 0; poll < polls; poll++) {
      stage = "STATUS";
      if (poll) await wait(4000);
      if (Date.now() - start >= windowMs) break;
      const { sendAttempts, signedPayload } = await api.getTestNotificationStatus(token);
      if (!sendAttempts?.length) continue;
      if (!Array.isArray(sendAttempts) || !sendAttempts.every(attempt => recent(attempt.attemptDate))) {
        return { result: "INVALID_ATTEMPTS", environment };
      }
      if (typeof signedPayload !== "string" || !signedPayload) return { result: "NO_SIGNED_PAYLOAD", environment };
      stage = "VERIFY";
      const notification = await verifier.verifyAndDecodeNotification(signedPayload);
      const { data, notificationUUID, signedDate } = notification;
      if (notification.version !== "2.0" || notification.notificationType !== NotificationTypeV2.TEST ||
          data?.environment !== environment || data.bundleId !== bundle ||
          ((environment === Environment.PRODUCTION || data.appAppleId !== undefined) && data.appAppleId !== appId) ||
          !recent(signedDate) || data.signedTransactionInfo !== undefined || data.signedRenewalInfo !== undefined ||
          !z.string().uuid().safeParse(notificationUUID).success) {
        return { result: "UNEXPECTED_NOTIFICATION", environment };
      }
      const latest = sendAttempts.reduce((a, b) => a.attemptDate > b.attemptDate ? a : b);
      const result = latest.sendAttemptResult;
      return {
        result: result === SendAttemptResult.SUCCESS ? "APPLE_ACKNOWLEDGED" : "DELIVERY_FAILED",
        environment, bundle, attempts: sendAttempts.length,
        appleResult: Object.values(SendAttemptResult).includes(result) ? result : "UNKNOWN",
        signedAt: new Date(signedDate).toISOString(),
        attemptedAt: new Date(latest.attemptDate).toISOString(),
        notificationSha256: createHash("sha256").update(notificationUUID).digest("hex"),
        serverCorrelationRequired: true,
      };
    }
    return { result: "NO_ATTEMPT_OBSERVED", environment };
  } catch {
    // API errors can include the token, signed payload or request headers.
    return { result: "CHECK_FAILED", stage, environment };
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  // Include stalled network calls and certificate checks in the CLI deadline.
  const timeout = setTimeout(() => {
    console.error(JSON.stringify({ result: "TIMEOUT" }));
    process.exit(1);
  }, windowMs);
  const report = await checkNotification(process.argv.slice(2));
  clearTimeout(timeout);
  console.log(JSON.stringify(report));
  process.exitCode = report.result === "APPLE_ACKNOWLEDGED" ? 0 : report.result === "NOT_SENT" ? 2 : 1;
}
