import test from "node:test";
import assert from "node:assert/strict";
import { YouTubeAdapter } from "./youtube";
import { ProviderOAuthError } from "./types";

test("YouTubeAdapter beginOAuth uses YOUTUBE_REDIRECT_URI override when configured", async (t) => {
  const prevEnv = process.env;
  process.env = {
    ...prevEnv,
    GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
    YOUTUBE_REDIRECT_URI: "https://social.peersglobal.com/api/v1/oauth/youtube/callback",
  };
  t.after(() => {
    process.env = prevEnv;
  });

  const adapter = new YouTubeAdapter();
  const auth = await adapter.beginOAuth({
    workspaceId: "w",
    userId: "u",
    state: "state123",
    redirectUri: "https://fallback.example/api/v1/oauth/youtube/callback",
    codeVerifier: "verifier123",
  });

  const parsed = new URL(auth.url);
  assert.equal(
    parsed.searchParams.get("redirect_uri"),
    "https://social.peersglobal.com/api/v1/oauth/youtube/callback"
  );
  assert.equal(parsed.searchParams.get("access_type"), "offline");
  assert.equal(parsed.searchParams.get("prompt"), "consent");
});

test("YouTubeAdapter classifies token exchange errors into safe ProviderOAuthError reasons", async (t) => {
  const prevEnv = process.env;
  process.env = {
    ...prevEnv,
    GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
  };
  t.after(() => {
    process.env = prevEnv;
  });

  const adapter = new YouTubeAdapter();

  for (const [errorCode, expectedReason] of [
    ["redirect_uri_mismatch", "oauth_redirect_mismatch"],
    ["invalid_client", "oauth_client_error"],
    ["invalid_grant", "oauth_token_error"],
  ] as const) {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json(
        { error: errorCode, error_description: "details" },
        { status: 400 }
      )
    );

    await assert.rejects(
      () =>
        adapter.handleOAuthCallback({
          code: "code",
          state: "state",
          redirectUri: "https://social.peersglobal.com/api/v1/oauth/youtube/callback",
        }),
      (err: unknown) =>
        err instanceof ProviderOAuthError && err.reason === expectedReason
    );
  }
});

test("YouTubeAdapter classifies YouTube Data API v3 disabled, scope errors, and channel lookup", async (t) => {
  const adapter = new YouTubeAdapter();

  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        error: {
          code: 403,
          message: "YouTube Data API v3 has not been used in project 123 before or it is disabled.",
          errors: [{ reason: "accessNotConfigured" }],
        },
      },
      { status: 403 }
    )
  );
  await assert.rejects(
    () => adapter.listEligibleAccounts({ accessToken: "tok", grantedScopes: [] }),
    (err: unknown) =>
      err instanceof ProviderOAuthError && err.reason === "youtube_api_disabled"
  );

  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        error: {
          code: 403,
          message: "Insufficient Permission",
          errors: [{ reason: "insufficientPermissions" }],
        },
      },
      { status: 403 }
    )
  );
  await assert.rejects(
    () => adapter.listEligibleAccounts({ accessToken: "tok", grantedScopes: [] }),
    (err: unknown) =>
      err instanceof ProviderOAuthError && err.reason === "youtube_scope_missing"
  );

  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      items: [
        {
          id: "UC123456789",
          snippet: { title: "Test Channel", customUrl: "@testchannel" },
        },
      ],
    })
  );
  const channels = await adapter.listEligibleAccounts({
    accessToken: "tok",
    grantedScopes: [],
  });
  assert.equal(channels.length, 1);
  assert.equal(channels[0].externalAccountId, "UC123456789");
  assert.equal(channels[0].accountType, "youtube_channel");
});
