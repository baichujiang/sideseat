import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("the private feedback list and detail share a readable title without splitting a character", async () => {
  const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
  const original = resolver._resolveFilename;
  const stub = fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url));
  resolver._resolveFilename = function (id, ...args) {
    return id === "server-only" ? stub : original.call(this, id, ...args);
  };
  try {
    const { feedbackTitle } = await import("../../lib/api/v1/feedback-service");
    const prefix = "A".repeat(79);
    for (const ending of ["📅", "👋🏽", "👩‍💻", "a\u0308", "🇩🇪", "ß", "字"]) {
      const expected = prefix + ending;
      assert.equal(feedbackTitle(null, expected + "extra"), expected);
    }
    assert.equal(feedbackTitle(null, "Öffnungszeiten ändern\r\nZweite Zeile"), "Öffnungszeiten ändern");
    assert.equal(feedbackTitle("   ", "  Später öffnen  \nAndere Frage"), "Später öffnen");
    assert.equal(feedbackTitle(null, "\n  Erste Frage \rZweite Frage"), "Erste Frage");
    assert.equal(feedbackTitle(null, " \n\t "), "Feedback");
    assert.equal(feedbackTitle("  Eigenes Thema  ", "Vorschlag"), "Eigenes Thema");
    assert.equal(feedbackTitle("B".repeat(100), "Vorschlag"), "B".repeat(100));
    assert.equal(feedbackTitle(null, "b".repeat(81)), "b".repeat(80));
  } finally {
    resolver._resolveFilename = original;
  }
});
