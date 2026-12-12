import test from "node:test";
import assert from "node:assert/strict";
import { PinterestAdapter } from "./pinterest";

test("Pinterest OAuth, board pagination, refresh and Pin publishing", async (t) => {
  const original = process.env;
  process.env = { ...original, PINTEREST_CLIENT_ID: "123", PINTEREST_CLIENT_SECRET: "demo-secret" };
  t.after(() => { process.env = original; });
  const adapter = new PinterestAdapter();
  const ctx = { state: "nonce", redirectUri: "https://example.org/api/v1/oauth/pinterest/callback", workspaceId: "w", userId: "u" };
  const auth = new URL((await adapter.beginOAuth(ctx)).url);
  assert.equal(auth.searchParams.get("state"), ctx.state);
  assert.equal(auth.searchParams.get("redirect_uri"), ctx.redirectUri);
  assert.ok(!auth.href.includes("demo-secret"));
  const mock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/v5/oauth/token") {
      const params = init.body as URLSearchParams;
      assert.equal(new Headers(init.headers).get("Authorization"), "Basic " + Buffer.from("123:demo-secret").toString("base64"));
      if (params.has("code")) {
        assert.equal(params.get("redirect_uri"), ctx.redirectUri);
        return Response.json({ access_token: "one", refresh_token: "refresh", expires_in: 10 });
      }
      assert.equal(params.get("refresh_token"), "refresh");
      return Response.json({ access_token: "two" });
    }
    if (pathname === "/v5/user_account") return Response.json({ username: "owner" });
    if (pathname === "/v5/boards") {
      const board = { privacy: "PUBLIC", name: "Ideas", owner: { username: "owner" }, id: "34" };
      if (!searchParams.has("bookmark")) return Response.json({ items: [{ ...board, privacy: "SECRET", id: "56" }], bookmark: "next" });
      return Response.json({ items: [board] });
    }
    assert.equal(pathname, "/v5/pins");
    assert.equal(JSON.parse(String(init.body)).board_id, "34");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer two");
    return Response.json({ id: "1234" });
  });
  const cred = await adapter.handleOAuthCallback({ ...ctx, code: "code" });
  const boards = await adapter.listEligibleAccounts(cred);
  assert.deepEqual(boards.map(b => b.externalAccountId), ["34"]);
  const next = await adapter.refreshToken(cred.refreshToken!);
  assert.equal(next.refreshToken, "refresh");
  const post = { text: "Idea", accessToken: next.accessToken, mediaMimeTypes: ["image/jpeg"], mediaUrls: ["https://example.org/image.jpg"] };
  assert.deepEqual(await adapter.publish(boards[0], post), { status: "PUBLISHED", externalPostId: "1234" });
  assert.equal((await adapter.publish(boards[0], { ...post, mediaUrls: [] })).status, "FAILED");
  assert.equal(mock.mock.callCount(), 6);
});

test("Pinterest distinguishes denied profile and board access without leaking response data", async (t) => {
  const adapter = new PinterestAdapter();
  const grantedScopes = ["user_accounts:read", "boards:read", "boards:write", "pins:read", "pins:write"];
  const cred = { accessToken: "private", grantedScopes };
  let denyProfile = true;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (!denyProfile && url.endsWith("/user_account")) return Response.json({ username: "owner" });
    return Response.json({ code: 29, message: "private" }, { status: 403 });
  });
  await assert.rejects(adapter.listEligibleAccounts({ ...cred, grantedScopes: ["pins:write"] }), /missing permissions: .*user_accounts:read/);
  for (const name of ["profile", "boards"]) {
    await assert.rejects(adapter.listEligibleAccounts(cred), (err: Error) => {
      assert.ok(err.message.startsWith("Pinterest " + name));
      assert.match(err.message, /HTTP 403, Pinterest code 29/);
      assert.ok(!err.message.includes("private"));
      return true;
    });
    denyProfile = false;
  }
});

test("Pinterest 6410 uses the authorized profile type without assuming a missing scope", async (t) => {
  const adapter = new PinterestAdapter();
  let accountType = "PINNER";
  t.mock.method(globalThis, "fetch", async (url: string) => url.endsWith("/user_account")
    ? Response.json({ username: "owner", account_type: accountType })
    : Response.json({ code: 6410 }, { status: 403 }));
  const cred = { accessToken: "test", grantedScopes: ["user_accounts:read", "boards:read", "boards:write", "pins:read", "pins:write"] };
  await assert.rejects(adapter.listEligibleAccounts(cred), /6410.*personal account/);
  accountType = "BUSINESS";
  await assert.rejects(adapter.listEligibleAccounts(cred), /6410.*confirmed a business account/);
});

