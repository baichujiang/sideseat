import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ReportReason } from "@prisma/client";
import { cancelPollPlanSchema, pollOptionInterestSchema, pollPreferencesSchema, publishPollPlanSchema, respondPollInvitationSchema, suggestPollOptionSchema, saveTimePollResponseSchema, updateTimePollDetailsSchema } from "../../lib/time-polls/domain";
import { weeklyPlanChange } from "../../lib/time-polls/weekly-plan";

const spec = JSON.parse(readFileSync(new URL("../../openapi/v1.json", import.meta.url), "utf8"));
const { schemas } = spec.components;
const signedIn = [{ bearerAuth: [] }];
const poll = "/api/v1/time-polls/{token}/";

test("direct cancellation can bind the displayed status without breaking older clients", () => {
  const cancel = spec.paths["/api/v1/plans/{planId}/cancel"].post;
  assert.equal(cancel.requestBody.content["application/json"].schema.$ref, "#/components/schemas/PlanCancellationInput");
  assert.deepEqual(schemas.PlanCancellationInput.properties.expectedStatus.enum, ["PENDING", "ACCEPTED"]);
  assert.deepEqual(schemas.PlanCancellationInput.required ?? [], []);
});

test("cancellation can bind the original phase while publication still accepts only the version", () => {
  for (const [action, schema] of [["publish", "PublishPollPlanRequest"], ["cancel", "CancelPollPlanRequest"]]) {
    assert.equal(spec.paths[poll + action].post.requestBody.content["application/json"].schema.$ref, "#/components/schemas/" + schema);
    assert.deepEqual(schemas[schema].required, ["version"]);
  }
  assert.deepEqual(schemas.CancelPollPlanRequest.properties.expectedPhase.enum, ["INVITING", "CONFIRMED"]);
  assert.ok(cancelPollPlanSchema.safeParse({ version: 1 }).success);
  for (const expectedPhase of ["INVITING", "CONFIRMED", "CANCELLED", null, 0]) {
    const body = { version: 1, expectedPhase };
    assert.equal(cancelPollPlanSchema.safeParse(body).success, expectedPhase === "INVITING" || expectedPhase === "CONFIRMED");
    assert.equal(publishPollPlanSchema.safeParse(body).success, false);
  }
});

test("blocking and reporting have distinct bodies and never require the peer's account ID", () => {
  const operation = spec.paths["/api/v1/me/mutual-opportunities/{opportunityId}/safety"].post;
  assert.equal(operation.requestBody.content["application/json"].schema.$ref, "#/components/schemas/OpportunitySafetyRequest");
  assert.equal(operation.responses[201].content["application/json"].schema.$ref, "#/components/schemas/OpportunitySafetyEnvelope");
  const [block, report] = schemas.OpportunitySafetyRequest.oneOf;
  assert.deepEqual(block.properties.action.enum, ["BLOCK"]);
  assert.deepEqual(Object.keys(block.properties), ["action"]);
  assert.deepEqual(report.properties.action.enum, ["REPORT"]);
  assert.deepEqual(report.required, ["action", "reason"]);
  assert.deepEqual(report.properties.reason.enum, Object.values(ReportReason));
  assert.equal(report.properties.details.maxLength, 500);
  assert.deepEqual(schemas.OpportunitySafetyEnvelope.properties.data.oneOf.map((item: { required: string[] }) => item.required),
    [["blocked"], ["id"]]);
});

test("recovery stays separate from ordinary plan reads and uses a participant ID", () => {
  const operation = spec.paths[poll + "guest-recovery"].post;
  assert.deepEqual(operation.security, signedIn);
  assert.deepEqual(schemas.GuestRecoveryRequest.required, ["participantId"]);
  assert.equal(operation.responses[200].content["application/json"].schema.$ref, "#/components/schemas/GuestRecoveryEnvelope");
  assert.deepEqual(schemas.GuestRecoveryEnvelope.properties.data.required, ["recoveryUrl"]);
  for (const name of ["TimePollParticipant", "TimePollInvitation"]) {
    assert.equal(schemas[name].properties.needsGuestRecovery.type, "boolean");
    assert.equal(schemas[name].properties.recoveryUrl, undefined);
  }
  assert.equal(schemas.TimePoll.properties.recoveryUrl, undefined);
});

