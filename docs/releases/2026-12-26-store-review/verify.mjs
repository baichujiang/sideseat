// Run with node --import tsx from the repository root. No network or user session needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const listing = JSON.parse(readFileSync(new URL("./storefront.json", import.meta.url), "utf8"));
const readSource = path => readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
const manifest = readSource("ios-native/SideSeat/Resources/PrivacyInfo.xcprivacy");
const product = JSON.parse(readSource("ios-native/Configuration/SideSeat.storekit"))
  .subscriptionGroups.flatMap(group => group.subscriptions)
  .find(item => item.productID === "app.sideseat.plus.monthly");
assert.ok(product);
assert.equal(product.recurringSubscriptionPeriod, "P1M");
assert.equal(product.familyShareable, false);
assert.match(manifest, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
for (const name of ["EmailsOrTextMessages", "Contacts", "ProductInteraction", "PurchaseHistory", "UserID"]) {
  const block = manifest.split(`NSPrivacyCollectedDataType${name}</string>`)[1]?.split("</dict>")[0];
  assert.ok(block, name);
  assert.match(block, /NSPrivacyCollectedDataTypeLinked<\/key>\s*<true\/>/);
  assert.match(block, /NSPrivacyCollectedDataTypeTracking<\/key>\s*<false\/>/);
  if (["ProductInteraction", "PurchaseHistory", "UserID"].includes(name)) {
    assert.match(block, /NSPrivacyCollectedDataTypePurposeAnalytics/);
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
for (const [region, lang] of Object.entries({ "de-DE": "de", "en-US": "en", "zh-Hans": "zh-CN" })) {
  const entry = listing[region];
  assert.ok(entry);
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
