import test from "node:test";
import assert from "node:assert/strict";
import { requestPollData } from "../../components/time-polls/poll-request";
import { pollConnectionError, pollError, pollLanguage, pollText } from "../../lib/time-polls/poll-language";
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

test("network rejection has consistent recovery guidance in every guest language", async t => {
  for (const browserMessage of ["Load failed", "Failed to fetch", "NetworkError when attempting to fetch resource."]) {
    const transport = t.mock.method(globalThis, "fetch", async () => { throw new TypeError(browserMessage); });
    await assert.rejects(requestPollData("/participant/recovery", {}), { message: pollConnectionError });
    transport.mock.restore();
  }
  assert.equal(pollError("zh-CN", pollConnectionError), "连接失败，请检查网络后重试。");
  assert.equal(pollError("en", pollConnectionError), "Connection failed. Check your network and try again.");
  assert.equal(pollError("de", pollConnectionError), "Verbindung fehlgeschlagen. Prüfe dein Netzwerk und versuche es erneut.");
});

test("cancelled requests and HTTP business errors stay distinct from a connectivity failure", async t => {
  const abort = new DOMException("Aborted", "AbortError");
  const transport = t.mock.method(globalThis, "fetch", async () => { throw abort; });
  await assert.rejects(requestPollData("/participant", {}), error => error === abort);
  transport.mock.restore();

  const message = "This recovery link is invalid or has been replaced. Use your personal recovery link.";
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { message } }, { status: 409 }));
  await assert.rejects(requestPollData("/participant/recovery", {}), { message });
  assert.match(pollError("zh-CN", message), /恢复链接无效/);
  assert.match(pollError("de", message), /ungültig/);
});
