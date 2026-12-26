import { expect, test } from "@playwright/test";
import listing from "../docs/releases/2026-12-26-store-review/storefront.json";

const publishedOrigin = "https://www.sideseat.de";
const locales = [
  ["de-DE", "de", "Hilfe zu SideSeat", "Käufe wiederherstellen", "Datenschutzerklärung für SideSeat", "Käufe von SideSeat Plus"],
  ["en-US", "en", "SideSeat support", "Restore purchases", "SideSeat privacy policy", "Plus purchases"],
  ["zh-Hans", "zh-CN", "SideSeat 帮助与支持", "恢复购买", "SideSeat 隐私政策", "Plus 订阅与付款"],
] as const;

// Keep the public check independent of sessions, auth bootstrap and client prefetch.
test.use({ viewport: { width: 320, height: 700 }, javaScriptEnabled: false, trace: "off", screenshot: "off" });
test.skip(process.env.PLAYWRIGHT_STORE_LISTING !== "1", "Requires a candidate with a configured support address.");

for (const [region, lang, support, restore, privacy, purchases] of locales) {
  for (const path of ["support", "privacy"] as const) {
    test(`anonymous store listing · ${region} · ${path}`, async ({ page, baseURL }) => {
      const base = new URL(baseURL!);
      const live = base.origin === publishedOrigin;
      expect(live || ["127.0.0.1", "localhost"].includes(base.hostname)).toBe(true);
      const entry = listing[region];
      const listed = path === "support" ? entry.supportUrl : entry.privacyPolicyUrl;
      expect(listed).toBe(`${publishedOrigin}/${path}?lang=${lang}`);
      const target = listed.replace(publishedOrigin, base.origin);
      const response = await page.goto(target);
      expect(response?.status()).toBe(200);
      expect(page.url()).toBe(target);
      const main = page.locator("main");
      expect(await main.getAttribute("lang", { timeout: 3000 })).toBe(lang);
      await expect(main.getByRole("heading", { name: path === "support" ? support : privacy, level: 1 })).toBeVisible();
      const contact = main.locator("#contact");
      const mail = contact.locator('a[href^="mailto:"]');
      await expect(mail).toBeVisible();
      const address = (await mail.innerText()).trim();
      expect(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)).toBe(true);
      expect((await mail.getAttribute("href"))?.split("?")[0] === "mailto:" + address).toBe(true);
      expect(/\.test$/i.test(address)).toBe(!live);
      if (live) {
        const fields = contact.locator(":scope > p:visible");
        expect((await fields.allInnerTexts()).filter(value => value.trim()).length).toBeGreaterThanOrEqual(2);
      }
      const other = path === "support" ? "privacy" : "support";
      await expect(contact.locator(`a[href="/${other}?lang=${lang}"]`)).toBeVisible();
      await expect(contact.locator('a[href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/"]')).toBeVisible();
      if (path === "support") {
        await expect(main.getByText(restore)).toBeVisible();
        await expect(main.locator('a[href="https://reportaproblem.apple.com/"]')).toBeVisible();
        await expect(main.locator(`a[href="https://support.apple.com/${region === "zh-Hans" ? "zh-cn" : region.toLowerCase()}/118428"]`)).toBeVisible();
      } else {
        await expect(main.getByRole("heading", { name: purchases, exact: true })).toBeVisible();
        await expect(main).toContainText("DashScope");
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}
