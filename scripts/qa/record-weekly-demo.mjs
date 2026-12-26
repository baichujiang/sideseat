// Local browser recording only. Run against a standalone development server
// and its isolated PostgreSQL fixture. No external send, payment or clipboard.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

const baseURL = process.env.PLAYWRIGHT_BASE_URL;
const database = process.env.DATABASE_URL;
for (const value of [baseURL, database]) {
  assert(value && ["localhost", "127.0.0.1"].includes(new URL(value).hostname), "Local use only");
}
const output = process.argv[2];
assert(output, "Specify a new output directory for local recording frames.");
mkdirSync(output, { mode: 0o700 });
const db = new PrismaClient();
const browser = await chromium.launch({ args: ["--force-device-scale-factor=2"] });
const username = "demo_" + randomUUID().replaceAll("-", "").slice(0, 10);
let account;
const mobile = { baseURL, locale: "zh-CN", timezoneId: "Europe/Berlin",
  deviceScaleFactor: 2, viewport: { width: 390, height: 844 } };
const owner = await browser.newPage(mobile);
const guest = await browser.newPage(mobile);
owner.setDefaultTimeout(25_000);
guest.setDefaultTimeout(25_000);
const button = (page, name) => page.getByRole("button", { name, exact: true });
const press = async (target) => {
  await target.scrollIntoViewIfNeeded();
  await wait(180);
  await target.click({ delay: 210 });
};
const clips = [];
let frame = 0;

// Cut only between browser states. During each scene record live Chromium
// frames. Hide private URLs before capture, even if a field has focus.
async function record(page, label, title, seconds, interact = async () => {}) {
  console.log(label, title);
  await page.bringToFront();
  await page.addStyleTag({ content: `
    nextjs-portal { display: none !important }
    input[readonly] { visibility: hidden !important }
    label:has(input[readonly]) { position: relative }
    label:has(input[readonly])::after {
      content: '演示中已隐藏私密链接'; position: absolute; bottom: 0; width: 100%;
      background: #f3f5ef; border-radius: 9px; color: #536345; padding: 11px 14px; font-size: 13px;
    }` });
  await page.evaluate(() => {
    if (document.body.dataset.captureTouches) return;
    document.body.dataset.captureTouches = "1";
    document.addEventListener("pointerdown", event => {
      const touch = document.createElement("span");
      touch.style.cssText = "pointer-events:none;position:fixed;z-index:2147483647;width:34px;height:34px;border-radius:50%;border:2px solid #e77645;background:#ffb75a66;left:" + (event.clientX - 17) + "px;top:" + (event.clientY - 17) + "px;";
      (event.target.closest("dialog") || document.body).append(touch);
      touch.animate([{ transform: "scale(.6)", opacity: 1 }, { transform: "scale(1.7)", opacity: 0 }], 530).onfinish = () => touch.remove();
    }, true);
  });
  const session = await page.context().newCDPSession(page);
  const frames = [];
  function save(buffer) {
    const file = String(++frame).padStart(6, "0") + ".jpg";
    writeFileSync(join(output, file), buffer);
    frames.push({ file, time: performance.now() });
  }
  await wait(200);
  save(await page.screenshot({ type: "jpeg", quality: 95 }));
  session.on("Page.screencastFrame", ({ data, sessionId }) => {
    save(Buffer.from(data, "base64"));
    void session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await session.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: 780, maxHeight: 1688 });
  await wait(400);
  await interact();
  await wait(650);
  await session.send("Page.stopScreencast");
  await session.detach();
  save(await page.screenshot({ type: "jpeg", quality: 95 }));
  // Limit waiting time, preserving chronological interactions and readable end states.
  const durations = frames.map((f, index) => index === frames.length - 1 ? 640 : Math.min(600, frames[index + 1].time - f.time));
  const sum = durations.reduce((a, b) => a + b);
  clips.push({ label, title, seconds, frames: frames.map((f, index) => ({ file: f.file, duration: seconds * durations[index] / sum })) });
  writeFileSync(join(output, "clips.json"), JSON.stringify(clips));
}

