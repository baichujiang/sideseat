import assert from "node:assert/strict";
import test from "node:test";

import { communityTextMessageSchema } from "../../lib/api/v1/chat-schemas";
import { groupChatPatchSchema } from "../../lib/validators/chat-directory";
import { createDiscoverActivitySchema } from "../../lib/validators/discover-activity";
import { createClassmatePostSchema } from "../../lib/validators/classmate-posts";
import { publishedTextIssue } from "../../lib/validators/published-text";
import { directMessageSchema, reportSchema } from "../../lib/validators/invitation";
import { opportunityInteractionSchema } from "../../lib/validators/mutual-opportunity";
import { homeProfileQuickPatchSchema } from "../../lib/validators/profile";
import { loginSchema, signupDisplayNameField, SIGNUP_DISPLAY_NAME_MESSAGES_EN } from "../../lib/validators/auth";
import { weeklyIntentEndSchema, weeklyIntentPatchSchema } from "../../lib/validators/weekly-intent";
import { planRequestCreateSchema } from "../../lib/validators/chat-planning";
import { cancelPollPlanSchema, createTimePollSchema, saveTimePollResponseSchema, sendPollInvitationsSchema,
  suggestPollActivitySchema, suggestPollOptionSchema, timePollDisplayNameSchema } from "../../lib/time-polls/domain";

test("Direct threats and solicitations are blocked with an actionable response in the phrase's language", () => {
  for (const [content, reason] of [
    ["I’ll ki\u200bll you!", /threats/], ["ＧＯ　ＫＩＬＬ　ＹＯＵＲＳＥＬＦ", /threats/],
    ["Hey, send me your password", /passwords/], ["Please send nudes", /intimate images/],
    ["Ich bringe dich um!", /Drohungen/], ["Ich werde dich töten", /Drohungen/],
    ["Schick mir dein Passwort", /Passwörter/], ["Bitte zeig mir deine Nacktbilder", /intimen Bilder/],
    ["一起学习？我 要 杀 了 你", /威胁/], ["你这个废物！", /人身攻击/],
    ["给我发裸照", /私密照片/], ["请把你的验证码发给我", /验证码/],
  ] as const) {
    const issue = publishedTextIssue(content);
    assert(issue, content);
    assert.match(issue, reason);
    assert(!issue.includes(content));
  }
});

test("Campus conversations, warnings, names and pickup times are not rejected or rewritten", () => {
  for (const content of [
    "Ich bring dich um acht zur Uni", "Bring dich um 12 zur Uni", "Ich bringe dich um 12:30 nach Hause.",
    "Schick mir bitte die Notizen", "Gib niemandem dein Passwort.", "Zum Töten langweilig",
    "Let's kill time after class!", "Kill yourself laughing at our comedy night",
    "Please don't send nudes", "Never share your verification code.", "Dick", "Scunthorpe",
    "你去死海旅游吗？", "你这个废物回收项目很有意思", "不要把你的验证码发给我", "一起玩狼人杀？",
  ]) {
    assert.equal(publishedTextIssue(content), null, content);
    assert.equal(directMessageSchema.parse({ body: content }).body, content);
  }
});

test("Published names, profile, intentions, greetings, direct messages, proposals and guest forms share the guard", () => {
  const text = "Ich werde dich töten";
  const plans = { title: "Badminton", dates: ["2030-01-03"], timeZone: "Europe/Berlin", startMinute: 600, endMinute: 900 };
  for (const result of [
    signupDisplayNameField(SIGNUP_DISPLAY_NAME_MESSAGES_EN).safeParse(text),
    homeProfileQuickPatchSchema.safeParse({ nickname: text }),
    homeProfileQuickPatchSchema.safeParse({ bio: text }),
    weeklyIntentPatchSchema.safeParse({ action: "EDIT", expectedVersion: 1, note: text }),
    weeklyIntentPatchSchema.safeParse({ action: "EDIT", expectedVersion: 1, studyGoal: text }),
    opportunityInteractionSchema.safeParse({ action: "SEND", body: text }),
    opportunityInteractionSchema.safeParse({ action: "REPLY", body: text }),
    communityTextMessageSchema.safeParse({ body: text }),
    groupChatPatchSchema.safeParse({ title: text }),
    createDiscoverActivitySchema.safeParse({ title: "Game", description: text + " ".repeat(600) + "!", location: "Hall", startAt: "2099-01-03T10:00:00Z" }),
    createClassmatePostSchema.safeParse({ title: "Game", body: text, expiresAt: "2099-01-03T10:00:00Z" }),
    directMessageSchema.safeParse({ type: "IMAGE", imageUrl: "local", body: text }),
    directMessageSchema.safeParse({ type: "LOCATION", locationName: text, locationLat: 10, locationLng: 11 }),
    planRequestCreateSchema.safeParse({ title: "Study", message: text, startTime: "2030-01-03T10:00:00Z", endTime: "2030-01-03T11:00:00Z" }),
    timePollDisplayNameSchema.safeParse({ displayName: text }),
    saveTimePollResponseSchema.safeParse({ displayName: text, slotIds: [] }),
    createTimePollSchema.safeParse({ ...plans, title: text }),
    createTimePollSchema.safeParse({ ...plans, collaboration: { activity: true, location: true, time: false, activityOptions: [text], locationOptions: [] } }),
    suggestPollActivitySchema.safeParse({ title: "Tennis", location: text }),
    suggestPollOptionSchema.safeParse({ kind: "LOCATION", value: text }),
    sendPollInvitationsSchema.safeParse({ version: 1, start: "2030-01-03T10:00:00Z", attendeeIds: ["peer"],
      arrangement: { title: "Basketball", activityType: text, location: "Hall" } }),
  ]) {
    assert(!result.success);
    assert.match(result.error.issues[0].message, /Drohungen/);
  }
});

test("Reporting abusive text, signing in, canceling and removing prior content still work", () => {
  const details = "I will kill you";
  assert(reportSchema.safeParse({ reportedUserId: "c1234567890", reason: "HARASSMENT", details }).success);
  assert(loginSchema.safeParse({ identifier: "go_kill_yourself", password: details }).success);
  assert(weeklyIntentEndSchema.safeParse({ expectedVersion: 1 }).success);
  assert(cancelPollPlanSchema.safeParse({ version: 1 }).success);
});
