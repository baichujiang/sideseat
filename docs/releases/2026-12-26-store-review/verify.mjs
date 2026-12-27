// Run with node --import tsx from the repository root. Uses Python 3's standard plist parser.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const listing = JSON.parse(readFileSync(new URL("./storefront.json", import.meta.url), "utf8"));
const readSource = path => readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
const config = JSON.parse(readSource("ios-native/Configuration/SideSeat.storekit"));
const productID = "app.sideseat.plus.monthly";
assert.equal(config.subscriptionGroups.length, 1);
const [group] = config.subscriptionGroups;
assert.equal(group.subscriptions.length, 1);
const [product] = group.subscriptions;
assert.equal(product.productID, productID);
assert.equal(product.subscriptionGroupID, group.id);
assert.equal(product.type, "RecurringSubscription");
assert.equal(product.displayPrice, "2.99");
assert.equal(product.recurringSubscriptionPeriod, "P1M");
assert.equal(product.familyShareable, false);
assert.equal(product.introductoryOffer, null);

// Python's plistlib accepts both the source XML and binary plists in signed apps.
function manifestData(path, sdk = false) {
  const manifest = JSON.parse(execFileSync("python3", ["-I", "-B", "-c",
    "import json, plistlib, sys; json.dump(plistlib.loads(sys.stdin.buffer.read()), sys.stdout)",
  ], { input: readFileSync(path), encoding: "utf8" }));
  // Sentry omits both optional top-level tracking fields.
  if (!sdk || "NSPrivacyTracking" in manifest) assert.equal(manifest.NSPrivacyTracking, false);
  if (!sdk || "NSPrivacyTrackingDomains" in manifest) {
    const domains = manifest.NSPrivacyTrackingDomains;
    assert.ok(Array.isArray(domains) && !domains.length, "Unexpected tracking domains");
  }
  const reasons = manifest.NSPrivacyAccessedAPITypes.map(entry =>
    entry.NSPrivacyAccessedAPIType + ":" + entry.NSPrivacyAccessedAPITypeReasons.join(","));
  assert.deepEqual(reasons.sort(), [
    "NSPrivacyAccessedAPICategoryFileTimestamp:C617.1",
    "NSPrivacyAccessedAPICategorySystemBootTime:35F9.1",
    "NSPrivacyAccessedAPICategoryUserDefaults:CA92.1",
  ], "Review required reason API changes");
  const data = new Map();
  for (const item of manifest.NSPrivacyCollectedDataTypes) {
    const name = item.NSPrivacyCollectedDataType;
    assert.ok(!data.has(name), "Duplicate manifest category");
    assert.equal(item.NSPrivacyCollectedDataTypeTracking, false, "Unexpected tracking");
    data.set(name, { linked: item.NSPrivacyCollectedDataTypeLinked, purposes: item.NSPrivacyCollectedDataTypePurposes.sort() });
  }
  return data;
}

const { values: { app } } = parseArgs({ options: { app: { type: "string" } } });
const main = manifestData(new URL("../../../ios-native/SideSeat/Resources/PrivacyInfo.xcprivacy", import.meta.url));
assert.equal(main.size, 17, "Main app category count");
const diagnostics = ["CrashData", "PerformanceData", "OtherDiagnosticData"];
const sentry = new Map(diagnostics.map(name => ["NSPrivacyCollectedDataType" + name, {
  linked: false, purposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
}]));
if (app !== undefined) {
  assert.ok(app.endsWith(".app") || app.endsWith(".app/"), "--app must point to a signed .app directory");
  const primary = "PrivacyInfo.xcprivacy";
  const embedded = "Frameworks/Sentry.framework/PrivacyInfo.xcprivacy";
  const files = readdirSync(app, { recursive: true }).filter(file => file.endsWith(".xcprivacy"));
  assert.deepEqual(files.sort(), [embedded, primary], "Review the set of embedded privacy manifests");
  assert.deepEqual(manifestData(join(app, primary)), main, "Archived app privacy declarations differ from source");
  assert.deepEqual(manifestData(join(app, embedded), true), sentry, "Review Sentry privacy declarations");
}

// Keep the app's two Analytics-only entries distinct from the combined answers.
const combined = new Map(main);
for (const [name, sdk] of sentry) {
  const item = main.get(name);
  if (name.endsWith("OtherDiagnosticData")) {
    assert.equal(item, undefined, "Other Diagnostic Data belongs to Sentry only");
  } else {
    assert.deepEqual(item, { linked: false, purposes: ["NSPrivacyCollectedDataTypePurposeAnalytics"] });
  }
  combined.set(name, { linked: false, purposes: [...sdk.purposes, ...(item?.purposes ?? [])].sort() });
}
const privacyTable = readSource("docs/PRIVACY.md").split("| Apple category | Linked to user | Purpose | SideSeat use |")[1];
assert.ok(privacyTable, "Missing App Privacy table");
const rows = privacyTable.trim().split(/\r?\n\s*\r?\n/)[0].split(/\r?\n/).slice(1);
assert.equal(rows.length, 18, "Review changes to the App Privacy questionnaire");
assert.equal(combined.size, rows.length, "Combined category count");
const categories = new Set();
for (const row of rows) {
  const [, label, linked, purpose] = row.split("|").map(cell => cell.trim());
  // Apple capitalizes "Or" in EmailsOrTextMessages but not in PhotosorVideos.
  const suffix = label === "Emails or Text Messages" ? "EmailsOrTextMessages" : label.replaceAll(" ", "");
  const name = "NSPrivacyCollectedDataType" + suffix;
  assert.ok(!categories.has(name), "Duplicate questionnaire row for " + label);
  categories.add(name);
  const data = combined.get(name);
  assert.ok(data, "Missing manifest category for " + label);
  assert.match(linked, /^(Yes|No)$/);
  assert.equal(data.linked, linked === "Yes", label + " identity linkage");
  const purposes = purpose.split(",").map(value => "NSPrivacyCollectedDataTypePurpose" + value.replaceAll(" ", ""));
  assert.deepEqual(data.purposes, purposes.sort(), label + " purposes");
}
console.log(`${app ? "Archive manifests verified" : "Source with expected SDK declarations"} · ${main.size} app categories, ${sentry.size} Sentry categories, ${combined.size} combined. Purposes, linkage, tracking and required reasons passed.`);

