import { storeKitKey } from "../lib/membership/apple-credentials.mjs";
import { plusAlertUrl } from "../lib/membership/plus-alert-url.mjs";
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";

const required = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "SESSION_SECRET",
  "NEXT_PUBLIC_APP_URL",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "NEXT_PUBLIC_SUPPORT_EMAIL",
  "BLOB_READ_WRITE_TOKEN",
  "VERIFICATION_BLOB_READ_WRITE_TOKEN",
  "CRON_SECRET",
  "CRON_MONITOR_URLS",
  "DATABASE_BACKUP_PROVIDER",
  "DATABASE_BACKUP_RETENTION_DAYS",
  "DATABASE_RESTORE_TESTED_AT",
  "DASHSCOPE_API_KEY",
  "APNS_TEAM_ID",
  "APNS_BUNDLE_ID",
  "APPLE_TEAM_ID",
];

const failures = [];
if (process.env.MEDIA_LOCAL_STORAGE === "1") {
  failures.push("MEDIA_LOCAL_STORAGE is only for isolated API tests and must not be enabled in Production.");
}
const privateMediaToken = process.env.PRIVATE_MEDIA_BLOB_READ_WRITE_TOKEN?.trim() || process.env.VERIFICATION_BLOB_READ_WRITE_TOKEN?.trim();
if (privateMediaToken && privateMediaToken === process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
  failures.push("Chat media must use a private Blob store, not the public BLOB_READ_WRITE_TOKEN.");
}

if (process.env.ALLOW_REMOTE_DATABASE_MIGRATIONS?.trim() === "1") {
  failures.push(
    "ALLOW_REMOTE_DATABASE_MIGRATIONS must not remain enabled in Production; approve and run remote migrations as a one-shot release step.",
  );
}

for (const key of ["V2_TESTFLIGHT_ALLOW_ALL", "V2_SMALL_GROUP_ALLOW_ALL"]) {
  if (process.env[key]?.trim() === "1") {
    failures.push(
      `${key} must not be enabled in Production; use an explicit reviewed allowlist.`,
    );
  }
}

for (const key of required) {
  const value = process.env[key]?.trim();
  if (!value || /replace-with|your-production|\.invalid/i.test(value)) {
    failures.push(`${key} is missing or still uses a placeholder.`);
  }
}

const appURL = process.env.NEXT_PUBLIC_APP_URL?.trim() ?? "";
if (!appURL.startsWith("https://") || /localhost|127\.0\.0\.1/i.test(appURL)) {
  failures.push("NEXT_PUBLIC_APP_URL must be a public HTTPS origin.");
}

if (process.env.APNS_BUNDLE_ID?.trim() !== "app.sideseat.mobile") {
  failures.push("APNS_BUNDLE_ID must match app.sideseat.mobile.");
}

if (process.env.APNS_USE_SANDBOX?.trim() !== "0") {
  failures.push("APNS_USE_SANDBOX must be 0 for App Store delivery.");
}

const hasProductionApnsKey = Boolean(
  process.env.APNS_PRODUCTION_KEY_ID?.trim() &&
    process.env.APNS_PRODUCTION_KEY_P8?.trim(),
);
const hasLegacyProductionApnsKey = Boolean(
  process.env.APNS_USE_SANDBOX?.trim() === "0" &&
    process.env.APNS_KEY_ID?.trim() &&
    process.env.APNS_KEY_P8?.trim(),
);
if (!hasProductionApnsKey && !hasLegacyProductionApnsKey) {
  failures.push(
    "APNS_PRODUCTION_KEY_ID and APNS_PRODUCTION_KEY_P8 are required for TestFlight/App Store delivery.",
  );
}

