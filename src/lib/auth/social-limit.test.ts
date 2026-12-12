import assert from "node:assert/strict";
import test from "node:test";
import { checkSocialLimit, socialAccountLimit } from "./social-limit";

test("production exemption applies only to the named workspace and preserves expiry", async t => {
  const original = process.env;
  process.env = { ...original, NODE_ENV: "production", LOCAL_UNLIMITED_SOCIAL_WORKSPACE: "other",
    UNLIMITED_SOCIAL_WORKSPACE_ID: "selected" };
  t.after(() => { process.env = original; });
  assert.equal(socialAccountLimit("selected", 5), null);
  assert.equal(socialAccountLimit("other"), 5);
  assert.equal(socialAccountLimit("other", 25), 25);
  const tx = {
    select: () => ({ from: () => ({ where: async () => [{ status: "active", paidUntil: new Date(0) }] }) }),
  } as unknown as Parameters<typeof checkSocialLimit>[0];
  await assert.rejects(checkSocialLimit(tx, "selected"), { status: 403 });
  delete process.env.UNLIMITED_SOCIAL_WORKSPACE_ID;
  assert.equal(socialAccountLimit("selected"), 5);
});
