import test from "node:test";
import assert from "node:assert/strict";
import { MetaFacebookAdapter } from "./meta_facebook";

test("Facebook connection returns managed Pages and the personal profile separately", async (t) => {
  const previousEnv = process.env;
  process.env = { ...previousEnv, META_APP_ID: "app-id" };
  t.after(() => {
    process.env = previousEnv;
  });

  const requested: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    requested.push(url);
    if (url.pathname.endsWith("/me")) {
      return Response.json({
        id: "user-1",
        name: "Ada Profile",
        picture: { data: { url: "https://images.example/profile.png" } },
      });
    }
    if (url.pathname.endsWith("/me/accounts")) {
      return Response.json({
        data: [
          {
            id: "page-1",
            name: "Ada Business",
            access_token: "page-token-1",
            picture: { data: { url: "https://images.example/page.png" } },
          },
        {
          id: "page-2",
          name: "Ada Community",
          access_token: "page-token-2",
        },
        ],
      });
    }
    return Response.json({}, { status: 404 });
  });

  const adapter = new MetaFacebookAdapter();
  const accounts = await adapter.listEligibleAccounts({
    accessToken: "user-token",
    grantedScopes: ["public_profile", "pages_show_list"],
  });

  assert.deepEqual(accounts.map((account) => account.accountType), [
    "facebook_page",
    "facebook_page",
    "facebook_profile",
  ]);
  assert.equal(accounts[0].displayName, "Ada Business");
  assert.equal(accounts[0].providerAccessToken, "page-token-1");
  assert.equal(accounts[1].displayName, "Ada Community");
  assert.equal(accounts[1].providerAccessToken, "page-token-2");
  assert.equal(accounts[2].displayName, "Ada Profile");
  assert.equal(accounts[2].providerAccessToken, undefined);
  assert.ok(requested.every((url) => url.pathname.startsWith("/v27.0/")));
});

test("Facebook Pages can publish while personal profiles are identity-only", async () => {
  const adapter = new MetaFacebookAdapter();
  const page = {
    externalAccountId: "page-1",
    displayName: "Ada Business",
    handle: "page-1",
    accountType: "facebook_page",
  };
  const profile = {
    externalAccountId: "user-1",
    displayName: "Ada Profile",
    handle: "user-1",
    accountType: "facebook_profile",
  };

  assert.equal((await adapter.getCapabilities(page)).canPublish, true);
  assert.equal((await adapter.getCapabilities(profile)).canPublish, false);
  assert.equal((await adapter.getCapabilities(profile)).canSchedule, false);
  assert.equal(
    (await adapter.validatePost(profile, { text: "Hello", mediaMimeTypes: [] })).valid,
    false
  );
  assert.equal(
    (await adapter.publish(profile, { text: "Hello", mediaMimeTypes: [] }, "key")).status,
    "NOT_SUPPORTED"
  );
});

test("Facebook publishing converts uploaded relative image URLs into public photo URLs", async (t) => {
  const previous = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = "https://social.example.test";
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previous;
  });
  let requestedUrl = "";
  let submittedPhotoUrl = "";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requestedUrl = String(input);
    submittedPhotoUrl = new URLSearchParams(init?.body as URLSearchParams).get("url") || "";
    return Response.json({ id: "photo-1", post_id: "page-1_post-1" });
  });
  const result = await new MetaFacebookAdapter().publish(
    { externalAccountId: "page-1", displayName: "Page", handle: "page-1", accountType: "facebook_page" },
    { text: "Caption", mediaUrls: ["/uploads/workspace/image.jpg"], mediaMimeTypes: ["image/jpeg"], accessToken: "test-token" },
    "idempotency"
  );
  assert.match(requestedUrl, /\/page-1\/photos$/);
  assert.equal(submittedPhotoUrl, "https://social.example.test/uploads/workspace/image.jpg");
  assert.equal(result.status, "PUBLISHED");
});

test("Facebook publishing fails clearly instead of silently dropping a non-public image", async (t) => {
  const previous = process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.PUBLIC_MEDIA_BASE_URL;
  t.after(() => {
    if (previous !== undefined) process.env.NEXT_PUBLIC_APP_URL = previous;
  });
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return Response.json({ id: "should-not-publish" });
  });
  const result = await new MetaFacebookAdapter().publish(
    { externalAccountId: "page-1", displayName: "Page", handle: "page-1", accountType: "facebook_page" },
    { text: "Caption", mediaUrls: ["/uploads/workspace/image.jpg"], mediaMimeTypes: ["image/jpeg"], accessToken: "test-token" },
    "idempotency"
  );
  assert.equal(fetchCalled, false);
  assert.equal(result.status, "FAILED");
  assert.equal(result.errorCode, "PUBLIC_MEDIA_URL_REQUIRED");
});