test("boardless profile connects safely and can be matched on reconnect", async (t) => {
  const adapter = new PinterestAdapter();
  const cred = { accessToken: "test", grantedScopes: ["user_accounts:read", "boards:read", "boards:write", "pins:read", "pins:write"] };
  const items: object[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/user_account")) return Response.json({ id: "99", username: "Owner" });
    assert.ok(url.includes("/boards?"));
    return Response.json({ items });
  });
  const [profile] = await adapter.listEligibleAccounts(cred);
  assert.equal(profile.externalAccountId, "profile:99");
  const caps = await adapter.getCapabilities(profile);
  assert.equal(caps.canPublish, false);
  assert.equal(caps.canSchedule, false);
  const result = await adapter.publish(profile, { text: "test", accessToken: "test",
    mediaUrls: ["https://example.org/test.png"], mediaMimeTypes: ["image/png"] });
  assert.match(result.errorMessage!, /public board/);
  items.push({ id: "11", privacy: "PUBLIC", owner: { username: "someone" } },
    { id: "12", privacy: "SECRET", owner: { username: "owner" } },
    { id: "13", privacy: "PUBLIC", name: "Test", owner: { username: "owner" } });
  const boards = await adapter.listEligibleAccounts(cred);
  assert.deepEqual(boards.map(b => b.externalAccountId), ["13"]);
  assert.equal(boards[0].pinterestProfileId, profile.externalAccountId);
  assert.equal((await adapter.getCapabilities(boards[0])).canPublish, true);
});

test("Pinterest sends only same-workspace uploaded images as direct bytes", async (t) => {
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  const read = t.mock.method(require("node:fs/promises"), "readFile", async () => bytes);
  const adapter = new PinterestAdapter();
  const board = { externalAccountId: "1", accountType: "pinterest_board", displayName: "Test", handle: "@test" };
  const post = { workspaceId: "team", accessToken: "test", text: "Test", mediaUrls: ["/uploads/team/image.png"], mediaMimeTypes: ["image/png"] };
  const mock = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.deepEqual(JSON.parse(String(init.body)).media_source, {
      source_type: "image_base64", content_type: "image/png", data: bytes.toString("base64"),
    });
    return Response.json({ id: "123" });
  });
  assert.equal((await adapter.publish(board, post)).status, "PUBLISHED");
  for (const path of ["/uploads/other/image.png", "/uploads/team/../private", "//example.org/image.png", "http://localhost/image.png"]) {
    assert.equal((await adapter.publish(board, { ...post, mediaUrls: [path] })).status, "FAILED");
  }
  assert.equal(read.mock.callCount(), 1);
  assert.equal(mock.mock.callCount(), 1);
});

test("Pinterest routes all API operations to the configured environment", async (t) => {
  const adapter = new PinterestAdapter();
  const sandbox = process.env.PINTEREST_SANDBOX === "true";
  const original = process.env;
  process.env = { ...original, PINTEREST_CLIENT_ID: "test", PINTEREST_CLIENT_SECRET: "secret" };
  t.after(() => { process.env = original; });
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    if (url.endsWith("/oauth/token")) return Response.json({ access_token: "token" });
    if (url.endsWith("/user_account")) return Response.json({ username: "test" });
    if (url.includes("/boards?")) return Response.json({ items: [{ id: "123", owner: { username: "test" }, privacy: "PUBLIC" }] });
    return Response.json({ code: 29, message: "Apps with Trial access may not create Pins in production" }, {status: 403});
  });
  const cred = await adapter.handleOAuthCallback({ code: "code", state: "abc", redirectUri: "https://example.org" });
  await adapter.refreshToken("refresh");
  const [board] = await adapter.listEligibleAccounts(cred);
  assert.equal((await adapter.getCapabilities(board)).isSandbox, sandbox);
  const result = await adapter.publish(board, { text: "", mediaUrls: ["https://example.org/logo.png"], mediaMimeTypes: ["image/png"], accessToken: "token" });
  assert.equal(result.retryable, false);
  assert.match(result.errorMessage!, sandbox ? /code 29/ : /Trial access requires Sandbox/);
  assert.equal(urls.length, 5);
  for (const url of urls) assert.equal(new URL(url).hostname, sandbox ? "api-sandbox.pinterest.com" : "api.pinterest.com");
});
