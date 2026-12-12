import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CredentialResult, ExternalAccount, OAuthCallbackParams, OAuthContext, PostPayload, PublishResult, SocialProviderAdapter } from "./types";

export const pinterestSandbox = process.env.PINTEREST_SANDBOX === "true";
const api = pinterestSandbox ? "https://api-sandbox.pinterest.com/v5" : "https://api.pinterest.com/v5";
const scopes = ["boards:read", "boards:write", "pins:read", "pins:write", "user_accounts:read"];
const images = ["image/jpeg", "image/png"];

function pinImageUrl(path?: string, workspaceId?: string) {
  if (!path) return;
  if (path.startsWith("/uploads/")) {
    const match = /^\/uploads\/([\w-]+)\/([\w-][\w.-]*)$/.exec(path);
    return match && match[1] === workspaceId ? path : undefined;
  }
  try {
    const url = new URL(path);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

async function token(fields: Record<string, string>): Promise<CredentialResult> {
  const id = process.env.PINTEREST_CLIENT_ID;
  const secret = process.env.PINTEREST_CLIENT_SECRET;
  if (!id || !secret) throw new Error("Missing Pinterest credentials.");
  const res = await fetch(api + "/oauth/token", {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(id + ":" + secret).toString("base64") },
    body: new URLSearchParams(fields),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error("Pinterest token exchange failed (HTTP " + res.status + ").");
  const data = await res.json();
  if (!data.access_token) throw new Error("Missing Pinterest access token.");
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || fields.refresh_token,
    expiresAt: data.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000) : undefined,
    grantedScopes: data.scope ? data.scope.split(/[,\s]+/) : scopes,
  };
}

async function read(path: string, accessToken: string, accountType?: string) {
  const res = await fetch(api + path, {
    headers: { Authorization: "Bearer " + accessToken },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const code = Number.isInteger(body?.code) ? ", Pinterest code " + body.code : "";
    if (path.startsWith("/boards?") && res.status === 403 && String(body?.code) === "6410") {
      const advice = accountType === "PINNER"
        ? "Pinterest identified a personal account. Switch to your Pinterest business account in this browser and reconnect."
        : accountType === "BUSINESS"
          ? "Pinterest confirmed a business account. Verify this account has access to the developer app. If it does, contact Pinterest support with code 6410."
          : "Check that you authorized the business account associated with the developer app in this browser.";
      throw new Error("Pinterest denied board access (HTTP 403, Pinterest code 6410). " + advice);
    }
    const profile = path === "/user_account";
    const operation = profile ? "profile (/user_account)" : "boards (/boards)";
    const scope = profile ? "user_accounts:read" : "boards:read";
    const hint = res.status === 403
      ? " Check " + scope + " and confirm this Pinterest account has access to the developer app."
      : "";
    throw new Error("Pinterest " + operation + " lookup failed (HTTP " + res.status + code + ")." + hint);
  }
  return res.json();
}

export class PinterestAdapter implements SocialProviderAdapter {
  providerKey = "pinterest";

  async getCapabilities(account: ExternalAccount) {
    const ready = account.accountType === "pinterest_board";
    return {
      canPublish: ready, canSchedule: ready, canInbox: false, canAnalytics: false,
      canListening: false, maxTextLength: 500, supportedMediaTypes: images, isSandbox: pinterestSandbox,
    };
  }

  async beginOAuth(ctx: OAuthContext) {
    const clientId = process.env.PINTEREST_CLIENT_ID;
    if (!clientId) throw new Error("Missing Pinterest client ID.");
    const query = new URLSearchParams({
      client_id: clientId, redirect_uri: ctx.redirectUri, response_type: "code",
      scope: scopes.join(","), state: ctx.state,
    });
    return { url: "https://www.pinterest.com/oauth/?" + query, state: ctx.state, usesPkce: false };
  }

  async handleOAuthCallback(params: OAuthCallbackParams) {
    return token({ grant_type: "authorization_code", code: params.code, redirect_uri: params.redirectUri });
  }

  async refreshToken(refreshToken: string) {
    return token({ grant_type: "refresh_token", refresh_token: refreshToken });
  }

  async listEligibleAccounts(credential: CredentialResult): Promise<ExternalAccount[]> {
    const missing = scopes.filter(scope => !credential.grantedScopes.includes(scope));
    if (missing.length) throw new Error("Reconnect Pinterest and grant missing permissions: " + missing.join(", "));
    const profile = await read("/user_account", credential.accessToken);
    if (!profile.username) throw new Error("Pinterest returned no username.");
    const pinterestProfileId = "profile:" + (profile.id || profile.username.toLowerCase());
    const boards = new Map<string, ExternalAccount>();
    const seen = new Set<string>();
    const query = new URLSearchParams({ page_size: "100", privacy: "PUBLIC" });
    do {
      const page = await read("/boards?" + query, credential.accessToken, profile.account_type);
      if (!Array.isArray(page.items)) throw new Error("Invalid Pinterest board list.");
      for (const board of page.items) {
        if (!board.id || board.privacy !== "PUBLIC" ||
            board.owner?.username?.toLowerCase() !== profile.username.toLowerCase()) continue;
        boards.set(board.id, {
          pinterestProfileId,
          externalAccountId: board.id, displayName: profile.username + " / " + board.name,
          handle: "@" + profile.username, avatarUrl: profile.profile_image, accountType: "pinterest_board",
        });
      }
      if (!page.bookmark) break;
      if (seen.has(page.bookmark)) throw new Error("Pinterest repeated a board page.");
      seen.add(page.bookmark);
      query.set("bookmark", page.bookmark);
    } while (true);
    if (!boards.size) return [{
      externalAccountId: pinterestProfileId,
      displayName: profile.username + " (no public board)",
      handle: "@" + profile.username,
      avatarUrl: profile.profile_image,
      accountType: "pinterest_profile",
    }];
    return [...boards.values()];
  }

  async validatePost(account: ExternalAccount, post: PostPayload) {
    const errors: string[] = [];
    if (account.accountType !== "pinterest_board") {
      errors.push("Create a public board in Pinterest and reconnect before publishing.");
    }
    if (post.text.length > 500) errors.push("Pinterest descriptions must be at most 500 characters.");
    if (post.mediaMimeTypes.length !== 1 || !images.includes(post.mediaMimeTypes[0]) ||
        post.mediaUrls?.length !== 1 || !pinImageUrl(post.mediaUrls[0], post.workspaceId)) {
      errors.push("Pinterest requires one uploaded JPEG or PNG image or a public HTTPS image URL.");
    }
    return { valid: errors.length === 0, errors };
  }

  async publish(account: ExternalAccount, post: PostPayload): Promise<PublishResult> {
    const { errors } = await this.validatePost(account, post);
    if (!post.accessToken) errors.push("Reconnect Pinterest to publish.");
    if (errors.length) return { status: "FAILED", errorMessage: errors.join(" "), retryable: false };
    const url = pinImageUrl(post.mediaUrls![0], post.workspaceId)!;
    let mediaSource;
    if (url.startsWith("/uploads/")) {
      const bytes = await readFile(path.join(process.cwd(), "public", url)).catch(() => null);
      const png = post.mediaMimeTypes[0] === "image/png";
      const signature = png ? "89504e470d0a1a0a" : "ffd8ff";
      if (!bytes || !bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, "hex"))) {
        return { status: "FAILED", errorMessage: "Image missing or invalid. Upload the JPEG or PNG again.", retryable: false };
      }
      mediaSource = { source_type: "image_base64", content_type: post.mediaMimeTypes[0], data: bytes.toString("base64") };
    } else {
      mediaSource = { source_type: "image_url", url };
    }
    try {
      const res = await fetch(api + "/pins", {
        method: "POST",
        headers: { Authorization: "Bearer " + post.accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          board_id: account.externalAccountId, description: post.text,
          media_source: mediaSource,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const code = Number.isInteger(body?.code) ? body.code : undefined;
        let errorMessage = "Pinterest rejected Pin (HTTP " + res.status + (code ? ", code " + code : "") + ").";
        if (res.status === 403 && code === 29 && !pinterestSandbox && /trial access/i.test(body.message)) {
          errorMessage = "Pinterest Trial access requires Sandbox. Enable PINTEREST_SANDBOX=true and reconnect Pinterest.";
        } else if (code === 235) {
          errorMessage = "Pinterest could not read the image (code 235). Try a different JPEG or PNG.";
        } else if (res.status === 401) {
          errorMessage = "Reconnect Pinterest for the current " + (pinterestSandbox ? "Sandbox" : "production") + " environment.";
        }
        return { status: "FAILED", errorMessage, retryable: res.status === 429 };
      }
      const pin = await res.json();
      if (pin.id) return { status: "PUBLISHED", externalPostId: pin.id };
    } catch {
      // Retrying an ambiguous POST can create duplicate Pins.
    }
    return { status: "FAILED", errorMessage: "Check Pinterest before retrying. Pin creation could not be confirmed.", retryable: false };
  }
}
