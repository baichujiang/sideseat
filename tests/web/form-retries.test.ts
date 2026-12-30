import assert from "node:assert/strict";
import test from "node:test";
import { FormRetries } from "../../lib/web/form-retries";

test("reverting an unsent edit retries the same write only inside the same form", () => {
  const retries = new FormRetries();
  const original = retries.key("A", 0);
  assert.ok(original);
  assert.notEqual(retries.key("B", 1), original);
  assert.equal(retries.key("A", 2), original);
  assert.notEqual(new FormRetries().key("A", 2), original);
  retries.clear();
  assert.notEqual(retries.key("A", 3), original);
});

test("a stale form cannot silently resubmit after the server's replay window", () => {
  const retries = new FormRetries();
  const key = retries.key("A", 0);
  assert.equal(retries.key("A", 86_399_999), key);
  assert.equal(retries.key("A", 86_400_000), null);
  assert.ok(retries.key("B", 86_400_001));
  assert.equal(retries.key("A", 86_400_002), null);
});