const review = readFileSync(new URL("./review-notes.txt", import.meta.url), "utf8");
const subscription = readFileSync(new URL("./subscription-notes.txt", import.meta.url), "utf8");
assert.ok(review.includes(productID));
const en = readSource("ios-native/SideSeat/Resources/en.lproj/Localizable.strings");
const labels = new Map(Array.from(en.matchAll(/^"([^"]+)" = "([^"]+)";/gm), ([, key, value]) => [key, value]));
const paidPath = ["Plans", "Confirmed plans", "Plan history", "Plan again next week", "Explore Plus membership",
  "Prepare a draft every week", "Create plan from draft", "Restore purchases", "Manage subscription", "Membership"];
for (const [file, text, keys] of [
  ["review-notes", review, [...paidPath, "App language", "Start a plan", "Next: fill my availability",
    "Submit and share", "Choose final time", "Send invitations", "Send final plan", "View in Calendar",
    "Report", "Blocked users", "Send feedback", "Delete account", "Use basic preview"]],
  ["subscription-notes", subscription, paidPath],
]) {
  assert.ok(text.includes(listing["en-US"].subscriptionDisplayName), file + " product name");
  for (const key of keys) {
    assert.ok(labels.has(key) && text.includes(labels.get(key)), file + " missing iOS label for " + key);
  }
}

// The repository uses JSX preserve and Next supplies the transform in production.
globalThis.React = React;
process.env.NEXT_PUBLIC_SUPPORT_EMAIL = "review@example.test";
process.env.SIDESEAT_PUBLIC_OPERATOR_NAME = "Test & Co.";
process.env.SIDESEAT_PUBLIC_OPERATOR_ADDRESS = "Example Street 1";
process.env.SIDESEAT_PUBLIC_OPERATOR_DETAILS = "Public registry entry";
const pages = {};
for (const path of ["support", "privacy"]) {
  const file = await import(`../../../app/${path}/page.tsx`);
  pages[path] = typeof file.default === "function" ? file : file.default;
}

const limits = { name: 30, subtitle: 30, promotionalText: 170, description: 4000, subscriptionDisplayName: 30, subscriptionDescription: 45 };
const regions = [["de-DE", "de", "de_DE"], ["en-US", "en", "en_US"], ["zh-Hans", "zh-CN", "zh_CN"]];
assert.equal(group.localizations.length, regions.length);
assert.equal(product.localizations.length, regions.length);
for (const [region, lang, locale] of regions) {
  const entry = listing[region];
  assert.ok(entry);
  const groupName = group.localizations.find(item => item.locale === locale)?.displayName;
  const localized = product.localizations.find(item => item.locale === locale);
  assert.equal(group.name, entry.subscriptionGroup, region + " subscription group");
  assert.equal(groupName, entry.subscriptionGroup, region + " localized group");
  assert.equal(localized?.displayName, entry.subscriptionDisplayName, region + " StoreKit name");
  assert.equal(localized?.description, entry.subscriptionDescription, region + " StoreKit description");
  for (const [key, limit] of Object.entries(limits)) {
    assert.ok(entry[key].length > 1 && entry[key].length <= limit, region + " " + key);
  }
  assert.ok(Buffer.byteLength(entry.keywords) <= 100 && entry.keywords.split(",").every(word => word.length > 2));
  assert.ok(entry.description.includes(entry.privacyPolicyUrl));
  assert.ok(entry.description.includes("https://www.apple.com/legal/internet-services/itunes/dev/stdeula/"));
  for (const [path, page] of Object.entries(pages)) {
    const props = { searchParams: Promise.resolve({ lang }) };
    const metadata = await page.generateMetadata(props);
    const markup = renderToStaticMarkup(await page.default(props));
    const opposite = path === "support" ? "privacy" : "support";
    for (const part of [`lang="${lang}"`, metadata.title, "mailto:review@example.test", "Test &amp; Co.",
      "Example Street 1", "Public registry entry", `/${opposite}?lang=${lang}`, "stdeula/"]) {
      assert.ok(markup.includes(part), path + " " + lang + " " + part);
    }
    const url = path === "privacy" ? entry.privacyPolicyUrl : entry.supportUrl;
    assert.equal(url, `https://www.sideseat.de/${path}?lang=${lang}`);
    if (path === "privacy") {
      assert.ok(markup.includes("DashScope") && markup.includes("180") && markup.includes("Plus"));
      const retryWindow = { de: "24 Stunden", en: "24 hours", "zh-CN": "24 小时" };
      assert.ok(markup.includes(retryWindow[lang]), "Missing retry retention for " + lang);
      if (lang === "en") assert.ok(markup.includes("names and availability in time polls"));
    } else {
      assert.ok(markup.includes("reportaproblem.apple.com") && markup.includes("118428"));
    }
  }
  console.log(`${region} · Store fields, privacy and support passed (${Buffer.byteLength(entry.keywords)} keyword bytes).`);
}
console.log("Local checks passed. Live review accounts, storefront, approvals and deployed URLs require independent verification.");
