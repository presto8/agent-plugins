import assert from "node:assert/strict";
import test from "node:test";

import { parseTitleResponse, recentUserMessages, shouldCheckTitle } from "./logic.js";

test("checks only every third completed turn", () => {
  assert.equal(shouldCheckTitle(1), false);
  assert.equal(shouldCheckTitle(2), false);
  assert.equal(shouldCheckTitle(3), true);
  assert.equal(shouldCheckTitle(6), true);
  assert.equal(shouldCheckTitle(0), false);
});

test("selects and bounds recent user messages in chronological order", () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({
    type: index === 8 ? "assistant" : "user",
    text: `message ${index}`,
  }));

  assert.deepEqual(recentUserMessages(messages, 3), [
    "message 6",
    "message 7",
    "message 9",
  ]);
});

test("clips oversized user messages", () => {
  assert.deepEqual(recentUserMessages([{ type: "user", text: "x".repeat(1300) }]), [
    `${"x".repeat(1200)}…`,
  ]);
});

test("ignores KEEP and empty title responses", () => {
  assert.equal(parseTitleResponse("KEEP", "Current title"), null);
  assert.equal(parseTitleResponse('"KEEP"', "Current title"), null);
  assert.equal(parseTitleResponse("'UNCHANGED'", "Current title"), null);
  assert.equal(parseTitleResponse("`NO CHANGE`", "Current title"), null);
  assert.equal(parseTitleResponse("  ", "Current title"), null);
});

test("normalizes and bounds a suggested title", () => {
  assert.equal(parseTitleResponse('  "Fix OpenCode session titles"  ', "Old"), "Fix OpenCode session titles");
  assert.equal(parseTitleResponse("x".repeat(100), "Old"), "x".repeat(64));
});

test("rejects multiline output and unchanged titles", () => {
  assert.equal(parseTitleResponse("Title\nExplanation", "Old"), null);
  assert.equal(parseTitleResponse(" Old ", "Old"), null);
});

test("ignores leading and trailing newlines around a title", () => {
  assert.equal(parseTitleResponse("  New title\n", "Old"), "New title");
  assert.equal(parseTitleResponse("\nNew title\r\n", "Old"), "New title");
});