async function round(token, first) {
  const role = first ? "第一周" : "第二周";
  const open = "/web/plans/" + token;
  const share = owner.getByRole("dialog").locator("input[readonly]").first();
  if (!first) await button(owner, "分享计划").click();
  await share.waitFor({ state: "attached" });
  const link = await share.inputValue();
  assert(new URL(link).origin === new URL(baseURL).origin && link.endsWith("/" + token));
  await record(owner, role + "  /  发起人", first ? "把计划链接发给朋友" : "确认创建后，再分享新链接", 2.6);
  await button(owner, "关闭").click();
  await guest.goto(link);
  const name = guest.locator(first ? "#collaboration-name" : "#poll-nickname");
  await name.waitFor();
  assert.equal(await name.inputValue(), "");
  await record(guest, role + "  /  游客", first ? "无需注册，填名字选时间" : "重新选择，不沿用上周的回复", 3.8, async () => {
    await name.fill("阿羽");
    await press(guest.getByTestId("time-poll-cell-0"));
    await press(guest.getByTestId("time-poll-cell-2"));
  });
  await record(guest, role + "  /  游客", "提交空闲，等发起人确认安排", 2.7, async () => {
    await press(guest.getByTestId("availability-submit"));
    await guest.getByText(first ? "已提交选择" : "已提交空闲", { exact: true }).waitFor();
  });
  await owner.goto(open);
  const choose = button(owner, first ? "确认最终安排" : "设置时间与邀请");
  await choose.scrollIntoViewIfNeeded();
  await record(owner, role + "  /  发起人", "看大家的空闲，选定时间", 3.0, async () => {
    await press(choose);
    await owner.locator("input[name=start]").waitFor();
  });
  const invite = button(owner, first ? "确认内容并发送邀请" : "发送邀请");
  await invite.scrollIntoViewIfNeeded();
  await record(owner, role + "  /  发起人", "核对名单，发出正式邀请", 2.5, async () => {
    await press(invite);
    await button(owner, first ? "确认并发布" : "发布最终计划").waitFor();
  });
  await guest.reload();
  await button(guest, "确认参加").waitFor();
  await record(guest, role + "  /  游客", "确认参加，才算答应赴约", 3.2, async () => {
    await press(button(guest, "确认参加"));
    await guest.getByText(/已确认参加/).first().waitFor();
  });
  await owner.reload();
  const publish = button(owner, first ? "确认并发布" : "发布最终计划");
  await publish.scrollIntoViewIfNeeded();
  await record(owner, role + "  /  发起人", "收到确认，发布最终计划", 2.8, async () => {
    await press(publish);
    await button(owner, "下周再办").waitFor();
  });
  await owner.evaluate(() => window.scrollTo(0, 0));
}

async function run() {
  const signup = await owner.request.post("/api/auth/signup", { data: {
    username, password: "QA-" + randomUUID() + "!", displayName: "小林",
    school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
  } });
  assert.equal(signup.status(), 201);
  const userId = (await signup.json()).data.userId;
  assert.equal(await db.user.count({ where: { id: userId, username } }), 1);
  account = userId;
  const saturday = new Date(Date.now() + 2 * 86400000);
  saturday.setUTCDate(saturday.getUTCDate() + 6 - saturday.getUTCDay());
  const date = saturday.toISOString().slice(0, 10);
  await owner.goto("/web/plans?create=1");
  await owner.getByTestId("activity-create-editor").waitFor();
  await record(owner, "第一周  /  发起人", "免费发起一场周末球局", 4, async () => {
    await owner.getByLabel("活动名称").fill("周末羽毛球");
    await press(button(owner, "一起商量活动类型"));
    await owner.getByLabel("已确定的活动类型").fill("羽毛球");
    await press(button(owner, "一起商量地点"));
    await owner.getByLabel("已确定的地点").fill("校内体育馆");
  });
  await press(button(owner, "调整"));
  await owner.getByLabel("候选日期 · 从").fill(date);
  await owner.getByLabel("到", { exact: true }).fill(date);
  await owner.getByLabel("每天开始").fill("10:00");
  await owner.getByLabel("每天结束").fill("11:00");
  await record(owner, "第一周  /  发起人", "定好地点，时间一起商量", 2.7, async () => {
    await press(button(owner, "收起"));
  });
  const [created] = await Promise.all([
    owner.waitForResponse(r => r.url().endsWith("/api/v1/time-polls") && r.request().method() === "POST"),
    press(owner.getByTestId("activity-create-submit")),
  ]);
  assert.equal(created.status(), 201);
  const first = (await created.json()).data.token;
  await round(first, true);
  await record(owner, "第一周  /  免费预览", "约成以后，点「下周再办」", 3.8, async () => {
    await press(button(owner, "下周再办"));
    await button(owner, "免费手动发起").waitFor();
  });
  await db.userMembership.create({ data: { userId, plusExpiresAt: new Date(Date.now() + 30 * 86400000) } });
  await owner.reload();
  await button(owner, "下周再办").click();
  await button(owner, "开启每周草稿").waitFor();
  await record(owner, "SideSeat Plus  /  测试权益", "开启每周草稿，只有自己可见", 4, async () => {
    await press(button(owner, "开启每周草稿"));
    await button(owner, "确认创建新计划").waitFor();
  });
  await record(owner, "SideSeat Plus  /  测试权益", "可以跳过、暂停或停止", 2.8);
  const [confirmed] = await Promise.all([
    owner.waitForResponse(r => r.url().endsWith("/weekly-plan") && r.request().method() === "POST"),
    press(button(owner, "确认创建新计划")),
  ]);
  assert.equal(confirmed.status(), 200);
  const second = (await confirmed.json()).data.createdPollToken;
  assert(second && second !== first);
  const next = await db.timePoll.findUniqueOrThrow({ where: { token: second }, include: { _count: true } });
  assert.equal(next._count.guests + next._count.responses + next._count.invitations, 0);
  await owner.waitForURL(url => url.pathname.endsWith("/" + second));
  await round(second, false);
  assert.equal(await db.timePoll.count({ where: { creatorId: userId, phase: "CONFIRMED",
    invitations: { some: { guestId: { not: null }, status: "ACCEPTED" } } } }), 2);
  await record(owner, "第二周  /  发起人", "第二场也约好了", 3.4);
  console.log("Recorded", clips.length, "clips and", frame, "frames.");
}

try { await run(); }
finally {
  await browser.close();
  if (account) await db.user.deleteMany({ where: { id: account, username } });
  await db.$disconnect();
}
