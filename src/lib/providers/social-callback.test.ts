import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getProviderAdapter } from "./registry";
import { ProviderOAuthError } from "./types";
import { GET } from "../../api/v1/oauth/[provider]/callback/route";
import { accountCapabilities, auditLogs, oauthCredentials, socialAccounts } from "@/db/schema";
import { decryptSecret } from "@/lib/security/crypto";

test("Pinterest callback connects all eligible boards and continues reconnects", async t => {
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
  assert.equal(await callback(), "https://example.org/settings?connected=1");
  assert.equal(total, 7);
  assert.equal(await callback(), "https://example.org/settings?connected=1");
  assert.equal(total, 10);
  reconnect = true;
  assert.equal(await callback(), "https://example.org/settings?connected=1");
  assert.equal(updated, 1);
  assert.equal(total, 12);
  workspaceId = "unlimited";
  assert.equal(await callback(), "https://example.org/settings?connected=1");
  assert.equal(total, 15);
});

test("Facebook callback stages Pages and the personal profile with the correct tokens", async (t) => {
  const adapter = getProviderAdapter("meta_facebook")!;
  const globals = globalThis as typeof globalThis & { __pulseDb?: unknown };
  const previous = globals.__pulseDb;
  const previousEnv = process.env;
  process.env = { ...previousEnv, FRONTEND_URL: "https://example.org" };
  t.after(() => {
    globals.__pulseDb = previous;
    process.env = previousEnv;
  });

  const savedAccounts: Array<Record<string, unknown>> = [];
  const savedCredentials: Array<Record<string, unknown>> = [];
  const savedAudit: Array<Record<string, unknown>> = [];
  const tx = {
    execute: async () => undefined,
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (table === socialAccounts) {
          savedAccounts.push(row);
          return { returning: async () => [{ id: `pending-${savedAccounts.length}` }] };
        }
        if (table === oauthCredentials) {
          savedCredentials.push(row);
          return { onConflictDoUpdate: async () => undefined };
        }
        if (table === accountCapabilities) {
          return { onConflictDoUpdate: async () => undefined };
        }
        if (table === auditLogs) {
          savedAudit.push(row);
          return undefined;
        }
        throw new Error("Unexpected table inserted in Facebook callback test.");
      },
    }),
  };
  globals.__pulseDb = {
    delete: () => ({ where: () => ({ returning: async () => [{
      workspaceId: "workspace-1",
      userId: "user-1",
      providerKey: "meta_facebook",
      state: "state-1",
      redirectUri: "https://example.org/api/v1/oauth/meta_facebook/callback",
      clientPlatform: "web",
    }] }) }),
    transaction: (run: (db: typeof tx) => unknown) => run(tx),
  };

  t.mock.method(adapter, "handleOAuthCallback", async () => ({
    accessToken: "user-token",
    grantedScopes: ["public_profile", "pages_show_list", "pages_read_engagement", "pages_manage_posts"],
  }));
  t.mock.method(adapter, "listEligibleAccounts", async () => [
    {
      externalAccountId: "page-1",
      providerAccessToken: "page-token-1",
      displayName: "Ada Business",
      handle: "page-1",
      accountType: "facebook_page",
    },
    {
      externalAccountId: "user-1",
      displayName: "Ada Profile",
      handle: "user-1",
      accountType: "facebook_profile",
    },
  ]);

  const response = await GET(
    new NextRequest("https://example.org/callback?state=state-1&code=code-1"),
    { params: Promise.resolve({ provider: "meta_facebook" }) }
  );

  assert.deepEqual(savedAccounts.map((account) => account.healthStatus), [
    "pending_selection",
    "connected",
  ]);
  assert.deepEqual(savedAudit.map((event) => event.action), [
    "social_account.selection_pending",
    "social_account.connected",
  ]);
  assert.deepEqual(savedCredentials.map((credential) =>
    decryptSecret(String(credential.encryptedAccessToken))
  ), ["page-token-1", "user-token"]);
});

test("Facebook callback forwards specific safe error reason and request_id instead of generic failure", async (t) => {
  const adapter = getProviderAdapter("meta_facebook")!;
  const globals = globalThis as typeof globalThis & { __pulseDb?: unknown };
  const previous = globals.__pulseDb;
  const previousEnv = process.env;
  process.env = { ...previousEnv, FRONTEND_URL: "https://example.org" };
  t.after(() => {
    globals.__pulseDb = previous;
    process.env = previousEnv;
  });

  globals.__pulseDb = {
    delete: () => ({ where: () => ({ returning: async () => [{
      workspaceId: "workspace-1",
      userId: "user-1",
      providerKey: "meta_facebook",
      state: "state-2",
      redirectUri: "https://example.org/api/v1/oauth/meta_facebook/callback",
      clientPlatform: "web",
    }] }) }),
  };

  t.mock.method(adapter, "handleOAuthCallback", async () => ({
    accessToken: "user-token",
    grantedScopes: ["public_profile"],
  }));
  t.mock.method(adapter, "listEligibleAccounts", async () => {
    throw new ProviderOAuthError(
      "meta_pages_permission_missing",
      "Facebook did not grant pages_show_list.",
      "200",
      "12345"
    );
  });

  const response = await GET(
    new NextRequest("https://example.org/callback?state=state-2&code=code-2"),
    { params: Promise.resolve({ provider: "meta_facebook" }) }
  );
  const location = new URL(response.headers.get("location")!);
  assert.equal(location.pathname, "/settings");
  assert.equal(location.searchParams.get("connection_error"), "meta_pages_permission_missing");
  assert.equal(location.searchParams.get("error_code"), "200");
  assert.equal(location.searchParams.get("error_subcode"), "12345");
  assert.match(location.searchParams.get("request_id") ?? "", /^req_[a-f0-9]+$/i);
});
