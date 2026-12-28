import test from "node:test";
import assert from "node:assert/strict";
import { readMessageWindow } from "../../lib/web/direct-history";

const row = (n: number) => ({ id: String(n), body: "message " + n, deletedAt: null as string | null });
const page = (from: number, to: number) => ({
  messages: Array.from({ length: to - from + 1 }, (_, i) => row(from + i)),
  hasMore: from > 1, revision: "v" + to,
});

test("refreshing an expanded conversation keeps every intervening id exactly once", async () => {
  const calls: string[] = [];
  const refreshed = await readMessageWindow(page(112, 161), page(1, 60), async cursor => {
    calls.push(cursor);
    const n = Number(cursor);
    return page(Math.max(1, n - 50), n - 1);
  });
  assert.deepEqual(calls, ["112", "62", "12"]);
  assert.deepEqual(refreshed.messages, page(1, 161).messages);
  assert.equal(refreshed.hasMore, false);
});

test("a previous page is refreshed on retraction without expanding unrelated history", async () => {
  const result = await readMessageWindow(page(62, 111), page(11, 110), async cursor => {
    const n = Number(cursor);
    const value = page(Math.max(1, n - 50), n - 1);
    const retracted = value.messages.find(item => item.id === "12");
    if (retracted) { retracted.body = ""; retracted.deletedAt = "2026-01-02"; }
    return value;
  });
  assert.equal(result.messages.length, 101);
  assert.equal(result.messages[0].id, "11");
  assert.equal(result.messages[1].body, "");
  assert.equal(result.hasMore, true);
});

test("an unchanged realtime revision avoids a history fetch", async () => {
  const loaded = page(1, 60);
  assert.equal(await readMessageWindow(page(11, 60), loaded, async () => {
    throw new Error("unexpected request");
  }), loaded);
});

test("failed or repeated cursors cannot truncate history before a successful retry", async () => {
  const prior = page(1, 60);
  const recent = page(112, 161);
  await assert.rejects(readMessageWindow(recent, prior, async id => {
    if (id === "112") return page(62, 111);
    throw new Error("offline");
  }), /offline/);
  let reads = 0;
  await assert.rejects(readMessageWindow(recent, prior, async () => {
    reads += 1;
    return recent;
  }), /刷新/);
  assert.equal(reads, 1);
  assert.deepEqual(prior, page(1, 60));
  const result = await readMessageWindow(recent, prior, async id => page(Math.max(1, Number(id) - 50), Number(id) - 1));
  assert.deepEqual(result.messages, page(1, 161).messages);
});
