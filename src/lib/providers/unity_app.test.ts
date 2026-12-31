import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { UnityAppAdapter } from "./unity_app";

test("UnityAppAdapter publish uploads media, attaches media ID, and logs safe diagnostics", async (t) => {
  const prevEnv = process.env;
  process.env = {
    ...prevEnv,
    UNITY_APP_URL: "https://dev.peersunity.com",
    UNITY_APP_TOKEN: "secret-unity-token",
  };
  t.after(() => {
    process.env = prevEnv;
  });

  const tmpRel = path.join("uploads", "test-unity-check.png");
  const tmpAbs = path.join(process.cwd(), "public", tmpRel);
  await fs.mkdir(path.dirname(tmpAbs), { recursive: true });
  await fs.writeFile(
    tmpAbs,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    )
  );
  t.after(async () => {
    await fs.rm(tmpAbs, { force: true });
  });

  const infoLogs: unknown[][] = [];
  t.mock.method(console, "info", (...args: unknown[]) => {
    infoLogs.push(args);
  });

  let calls = 0;
  let postedPayload: Record<string, unknown> | undefined;
  t.mock.method(globalThis, "fetch", async (url: string | URL, init?: RequestInit) => {
    calls += 1;
    const href = String(url);
    if (href.endsWith("/api/v1/files/upload")) {
      return Response.json(
        {
          success: true,
          data: {
            asset: {
              id: "file-uuid-123",
              url: "/uploads/workspace-1/test-image.png",
            },
          },
        },
        { status: 201 }
      );
    }
    if (href.endsWith("/api/v1/posts")) {
      postedPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json(
        {
          success: true,
          data: {
            id: "post-uuid-456",
            media: [
              {
                id: "file-uuid-123",
                type: "image",
                url: "https://dev.peersunity.com/api/v1/files/file-uuid-123",
              },
            ],
          },
        },
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  const adapter = new UnityAppAdapter();
  const result = await adapter.publish(
    {
      externalAccountId: "acct-1",
      displayName: "Peers Global Unity",
      handle: "unity@example.com",
      accountType: "unity_app_user",
    },
    {
      text: "Hello Unity",
      mediaMimeTypes: ["image/png"],
      mediaUrls: [`/${tmpRel.replace(/\\/g, "/")}`],
      accessToken: "secret-unity-token",
    },
    "idem-1"
  );

  assert.equal(calls, 2);
  assert.equal(result.status, "PUBLISHED");
  assert.equal(result.externalPostId, "post-uuid-456");
  assert.deepEqual(postedPayload?.media, [
    { id: "file-uuid-123", type: "image" },
  ]);

  const logText = JSON.stringify(infoLogs);
  assert.match(logText, /"uploadStatus":201/);
  assert.match(logText, /"fileId":"file-uuid-123"/);
  assert.match(logText, /"attachedMediaIds":\["file-uuid-123"\]/);
  assert.match(
    logText,
    /"finalImageUrl":"https:\/\/dev\.peersunity\.com\/api\/v1\/files\/file-uuid-123"/
  );
  assert.doesNotMatch(logText, /secret-unity-token/);
});


test("UnityAppAdapter supports both live (unity_app) and dev (unity_app_dev) flows", async (t) => {
  const prevEnv = process.env;
  t.after(() => {
    process.env = prevEnv;
  });

  process.env = {
    ...prevEnv,
    UNITY_APP_URL: "https://peersunity.com",
    UNITY_APP_TOKEN: "prod-token-123",
    UNITY_APP_DEV_URL: "https://dev.peersunity.com",
    UNITY_APP_DEV_TOKEN: "dev-token-456",
  };

  const { getProviderCatalogEntry } = await import("./registry");
  const prodCatalog = getProviderCatalogEntry("unity_app");
  const devCatalog = getProviderCatalogEntry("unity_app_dev");
  assert.ok(prodCatalog?.adapterAvailable);
  assert.ok(devCatalog?.adapterAvailable);
  assert.equal(prodCatalog?.supportedActions?.publish, true);
  assert.equal(devCatalog?.supportedActions?.publish, true);

  const prodAdapter = new UnityAppAdapter("prod");
  const devAdapter = new UnityAppAdapter("dev");

  const prodCreds = await prodAdapter.handleOAuthCallback({
    code: "unity_app_env",
    state: "s1",
    redirectUri: "https://social.peersglobal.com/api/v1/oauth/unity_app/callback",
  });
  const devCreds = await devAdapter.handleOAuthCallback({
    code: "unity_app_env",
    state: "s2",
    redirectUri: "https://social.peersglobal.com/api/v1/oauth/unity_app_dev/callback",
  });

  assert.equal(prodCreds.accessToken, "prod-token-123");
  assert.equal(devCreds.accessToken, "dev-token-456");
});