test("authenticated collaborative updates accept the domain request fields and return the updated timetable", () => {
  for (const [path, name, validator] of [
    ["options", "SuggestTimePollOptionRequest", suggestPollOptionSchema],
    ["options/interest", "SetTimePollOptionInterestRequest", pollOptionInterestSchema],
    ["preferences", "SaveTimePollPreferencesRequest", pollPreferencesSchema],
  ] as const) {
    const operation = spec.paths[poll + path].post;
    assert.deepEqual(operation.security, signedIn);
    assert.equal(operation.requestBody.content["application/json"].schema.$ref, `#/components/schemas/${name}`);
    assert.deepEqual(Object.keys(schemas[name].properties).sort(), Object.keys(validator.shape).sort());
    assert.equal(schemas[name].additionalProperties, false);
    assert.equal(operation.responses[200].content["application/json"].schema.$ref, "#/components/schemas/TimePollEnvelope");
  }
  assert.deepEqual(schemas.SuggestTimePollOptionRequest.properties.kind.enum, suggestPollOptionSchema.shape.kind.options);
  assert.deepEqual(schemas.SaveTimePollPreferencesRequest.required, ["optionIds"]);
  assert.deepEqual(schemas.SaveTimePollPreferencesRequest.properties.optionKinds.items.enum, ["ACTIVITY", "LOCATION"]);
  assert.equal(schemas.SaveTimePollPreferencesRequest.properties.optionKinds.maxItems, 2);
  assert.equal(schemas.SaveTimePollPreferencesRequest.properties.slotIds.maxItems, 3100);
  assert.equal(schemas.TimePoll.properties.collaboration.$ref, "#/components/schemas/TimePollCollaboration");
});

test("editing plan details requires a change and availability can keep a newer participant name", () => {
  const details = schemas.UpdateTimePollDetailsRequest;
  assert.equal(details.additionalProperties, false);
  assert.equal(details.minProperties, 1);
  assert.equal(details.required, undefined);
  for (const invalid of [{}, { title: " " }, { location: null }, { title: "Chess", extra: true }]) {
    assert.equal(updateTimePollDetailsSchema.safeParse(invalid).success, false);
  }
  assert.deepEqual(updateTimePollDetailsSchema.parse({ location: " " }), { location: "" });
  assert.deepEqual(updateTimePollDetailsSchema.parse({ title: " Chess " }), { title: "Chess" });
  assert.deepEqual(schemas.SaveTimePollResponseRequest.required, ["displayName", "slotIds"]);
  assert.equal(schemas.SaveTimePollResponseRequest.properties.preserveDisplayName.type, "boolean");
  assert.equal(schemas.TimePoll.properties.myReplyRevision.type, "string");
  assert.equal(schemas.RespondPollInvitationRequest.properties.expectedReplyRevision.type, "string");
  assert.deepEqual(schemas.RespondPollInvitationRequest.required, ["status", "version"]);
  const reply = { status: "ACCEPTED", version: 1 };
  assert.ok(respondPollInvitationSchema.safeParse(reply).success);
  for (const expectedReplyRevision of ["none", "2030-01-03T22:00:00.001Z"]) {
    assert.ok(respondPollInvitationSchema.safeParse({ ...reply, expectedReplyRevision }).success);
  }
  for (const expectedReplyRevision of [null, 1, "", "wrong"]) {
    assert.equal(respondPollInvitationSchema.safeParse({ ...reply, expectedReplyRevision }).success, false);
  }
  assert.equal(saveTimePollResponseSchema.safeParse({ displayName: "Jo", slotIds: [], preserveDisplayName: true }).success, true);
});

test("weekly drafts are account-scoped and expose no prior participants or answers", () => {
  const entry = spec.paths[poll + "weekly-plan"];
  for (const operation of [entry.get, entry.post, spec.paths["/api/v1/me/weekly-plans"].get]) {
    assert.deepEqual(operation.security, signedIn);
    assert.ok(operation.responses[403]);
  }
  for (const operation of [entry.get, entry.post]) {
    assert.equal(operation.responses[409].$ref, "#/components/responses/Error",
      "A fixed activity outside one local poll day requires manual planning.");
  }
  assert.deepEqual(schemas.WeeklyPlanChangeRequest.required, ["action", "occurrenceDate"]);
  assert.deepEqual(schemas.WeeklyPlanChangeRequest.properties.action.enum, weeklyPlanChange.shape.action.options);
  assert.equal(schemas.WeeklyPlan.additionalProperties, false);
  assert.ok(schemas.WeeklyPlan.required.includes("revision"));
  assert.ok(!schemas.WeeklyPlan.required.includes("weekId"));
  assert.equal(schemas.WeeklyPlan.properties.weekId.pattern, "^[A-Za-z0-9_-]{32}$");
  assert.equal(schemas.WeeklyPlanChangeRequest.properties.expectedRevision.pattern, "^[a-f0-9]{64}$");
  assert.equal(schemas.WeeklyPlan.properties.revision.pattern, schemas.WeeklyPlanChangeRequest.properties.expectedRevision.pattern);
  assert.deepEqual(Object.keys(schemas.WeeklyPlan.properties).sort(), [
    "dates", "draftReady", "endMinute", "isPlus", "location", "occurrenceDate", "revision",
    "skippedLocalDate", "sourceId", "sourceToken", "startMinute", "status", "timeZone", "title", "weekId",
  ]);
  assert.deepEqual(schemas.WeeklyPlanChangeEnvelope.properties.data.properties.createdPollToken.type, ["string", "null"]);
});

