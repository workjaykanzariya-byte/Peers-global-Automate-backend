import assert from "node:assert/strict";
import test from "node:test";
import { socialAccountLimit } from "./social-limit";

test("social account limits are disabled for every workspace", async () => {
  assert.equal(socialAccountLimit("workspace-a", 5), null);
  assert.equal(socialAccountLimit("workspace-b", 25), null);
});
