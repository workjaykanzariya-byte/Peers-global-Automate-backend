import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getProviderAdapter } from "./registry";
import { GET } from "../../api/v1/oauth/[provider]/callback/route";

test("Pinterest callback keeps available slots and continues reconnects", async t => {
  const adapter = getProviderAdapter("pinterest")!;
  const globals = globalThis as typeof globalThis & { __pulseDb?: unknown };
  const previous = globals.__pulseDb;
  const env = process.env;
  process.env = { ...env, UNLIMITED_SOCIAL_WORKSPACE_ID: "unlimited", FRONTEND_URL: "https://example.org" };
  t.after(() => { globals.__pulseDb = previous; process.env = env; });
  let total = 4;
  let workspaceId = "limited";
  let reconnect = false;
  let updated = 0;
  let index = 0;
  t.mock.method(adapter, "handleOAuthCallback", async () => ({ accessToken: "mock" }));
  t.mock.method(adapter, "listEligibleAccounts", async () =>
    ["a", "b", "c"].map(externalAccountId => ({ externalAccountId })));
  t.mock.method(adapter, "getCapabilities", async () => ({}));
  const tx = {
    execute: async () => {},
    select: (fields: Record<string, unknown>) => ({ from: () => ({ where: () =>
      fields.id ? { limit: () => reconnect && ++index === 3 ? [{ id: "existing" }] : [] }
        : fields.total ? [{ total }] : [{ status: "active", maxSocialAccounts: 5 }]
    }) }),
    insert: () => ({ values: () => ({
      returning: () => [{ id: String(++total) }],
      onConflictDoUpdate: () => {},
    }) }),
    update: () => ({ set: () => ({ where: () => updated++ }) }),
  };
  globals.__pulseDb = {
    delete: () => ({ where: () => ({ returning: () => [{ workspaceId }] }) }),
    transaction: (run: (db: typeof tx) => unknown) => run(tx),
  };
  async function callback() {
    const response = await GET(new NextRequest("https://example.org/callback?state=test&code=test"),
      { params: Promise.resolve({ provider: "pinterest" }) });
    return response.headers.get("location");
  }
  assert.equal(await callback(), "https://example.org/settings?connected=1&skipped=2");
  assert.equal(total, 5);
  assert.equal(await callback(), "https://example.org/settings?connection_error=limit");
  reconnect = true;
  assert.equal(await callback(), "https://example.org/settings?connected=1&skipped=2");
  assert.equal(updated, 1);
  assert.equal(total, 5);
  workspaceId = "unlimited";
  assert.equal(await callback(), "https://example.org/settings?connected=1");
  assert.equal(total, 8);
});