test("the release limits invitation links and rosters to 20 without accepting an unbounded null", () => {
  const request = schemas.SendPollInvitationsRequest;
  assert.equal(schemas.CreateTimePollRequest.properties.expectedCount.maximum, 20);
  assert.equal(request.properties.attendeeIds.maxItems, 20);
  assert.equal(request.properties.linkParticipantCount.type, "integer");
  assert.equal(request.properties.linkParticipantCount.maximum, 20);
  assert.equal(request.required.includes("linkParticipantCount"), false);
});

test("only account membership and verified Plus transactions return subscription purchase state", () => {
  const state = spec.paths["/api/v1/me/membership"].get;
  const purchase = spec.paths["/api/v1/me/membership/transactions"].post;
  for (const operation of [state, purchase]) {
    assert.deepEqual(operation.security, signedIn);
    assert.equal(operation.responses[200].content["application/json"].schema.$ref, "#/components/schemas/SubscriptionMembershipEnvelope");
  }
  assert.deepEqual(schemas.SubscriptionMembershipStatus.required, ["tier", "plusExpiresAt", "storeKit"]);
  assert.equal(schemas.MembershipStatus.properties.storeKit, undefined);
  assert.deepEqual(schemas.PlusStoreKitStatus.properties.productId.enum, ["app.sideseat.plus.monthly"]);
  assert.deepEqual(schemas.PlusStoreKitStatus.properties.environment.enum, ["Production", "Sandbox", null]);
  assert.equal(schemas.PlusStoreKitStatus.properties.appAccountToken.format, "uuid");
  assert.deepEqual(schemas.VerifyPlusTransactionRequest.required, ["signedTransaction"]);
  assert.equal(schemas.VerifyPlusTransactionRequest.properties.signedTransaction.maxLength, 65_536);
  for (const code of [409, 422, 429, 503]) assert.ok(purchase.responses[code]);
});

test("App Store server notifications require an Apple payload and do not depend on a user session", () => {
  const notification = spec.paths["/api/v1/storekit/notifications"].post;
  assert.deepEqual(notification.security, []);
  assert.equal(notification.requestBody.content["application/json"].schema.$ref, "#/components/schemas/StoreKitNotificationRequest");
  assert.deepEqual(schemas.StoreKitNotificationRequest.required, ["signedPayload"]);
  assert.equal(schemas.StoreKitNotificationRequest.properties.signedPayload.maxLength, 131_072);
  assert.equal(schemas.StoreKitNotificationRequest.additionalProperties, false);
});

test("expired-account resubscription preflight never returns a membership or the original owner", () => {
  const operation = spec.paths["/api/v1/me/membership/resubscription"].post;
  assert.deepEqual(operation.security, signedIn);
  assert.equal(operation.requestBody.content["application/json"].schema.$ref, "#/components/schemas/VerifyPlusTransactionRequest");
  assert.equal(operation.responses[200].content["application/json"].schema.$ref, "#/components/schemas/PlusResubscriptionEnvelope");
  const result = schemas.PlusResubscriptionEnvelope.properties.data;
  assert.deepEqual(result.required, ["canResubscribe"]);
  assert.deepEqual(Object.keys(result.properties), result.required);
  assert.equal(result.additionalProperties, false);
  assert.deepEqual(result.properties.canResubscribe.enum, [true]);
  for (const code of [401, 409, 422, 429, 503]) assert.ok(operation.responses[code]);
});

test("direct receipts require an explicit message ID and document the upgrade signal", () => {
  const thread = "/api/v1/connections/{connectionId}/";
  const operation = spec.paths[thread + "read"].post;
  const request = operation.requestBody;
  assert.equal(request.required, true);
  assert.ok(operation.responses[422]);
  assert.match(operation.description, /422 CLIENT_UPDATE_REQUIRED/);
  assert.match(operation.description, /422 INVALID_REQUEST/);
  const schema = request.content["application/json"].schema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["lastReadMessageId"]);
  assert.deepEqual(Object.keys(schema.properties), ["lastReadMessageId"]);
  assert.equal(schema.properties.lastReadMessageId.minLength, 1);
  assert.equal(schema.properties.lastReadMessageId.maxLength, 128);
  assert.equal(schema.properties.lastReadMessageId.pattern, "^\\S+$");
  const params = spec.paths[thread + "messages"].get.parameters;
  const cursor = params.find((p: { name: string }) => p.name === "readCursor");
  assert.deepEqual(cursor.schema.enum, ["message"]);
  assert.equal(cursor.deprecated, true);
});
