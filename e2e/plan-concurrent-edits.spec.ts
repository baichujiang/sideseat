import { randomUUID } from "node:crypto";
import { expect, test as base, type APIRequestContext, type Locator } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import type { SharedTimePoll } from "../lib/time-polls/browser-types";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

type Authorization = { Authorization: string };
const test = base.extend<{ auth: Authorization }>({
  auth: async ({ baseURL, page }, provide) => {
    assertLocalTestDatabase();
    expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
    const db = new PrismaClient();
    const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
    let creatorId: string | undefined;
    try {
      const signup = await page.request.post("/api/auth/signup", { data: {
        username, password: "QA-" + randomUUID() + "!", displayName: "主办人",
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(signup.status()).toBe(201);
      const { userId, accessToken } = (await signup.json()).data;
      creatorId = userId;
      await provide({ Authorization: "Bearer " + accessToken });
    } finally {
      if (creatorId) await db.user.deleteMany({ where: { id: creatorId, username } });
      await db.$disconnect();
    }
  },
});
test.use({ locale: "zh-CN" });

// The standalone request context acts as another device. It shares the
// organizer's account, but cannot read the browser's local draft.
async function createPlan(request: APIRequestContext, headers: Authorization, collaborative = false) {
  const created = await request.post("/api/v1/time-polls", {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: {
      title: "球局", timeZone: "Europe/Berlin", startMinute: 540, endMinute: 720,
      dates: [new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)],
      ...(collaborative ? { collaboration: {
        activity: true, location: true, time: true, activityType: "",
        activityOptions: ["网球", "羽球"], locationOptions: ["北区", "南区"],
      } } : { location: "北区" }),
    },
  });
  expect(created.status()).toBe(201);
  const { token } = (await created.json()).data;
  const path = "/api/v1/time-polls/" + token;
  const read = async (): Promise<SharedTimePoll> => {
    const response = await request.get(path, { headers });
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
  return { path, detail: "/web/plans/" + token, read };
}

async function save(button: Locator, path: string, method: "PATCH" | "POST") {
  const sent = button.page().waitForResponse(r => r.url().endsWith(path) && r.request().method() === method);
  await button.click();
  const response = await sent;
  expect(response.status()).toBe(200);
  if (method === "POST") await expect(button.page().getByText("选择已提交。", { exact: true })).toBeVisible();
  return response.request().postDataJSON();
}

test("organizer editing only the title or clearing the location preserves the other device's change", async ({ auth, page, request }) => {
  const { path, detail, read } = await createPlan(request, auth);
  const edit = page.getByRole("button", { name: "编辑计划", exact: true });
  const dialog = page.getByRole("dialog");
  const submit = dialog.getByRole("button", { name: "保存修改" });
  await page.goto(detail);
  await edit.click();
  await dialog.getByLabel("计划名称").fill("周末球局");
  const endpoint = path + "/details";
  expect((await request.patch(endpoint, { headers: auth, data: { title: "球局", location: "南区" } })).status()).toBe(200);
  const rename = await save(submit, endpoint, "PATCH");
  expect(await read()).toMatchObject({ title: "周末球局", location: "南区" });
  expect(rename).toEqual({ title: "周末球局" });
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await edit.click();
  const place = dialog.getByLabel("地点（选填）");
  await expect(place).toHaveValue("南区");
  await place.clear();
  expect((await request.patch(endpoint, { headers: auth, data: { title: "晨练", location: "南区" } })).status()).toBe(200);
  const clear = await save(submit, endpoint, "PATCH");
  expect(await read()).toMatchObject({ title: "晨练", location: null });
  expect(clear).toEqual({ location: "" });
});

test("organizer saves and clears only the edited preference group and can submit time alone", async ({ auth, page, request }) => {
  const { path, detail, read } = await createPlan(request, auth, true);
  const endpoint = path + "/preferences";
  const options = (await read()).collaboration!.options;
  const id = (value: string) => options.find(option => option.value === value)!.id;
  const remote = async (data: { optionIds: string[]; optionKinds?: string[] }) => {
    expect((await request.post(endpoint, { headers: auth, data })).status()).toBe(200);
  };
  const check = async (choices: string[], slots: number[]) => {
    const poll = await read();
    const mine = poll.collaboration!.options.filter(option => option.interestedBy.some(person => person.isMe));
    expect(mine.map(option => option.value).sort()).toEqual(choices.sort());
    expect(poll.mySlotIds).toEqual(slots);
  };
  const submit = page.locator(".sw-poll-submit button");
  const tennis = page.getByRole("button", { name: /网球/ });
  const north = page.getByRole("button", { name: /北区/ });
  const time = page.getByTestId("time-poll-cell-2");
  await page.goto(detail);
  await tennis.click();
  await remote({ optionIds: [id("北区")] });
  const activity = await save(submit, endpoint, "POST");
  await check(["网球", "北区"], []);
  expect(activity).toEqual({ optionKinds: ["ACTIVITY"], optionIds: [id("网球")] });
  await page.reload();
  await expect(tennis).toHaveAttribute("aria-pressed", "true");
  await expect(north).toHaveAttribute("aria-pressed", "true");
  expect(await read()).toMatchObject({ didRespond: false, preferenceSubmitted: true });
  await expect(submit).toBeDisabled();

  // One half-hour cell represents two consecutive quarter-hour slots.
  await time.click();
  await remote({ optionKinds: ["LOCATION"], optionIds: [id("南区")] });
  const times = await save(submit, endpoint, "POST");
  await check(["网球", "南区"], [2, 3]);
  expect(times).toEqual({ optionKinds: [], optionIds: [], slotIds: [2, 3] });
  await page.reload();
  const south = page.getByRole("button", { name: /南区/ });
  await expect(south).toHaveAttribute("aria-pressed", "true");
  await south.click();
  await remote({ optionKinds: ["ACTIVITY"], optionIds: [id("羽球")] });
  // Restore an explicit clear while a new choice has arrived in the other group.
  await page.reload();
  await expect(south).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: /羽球/ })).toHaveAttribute("aria-pressed", "true");
  const clear = await save(submit, endpoint, "POST");
  await check(["羽球"], [2, 3]);
  expect(clear).toEqual({ optionKinds: ["LOCATION"], optionIds: [] });
  await page.reload();
  await expect(submit).toBeDisabled();
  await expect(south).toHaveAttribute("aria-pressed", "false");
  await expect(time).toHaveAttribute("aria-pressed", "true");
});

