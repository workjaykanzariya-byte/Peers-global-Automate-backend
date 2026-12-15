import test from "node:test";
import assert from "node:assert/strict";
import { oauthClient, oauthReturn } from "./oauth-return";

const base = "https://social.peersglobal.com";
const classify = (agent: string, client?: string, query = "") => oauthClient(
  new Request(base + "/api/v1/social-accounts/connect/x" + query, {
    method: "POST", headers: {
      "user-agent": agent, authorization: "Bearer example",
      ...(client ? { "x-peers-client": client } : {}),
    },
  })
);

test("native starts return to the app even when a browser completes OAuth", () => {
  assert.equal(classify("Chrome", "Android"), "android");
  assert.equal(classify("Dart/3.5 (dart:io)"), "android");
  assert.equal(classify("Mozilla/5.0 PeersAutomateApp/1"), "android");
  assert.equal(classify("okhttp", undefined, "?clientPlatform=android"), "android");
  for (const reason of [undefined, "denied", "limit", "failed"]) {
    const result = oauthReturn("android", base, reason);
    assert.equal(result.headers.get("location"), "peersautomate://oauth/callback?status=" + (reason ? "error" : "connected"));
    assert.equal(result.headers.get("cache-control"), "no-store");
  }
});

test("web stays on settings including Android browsers and unknown platforms", () => {
  assert.equal(classify("Mozilla/5.0 (Linux; Android 15) Chrome/125 Mobile"), "web");
  assert.equal(classify("Dart/3", "web"), "web");
  assert.equal(classify("Chrome", "https://other.example"), "web");
  assert.equal(oauthReturn("web", base, undefined, 2).headers.get("location"), base + "/settings?connected=1&skipped=2");
  assert.equal(oauthReturn(null, base, "expired").headers.get("location"), base + "/settings?connection_error=expired");
  assert.equal(
    oauthReturn("web", base, "youtube_api_disabled", 0, "req_0123456789abcdef").headers.get("location"),
    base + "/settings?connection_error=youtube_api_disabled&request_id=req_0123456789abcdef"
  );
  assert.equal(
    oauthReturn("web", base, "untrusted text!", 0, "bad_req").headers.get("location"),
    base + "/settings?connection_error=failed"
  );
});