test("Facebook Page discovery skips pages without tokens when publishable pages exist and captures Meta Graph errors", async (t) => {
  const adapter = new MetaFacebookAdapter();

  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/me")) {
      return Response.json({ id: "user-1", name: "Ada Profile" });
    }
    if (url.pathname.endsWith("/me/accounts")) {
      return Response.json({
        data: [
          {
            id: "page-publishable",
            name: "Publishable Page",
            access_token: "page-tok",
            tasks: ["MANAGE", "CREATE_CONTENT"],
          },
          {
            id: "page-readonly",
            name: "Read Only Page",
            tasks: ["ANALYZE"],
          },
        ],
      });
    }
    return Response.json({ data: [] });
  });

  const accounts = await adapter.listEligibleAccounts({
    accessToken: "user-token",
    grantedScopes: ["pages_show_list"],
  });
  assert.deepEqual(
    accounts.map((a) => [a.externalAccountId, a.accountType]),
    [
      ["page-publishable", "facebook_page"],
      ["user-1", "facebook_profile"],
    ]
  );
  assert.equal((await adapter.getCapabilities(accounts[0])).canPublish, true);
  assert.equal(
    (await adapter.getCapabilities({ ...accounts[0], tasks: ["ANALYZE"] })).canPublish,
    false
  );
});

test("Facebook token exchange captures Meta error code, subcode, and fbtrace_id", async (t) => {
  const prevEnv = process.env;
  process.env = {
    ...prevEnv,
    META_APP_ID: "app-id",
    META_APP_SECRET: "app-secret",
  };
  t.after(() => {
    process.env = prevEnv;
  });

  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        error: {
          message: "Error validating verification code. Please make sure your redirect_uri is identical.",
          type: "OAuthException",
          code: 100,
          error_subcode: 36008,
          fbtrace_id: "A1b2C3trace",
        },
      },
      { status: 400 }
    )
  );

  const adapter = new MetaFacebookAdapter();
  const auth = await adapter.beginOAuth({
    workspaceId: "ws-1",
    userId: "user-1",
    state: "state-1",
    redirectUri: "https://social.peersglobal.com/api/v1/oauth/meta_facebook/callback",
  });
  assert.equal(new URL(auth.url).searchParams.get("display"), "page");

  await assert.rejects(
    () =>
      adapter.handleOAuthCallback({
        code: "bad-code",
        state: "state-1",
        redirectUri: "https://social.peersglobal.com/api/v1/oauth/meta_facebook/callback",
      }),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes("code 100/36008") &&
      err.message.includes("fbtrace_id=A1b2C3trace") &&
      (err as { providerCode?: string; providerSubcode?: string }).providerCode === "100" &&
      (err as { providerCode?: string; providerSubcode?: string }).providerSubcode === "36008"
  );
});

test("Business login recovers only granted Pages with their own tokens when /me/accounts is empty", async t => {
  const env = process.env;
  process.env = { ...env, META_APP_ID: "app", META_APP_SECRET: "test", FACEBOOK_CONFIG_ID: "config" };
  t.after(() => { process.env = env; });
  const owner = "123";
  const scopes = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/me")) return Response.json({ id: "123", name: "Profile" });
    if (url.pathname.endsWith("/me/accounts")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/me/permissions")) return Response.json({
      data: scopes.map(permission => ({ permission, status: "granted" })),
    });
    if (url.pathname.endsWith("/debug_token")) return Response.json({ data: {
      is_valid: true, app_id: "app", user_id: "123",
      granular_scopes: [
        { scope: "pages_manage_posts", target_ids: ["1", "2", "3"] },
        { scope: "pages_show_list", target_ids: ["1", "2"] },
      ],
    } });
    assert.equal(url.searchParams.get("ids"), "1,2");
    return Response.json({
      "1": { id: "1", name: "Page", access_token: "page-token" },
      "2": { id: "2", name: "Missing token" },
    });
  });
  const adapter = new MetaFacebookAdapter();
  const credential = { accessToken: "user-token", grantedScopes: scopes };
  const accounts = await adapter.listEligibleAccounts(credential);
  assert.deepEqual(accounts.map(a => a.externalAccountId), ["1", "123"]);
  assert.equal(accounts[0].providerAccessToken, "page-token");
});
