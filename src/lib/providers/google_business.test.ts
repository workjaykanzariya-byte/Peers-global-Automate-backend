import test from "node:test";
import assert from "node:assert/strict";
import { GoogleBusinessAdapter } from "./google_business";
import { getProviderCatalogEntry } from "./registry";
import { ProviderOAuthError } from "./types";

test("getProviderCatalogEntry('google_business') reflects adapter support and live env config", (t) => {
  const prevEnv = process.env;
  t.after(() => {
    process.env = prevEnv;
  });

  process.env = { ...prevEnv };
  delete process.env.GOOGLE_BUSINESS_CLIENT_ID;
  delete process.env.GOOGLE_BUSINESS_CLIENT_SECRET;

  const unconfigured = getProviderCatalogEntry("google_business");
  assert.ok(unconfigured);
  assert.equal(unconfigured.adapterAvailable, true);
  assert.equal(unconfigured.configured, false);
  assert.deepEqual(unconfigured.potentialCoverage, ["Locations"]);
  assert.deepEqual(unconfigured.supportedActions, {
    oauth: true,
    publish: false,
    reply: false,
    metrics: false,
  });

  process.env.GOOGLE_BUSINESS_CLIENT_ID = "gbp-client-id";
  process.env.GOOGLE_BUSINESS_CLIENT_SECRET = "gbp-client-secret";

  const configured = getProviderCatalogEntry("google_business");
  assert.ok(configured);
  assert.equal(configured.configured, true);
});

test("GoogleBusinessAdapter beginOAuth uses GOOGLE_BUSINESS_REDIRECT_URI and business.manage scope", async (t) => {
  const prevEnv = process.env;
  process.env = {
    ...prevEnv,
    GOOGLE_BUSINESS_CLIENT_ID: "gbp-client-id",
    GOOGLE_BUSINESS_CLIENT_SECRET: "gbp-client-secret",
    GOOGLE_BUSINESS_REDIRECT_URI:
      "https://social.peersglobal.com/api/v1/oauth/google_business/callback",
    GOOGLE_BUSINESS_SCOPES: "https://www.googleapis.com/auth/business.manage",
  };
  t.after(() => {
    process.env = prevEnv;
  });

  const adapter = new GoogleBusinessAdapter();
  const auth = await adapter.beginOAuth({
    workspaceId: "w1",
    userId: "u1",
    state: "state-abc",
    redirectUri: "https://fallback.example/callback",
  });

  const parsed = new URL(auth.url);
  assert.equal(
    parsed.searchParams.get("redirect_uri"),
    "https://social.peersglobal.com/api/v1/oauth/google_business/callback"
  );
  assert.ok(
    parsed.searchParams
      .get("scope")
      ?.includes("https://www.googleapis.com/auth/business.manage")
  );
  assert.equal(parsed.searchParams.get("access_type"), "offline");
  assert.equal(parsed.searchParams.get("state"), "state-abc");
});

test("GoogleBusinessAdapter handleOAuthCallback rejects missing business.manage scope", async (t) => {
  const prevEnv = process.env;
  const prevFetch = globalThis.fetch;
  process.env = {
    ...prevEnv,
    GOOGLE_BUSINESS_CLIENT_ID: "gbp-client-id",
    GOOGLE_BUSINESS_CLIENT_SECRET: "gbp-client-secret",
  };
  t.after(() => {
    process.env = prevEnv;
    globalThis.fetch = prevFetch;
  });

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        access_token: "access-123",
        expires_in: 3600,
        scope: "openid email",
      }),
      { status: 200 }
    )) as typeof fetch;

  const adapter = new GoogleBusinessAdapter();
  await assert.rejects(
    () =>
      adapter.handleOAuthCallback({
        code: "auth-code",
        state: "state-abc",
        redirectUri: "https://social.peersglobal.com/api/v1/oauth/google_business/callback",
      }),
    (err: unknown) =>
      err instanceof ProviderOAuthError &&
      err.reason === "google_business_scope_missing"
  );
});

test("GoogleBusinessAdapter listEligibleAccounts classifies disabled API and maps locations", async (t) => {
  const prevFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = prevFetch;
  });

  const adapter = new GoogleBusinessAdapter();

  // 1. API not enabled/approved
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error: {
          status: "PERMISSION_DENIED",
          message: "My Business Account Management API has not been used in project 123 or it is disabled.",
          errors: [{ reason: "accessNotConfigured" }],
        },
      }),
      { status: 403 }
    )) as typeof fetch;

  await assert.rejects(
    () =>
      adapter.listEligibleAccounts({
        accessToken: "token",
        grantedScopes: ["https://www.googleapis.com/auth/business.manage"],
      }),
    (err: unknown) =>
      err instanceof ProviderOAuthError &&
      err.reason === "google_business_api_disabled"
  );

  // 2. Accounts + Locations success
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("mybusinessaccountmanagement.googleapis.com/v1/accounts")) {
      return new Response(
        JSON.stringify({
          accounts: [{ name: "accounts/101", accountName: "Peers Global" }],
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        locations: [
          {
            name: "locations/202",
            title: "Peers Global HQ",
            storefrontAddress: {
              locality: "Ahmedabad",
              administrativeArea: "GJ",
            },
          },
        ],
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const locations = await adapter.listEligibleAccounts({
    accessToken: "token",
    grantedScopes: ["https://www.googleapis.com/auth/business.manage"],
  });

  assert.equal(locations.length, 1);
  assert.equal(locations[0].externalAccountId, "accounts/101/locations/202");
  assert.equal(locations[0].displayName, "Peers Global HQ");
  assert.equal(locations[0].handle, "Ahmedabad, GJ");
  assert.equal(locations[0].accountType, "google_business_location");
});