const storeKitEnabled = process.env.STOREKIT_SUPPORT_ENABLED?.trim();
if (storeKitEnabled !== "0" && storeKitEnabled !== "1") {
  failures.push("STOREKIT_SUPPORT_ENABLED must explicitly be 0 or 1 in production.");
}
if (storeKitEnabled === "1") {
  if (process.env.STOREKIT_VERIFICATION_MODE?.trim() !== "strict") {
    failures.push("STOREKIT_VERIFICATION_MODE must be strict when StoreKit support is enabled.");
  }
  for (const key of [
    "STOREKIT_APPLE_ISSUER_ID",
    "STOREKIT_APPLE_KEY_ID",
    "STOREKIT_APPLE_PRIVATE_KEY",
  ]) {
    if (!process.env[key]?.trim()) {
      failures.push(`${key} is required when StoreKit support is enabled.`);
    }
  }
}

const plusSales = process.env.STOREKIT_PLUS_SALES_ENABLED ?? "0";
const requireSales = process.argv.includes("--plus");
if (!["0", "1"].includes(plusSales) || (requireSales && plusSales !== "1")) {
  failures.push("STOREKIT_PLUS_SALES_ENABLED must be 1 for the commercial release.");
}
// Match the key formats accepted by lib/push/apns-send.ts. This only tests
// local usability, not Apple's authorization of the key for a given device.
function validPushKey(raw) {
  const value = raw?.trim();
  if (!value) return false;
  const pem = value.includes("BEGIN PRIVATE KEY") ? value.replace(/\\n/g, "\n")
    : ["-----BEGIN PRIVATE KEY-----", ...(value.replace(/\s+/g, "").match(/.{1,64}/g) ?? []), "-----END PRIVATE KEY-----"].join("\n");
  if (!/^-----BEGIN PRIVATE KEY-----\s+[a-zA-Z0-9+/=\s]+-----END PRIVATE KEY-----$/.test(pem.trim())) return false;
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
  } catch {
    return false;
  }
}

const deliveryOnly = process.argv.includes("--plus-delivery");
if (deliveryOnly && process.env.STOREKIT_PLUS_SALES_ENABLED !== "0") {
  failures.push("STOREKIT_PLUS_SALES_ENABLED must be explicitly 0 for --plus-delivery.");
}
const verifyDelivery = plusSales === "1" || requireSales || deliveryOnly;
if (verifyDelivery) {
  if (storeKitEnabled !== "0") {
    failures.push("STOREKIT_SUPPORT_ENABLED must be 0 for the subscription-only launch.");
  }
  if (process.env.APPLE_TEAM_ID?.trim() !== process.env.APNS_TEAM_ID?.trim()) {
    failures.push("APPLE_TEAM_ID and APNS_TEAM_ID must match for universal links and push.");
  }
  const linkBundle = process.env.APPLE_BUNDLE_ID?.trim() || "app.sideseat.mobile";
  if (linkBundle !== process.env.APNS_BUNDLE_ID?.trim()) {
    failures.push("APPLE_BUNDLE_ID and APNS_BUNDLE_ID must match.");
  }
  for (const prefix of ["APNS_SANDBOX", "APNS_PRODUCTION"]) {
    if (!/^[A-Z0-9]{10}$/.test(process.env[prefix + "_KEY_ID"]?.trim() ?? "") ||
        !validPushKey(process.env[prefix + "_KEY_P8"])) {
      failures.push(prefix + "_KEY_ID and " + prefix + "_KEY_P8 must contain a valid key ID and an ES256 private key.");
    }
  }
  if (!storeKitKey()) {
    failures.push("Check STOREKIT_APPLE_ISSUER_ID, STOREKIT_APPLE_KEY_ID and the ES256 STOREKIT_APPLE_PRIVATE_KEY.");
  }
  for (const field of ["SIDESEAT_PUBLIC_OPERATOR_NAME", "SIDESEAT_PUBLIC_OPERATOR_ADDRESS"]) {
    if (!process.env[field]?.trim() || /replace-with|placeholder|your-production/i.test(process.env[field])) {
      failures.push(field + " must contain the verified public business details.");
    }
  }
  if (!["ADMIN_USER_IDS", "ADMIN_EMAILS", "ADMIN_USERNAMES"].some(name =>
    process.env[name]?.split(",").some(entry => entry.trim()))) {
    failures.push("Configure an administrator in ADMIN_USER_IDS, ADMIN_EMAILS or ADMIN_USERNAMES to review transactions.");
  }
  if (!plusAlertUrl(process.env.STOREKIT_PLUS_ALERT_URL)) {
    failures.push("STOREKIT_PLUS_ALERT_URL must be a dedicated public HTTPS payment alert endpoint.");
  }
  const numericId = process.env.STOREKIT_APPLE_APP_ID?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(numericId) || !Number.isSafeInteger(Number(numericId))) {
    failures.push("STOREKIT_APPLE_APP_ID must be the numeric App Store app ID.");
  }
  for (const key of ["STOREKIT_APPLE_ISSUER_ID", "STOREKIT_APPLE_KEY_ID", "STOREKIT_APPLE_PRIVATE_KEY"]) {
    if (!process.env[key]?.trim()) failures.push(`${key} is required for Plus verification.`);
  }
  if (requireSales && !process.env.STOREKIT_PLUS_SANDBOX_USER_IDS?.split(",").some(id => id.trim())) {
    failures.push("Register a dedicated App Review account in STOREKIT_PLUS_SANDBOX_USER_IDS.");
  }
}

