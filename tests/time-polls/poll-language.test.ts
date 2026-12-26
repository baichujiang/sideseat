import test from "node:test";
import assert from "node:assert/strict";
import { pollError, pollLanguage, pollText } from "../../lib/time-polls/poll-language";
import { pollDate } from "../../lib/time-polls/browser-types";

test("guest locale prioritizes an explicit preference, otherwise follows a supported browser language", () => {
  assert.equal(pollLanguage("en", "de-DE,de;q=0.9"), "en");
  assert.equal(pollLanguage("zh-CN", "de-AT"), "zh-CN");
  assert.equal(pollLanguage(undefined, "fr-FR,zh;q=0.4,de-DE;q=0.9,en;q=0.6"), "de");
  assert.equal(pollLanguage("unknown", "de;q=0,en-GB;q=0.6"), "en");
  assert.equal(pollLanguage(undefined, "zh-Hans-CN,en;q=0.2"), "zh-CN");
  assert.equal(pollLanguage(undefined, "fr-CA"), "en");
  assert.equal(pollLanguage(undefined, null), "en");
});

test("German guest dates, availability, confirmation and recovery use the same language", () => {
  const de = pollText("de");
  assert.match(pollDate("2027-01-09", "de"), /Sa/);
  assert.equal(de("提交空闲", "Submit my availability"), "Freie Zeiten senden");
  assert.equal(de("确认参加", "Confirm participation"), "Zusagen");
  assert.match(pollError("de", "This recovery link is invalid or has been replaced. Use your personal recovery link."), /ungültig/);
});