test("undoing a time edit leaves a later response on the other device intact", async ({ auth, page, request }) => {
  const { path, detail, read } = await createPlan(request, auth, true);
  const endpoint = path + "/preferences";
  const remoteTime = async (slotIds: number[]) => {
    expect((await request.post(endpoint, { headers: auth, data: { optionIds: [], slotIds } })).status()).toBe(200);
  };
  await remoteTime([0, 1]);
  await page.goto(detail);
  await expect(page.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "true");
  const extra = page.getByTestId("time-poll-cell-2");
  await extra.click();
  await expect(extra).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("time-poll-undo").click();
  await expect(extra).toHaveAttribute("aria-pressed", "false");
  await remoteTime([4, 5]);
  await page.getByRole("button", { name: /北区/ }).click();
  const body = await save(page.locator(".sw-poll-submit button"), endpoint, "POST");
  const poll = await read();
  expect(poll.mySlotIds).toEqual([4, 5]);
  const north = poll.collaboration!.options.find(option => option.value === "北区")!;
  expect(body).toEqual({ optionIds: [north.id], optionKinds: ["LOCATION"] });
});

for (const newer of [false, true]) {
  test(newer ? "lost receipt keeps a newer tab's preferences and explicit empty time draft"
    : "lost receipt retires confirmed choices and times before a later cross-device edit", async ({ auth, page, request }) => {
    const { path, detail, read } = await createPlan(request, auth, true);
    const endpoint = path + "/preferences";
    const submit = page.locator(".sw-poll-submit button");
    const tennis = page.getByRole("button", { name: /网球/ });
    const badminton = page.getByRole("button", { name: /羽球/ });
    const original = page.getByTestId("time-poll-cell-0");
    await page.goto(detail);
    await tennis.click();
    await original.click();
    let status = 0, release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**" + endpoint, async route => {
      status = (await route.fetch()).status();
      await held;
      await route.abort();
    }, { times: 1 });
    try {
      await submit.click();
      await expect.poll(() => status).toBe(200);
      if (newer) {
        const second = await page.context().newPage();
        try {
          await second.goto(detail);
          await expect(second.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "true");
          await second.getByRole("button", { name: /羽球/ }).click();
          await second.getByRole("button", { name: "这些时间都不行", exact: true }).click();
          await expect(second.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "false");
        } finally { await second.close(); }
      }
      const failed = page.waitForEvent("requestfailed", r => r.url().endsWith(endpoint));
      release();
      await failed;
    } finally { release(); }
    await page.reload();
    const poll = await read();
    expect(poll.mySlotIds).toEqual([0, 1]);
    const options = poll.collaboration!.options;
    expect(options.filter(o => o.interestedBy.some(p => p.isMe)).map(o => o.value)).toEqual(["网球"]);
    const id = (value: string) => options.find(o => o.value === value)!.id;
    await expect(tennis).toHaveAttribute("aria-pressed", "true");
    if (newer) {
      await expect(badminton).toHaveAttribute("aria-pressed", "true");
      await expect(original).toHaveAttribute("aria-pressed", "false");
      const body = await save(submit, endpoint, "POST");
      expect(body).toEqual({ optionKinds: ["ACTIVITY"], optionIds: [id("网球"), id("羽球")].sort(), slotIds: [] });
      expect(await read()).toMatchObject({ mySlotIds: [], didRespond: true });
    } else {
      await expect(submit).toBeDisabled();
      const data = { optionIds: [id("羽球")], slotIds: [2, 3] };
      expect((await request.post(endpoint, { headers: auth, data })).status()).toBe(200);
      await page.reload();
      await expect(tennis).toHaveAttribute("aria-pressed", "false");
      await expect(badminton).toHaveAttribute("aria-pressed", "true");
      await expect(original).toHaveAttribute("aria-pressed", "false");
      await expect(page.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "true");
      await expect(submit).toBeDisabled();
    }
  });
}
