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

export function oauthReturn(platform: string | null, webBase: string, reason?: string, skipped = 0) {
  const app = platform === "android";
  const target = app ? new URL("peersautomate://oauth/callback") : new URL("/settings", webBase);
  if (app) target.searchParams.set("status", reason ? "error" : "connected");
  else if (reason) target.searchParams.set("connection_error", reason);
  else target.searchParams.set("connected", "1");
  if (skipped) target.searchParams.set("skipped", String(skipped));
  const redirect = NextResponse.redirect(target, 303);
  redirect.headers.set("Cache-Control", "no-store");
  redirect.headers.set("Referrer-Policy", "no-referrer");
  return redirect;
}