if (/onboarding@resend\.dev/i.test(process.env.EMAIL_FROM ?? "")) {
  failures.push("EMAIL_FROM must use a verified production sending domain.");
}

const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim().toLowerCase() ?? "";
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) {
  failures.push("NEXT_PUBLIC_SUPPORT_EMAIL must be a valid, monitored support address.");
}

const scheduledCronJobs = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"))
  .crons.map(({ path }) => path.split("/").filter(Boolean).at(-1));
const cronMonitorUrlsRaw = process.env.CRON_MONITOR_URLS?.trim() ?? "";
try {
  const cronMonitorUrls = JSON.parse(cronMonitorUrlsRaw);
  if (!cronMonitorUrls || typeof cronMonitorUrls !== "object" || Array.isArray(cronMonitorUrls)) throw new Error();
  const used = new Set();
  const alert = verifyDelivery ? plusAlertUrl(process.env.STOREKIT_PLUS_ALERT_URL) : null;
  for (const job of new Set([...scheduledCronJobs, ...Object.keys(cronMonitorUrls)])) {
    const endpoint = cronMonitorUrls[job];
    const label = scheduledCronJobs.includes(job) ? job : "extra";
    for (const field of ["successUrl", "failureUrl"]) {
      const value = endpoint?.[field];
      const url = typeof value === "string" && plusAlertUrl(value);
      if (!url) {
        failures.push(`CRON_MONITOR_URLS.${label}.${field} must be a public HTTPS URL.`);
        continue;
      }
      if (used.has(url)) failures.push(`CRON_MONITOR_URLS must use a distinct ${field} for ${label}.`);
      if (url === alert) failures.push("STOREKIT_PLUS_ALERT_URL must be separate from CRON_MONITOR_URLS.");
      used.add(url);
    }
  }
} catch {
  failures.push("CRON_MONITOR_URLS must be valid JSON with one entry per scheduled job.");
}

const backupRetentionDays = Number(process.env.DATABASE_BACKUP_RETENTION_DAYS?.trim());
if (!Number.isSafeInteger(backupRetentionDays) || backupRetentionDays < 7) {
  failures.push("DATABASE_BACKUP_RETENTION_DAYS must be at least 7.");
}

const restoreTestedAtRaw = process.env.DATABASE_RESTORE_TESTED_AT?.trim() ?? "";
const restoreTestedAt = new Date(restoreTestedAtRaw);
const restoreTestAgeMs = Date.now() - restoreTestedAt.getTime();
const maxRestoreTestAgeMs = 90 * 24 * 60 * 60 * 1_000;
if (
  !restoreTestedAtRaw ||
  Number.isNaN(restoreTestedAt.getTime()) ||
  restoreTestAgeMs < 0 ||
  restoreTestAgeMs > maxRestoreTestAgeMs
) {
  failures.push("DATABASE_RESTORE_TESTED_AT must be a valid ISO date within the last 90 days.");
}

if (failures.length > 0) {
  console.error("SideSeat production readiness failed:\n");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("SideSeat production server configuration passed.");
