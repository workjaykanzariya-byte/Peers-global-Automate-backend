import { NextResponse } from "next/server";

// Classify the initiating request only. The provider callback runs in a browser
// even when the user started the flow inside the native app.
export function oauthClient(request: Request): "android" | "web" {
  const explicit = request.headers.get("x-peers-client") ??
    new URL(request.url).searchParams.get("clientPlatform");
  if (explicit !== null) {
    return /^(android|flutter|mobile)$/i.test(explicit.trim()) ? "android" : "web";
  }
  const agent = request.headers.get("user-agent") ?? "";
  if (/\bPeersAutomateApp\b/i.test(agent)) return "android";
  if (/^Dart\//i.test(agent) && /^Bearer\s+/i.test(request.headers.get("authorization") ?? "")) {
    return "android";
  }
  return "web";
}

const SAFE_REASON_PATTERN = /^[a-z0-9_]{1,64}$/;
const SAFE_REQUEST_ID_PATTERN = /^req_[a-f0-9]{8,32}$/i;
const SAFE_CODE_PATTERN = /^\d{1,10}$/;

export function oauthReturn(
  platform: string | null,
  webBase: string,
  reason?: string,
  skipped = 0,
  requestId?: string,
  errorCode?: string,
  errorSubcode?: string,
  extraParams?: Record<string, string>
) {
  const app = platform === "android";
  const target = app ? new URL("peersautomate://oauth/callback") : new URL("/settings", webBase);
  const safeReason = reason && SAFE_REASON_PATTERN.test(reason) ? reason : reason ? "failed" : undefined;
  const safeRequestId = requestId && SAFE_REQUEST_ID_PATTERN.test(requestId) ? requestId : undefined;
  const safeCode = errorCode && SAFE_CODE_PATTERN.test(errorCode) ? errorCode : undefined;
  const safeSubcode = errorSubcode && SAFE_CODE_PATTERN.test(errorSubcode) ? errorSubcode : undefined;
  if (app) {
    target.searchParams.set("status", safeReason ? "error" : "connected");
    if (safeReason && safeRequestId) {
      target.searchParams.set("connection_error", safeReason);
      target.searchParams.set("request_id", safeRequestId);
      if (safeCode) target.searchParams.set("error_code", safeCode);
      if (safeSubcode) target.searchParams.set("error_subcode", safeSubcode);
    }
  } else if (safeReason) {
    target.searchParams.set("connection_error", safeReason);
    if (safeRequestId) target.searchParams.set("request_id", safeRequestId);
    if (safeCode) target.searchParams.set("error_code", safeCode);
    if (safeSubcode) target.searchParams.set("error_subcode", safeSubcode);
  } else {
    target.searchParams.set("connected", "1");
    if (extraParams) {
      for (const [k, v] of Object.entries(extraParams)) {
        if (SAFE_REASON_PATTERN.test(k) && SAFE_REASON_PATTERN.test(v)) {
          target.searchParams.set(k, v);
        }
      }
    }
  }
  if (skipped) target.searchParams.set("skipped", String(skipped));
  const redirect = NextResponse.redirect(target, 303);
  redirect.headers.set("Cache-Control", "no-store");
  redirect.headers.set("Referrer-Policy", "no-referrer");
  return redirect;
}
