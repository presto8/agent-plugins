import assert from "node:assert/strict";
import test from "node:test";

import plugin from "./index.js";

test("exports the V2 plugin definition for global discovery", () => {
  assert.equal(plugin.id, "avo.session-theme-title");
  assert.equal(typeof plugin.setup, "function");
});
