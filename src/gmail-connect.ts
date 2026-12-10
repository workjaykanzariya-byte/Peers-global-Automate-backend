import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";

const clientId = process.env.GMAIL_CLIENT_ID;
const clientSecret = process.env.GMAIL_CLIENT_SECRET;
if (!clientId || !clientSecret) throw new Error("Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env first.");

const redirectUri = "http://127.0.0.1:53682/oauth2callback";
const state = randomBytes(32).toString("base64url");
const verifier = randomBytes(48).toString("base64url");
const scope = "https://www.googleapis.com/auth/gmail.send";
const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
url.search = new URLSearchParams({
  client_id: clientId, redirect_uri: redirectUri, response_type: "code",
  scope: "openid email " + scope, access_type: "offline", prompt: "consent", state,
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  code_challenge_method: "S256",
}).toString();

let connecting = false;
const server = createServer(async (req, res) => {
  const callback = new URL(req.url || "/", redirectUri);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  if (req.method !== "GET" || callback.pathname !== "/oauth2callback" ||
      callback.searchParams.get("state") !== state || connecting) {
    res.writeHead(400).end("Invalid callback.");
    return;
  }
  connecting = true;
  try {
    const code = callback.searchParams.get("code");
    if (!code) throw new Error("Google authorization was cancelled.");
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier,
        grant_type: "authorization_code", redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const tokens = await response.json();
    if (!response.ok || !tokens.refresh_token || !tokens.access_token || !tokens.scope?.split(" ").includes(scope)) {
      throw new Error("Google did not grant Gmail sending access. Check the OAuth client and consent settings.");
    }
    const profile = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: "Bearer " + tokens.access_token },
      signal: AbortSignal.timeout(15000),
    });
    const user = await profile.json();
    if (!profile.ok || !user.email_verified || !user.email) throw new Error("Could not verify the sender address.");
    const source = readFileSync(".env", "utf8");
    const current = parse(source);
    if (current.GMAIL_CLIENT_ID !== clientId || current.GMAIL_CLIENT_SECRET !== clientSecret) {
      throw new Error("OAuth settings changed. Run the command again.");
    }
    const settings = { GMAIL_USER: user.email, GMAIL_REFRESH_TOKEN: tokens.refresh_token };
    const entries = Object.entries(settings).map(([key, value]) => key + "=" + JSON.stringify(value));
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const lines = source.split(/\r?\n/).filter((line) =>
      !/^\s*(?:export\s+)?(?:GMAIL_USER|GMAIL_REFRESH_TOKEN)\s*=/.test(line)
    );
    const temporary = ".env.gmail-" + randomBytes(12).toString("hex");
    writeFileSync(temporary, [...lines, ...entries, ""].join(newline), { mode: 0o600, flag: "wx" });
    renameSync(temporary, ".env");
    res.end("Gmail connected. Restart the backend, then send an invitation from Settings.");
    console.log("Gmail connected. Restart the backend to load the sender credentials.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not connect Gmail.";
    console.error(message);
    res.writeHead(400).end("Gmail setup failed. Check the backend terminal.");
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
server.listen(53682, "127.0.0.1", () => {
  console.log("Open this link on this computer to authorize the Gmail sender:\n" + url.href);
});
setTimeout(() => server.close(), 600000).unref();
