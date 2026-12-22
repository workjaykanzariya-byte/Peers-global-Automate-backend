import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  AuthorizationUrl,
  CapabilitySet,
  CredentialResult,
  ExternalAccount,
  OAuthCallbackParams,
  OAuthContext,
  PostPayload,
  ProviderOAuthError,
  PublishResult,
  SocialProviderAdapter,
  ValidationResult,
} from "./types";

const YOUTUBE_MAX_DESCRIPTION = 5000;
const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.upload",
];

function youtubeRedirectUri(fallback: string): string {
  return (
    process.env.YOUTUBE_REDIRECT_URI ||
    process.env.GOOGLE_REDIRECT_URI ||
    fallback
  );
}

function classifyGoogleTokenError(
  status: number,
  rawBody: string
): ProviderOAuthError {
  let errorCode = "";
  let errorDescription = "";
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: string;
      error_description?: string;
    };
    errorCode = (parsed.error || "").toLowerCase();
    errorDescription = parsed.error_description || "";
  } catch {
    // Ignore non-JSON body to avoid leaking raw HTML/upstream text.
  }

  if (errorCode === "redirect_uri_mismatch") {
    return new ProviderOAuthError(
      "oauth_redirect_mismatch",
      "Google rejected the OAuth redirect URI (redirect_uri_mismatch)."
    );
  }
  if (
    errorCode === "invalid_client" ||
    errorCode === "unauthorized_client" ||
    errorCode === "deleted_client"
  ) {
    return new ProviderOAuthError(
      "oauth_client_error",
      `Google OAuth client configuration failed (${errorCode}).`
    );
  }
  if (status >= 500) {
    return new ProviderOAuthError(
      "provider_unavailable",
      `Google OAuth service returned ${status}.`
    );
  }
  const safeDetail = errorCode || errorDescription.slice(0, 80) || `HTTP ${status}`;
  return new ProviderOAuthError(
    "oauth_token_error",
    `Google token exchange failed (${safeDetail}).`
  );
}

function classifyYouTubeApiError(
  status: number,
  rawBody: string
): ProviderOAuthError {
  let reason = "";
  let message = "";
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: {
        status?: string;
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
    reason = parsed.error?.errors?.[0]?.reason || parsed.error?.status || "";
    message = parsed.error?.message || "";
  } catch {
    // Ignore non-JSON body to avoid leaking raw HTML/upstream text.
  }

  const normalizedReason = reason.toLowerCase();
  if (
    normalizedReason === "accessnotconfigured" ||
    normalizedReason === "service_disabled" ||
    /youtube data api v3 has not been used|not enabled/i.test(message)
  ) {
    return new ProviderOAuthError(
      "youtube_api_disabled",
      "YouTube Data API v3 is not enabled in the Google Cloud project."
    );
  }
  if (
    normalizedReason === "insufficientpermissions" ||
    normalizedReason === "forbidden" ||
    status === 403
  ) {
    return new ProviderOAuthError(
      "youtube_scope_missing",
      "Google account did not grant required YouTube permissions."
    );
  }
  if (status === 401) {
    return new ProviderOAuthError(
      "oauth_token_error",
      "Google rejected the YouTube access token during channel lookup."
    );
  }
  if (status >= 500) {
    return new ProviderOAuthError(
      "provider_unavailable",
      `YouTube API service returned ${status}.`
    );
  }
  return new ProviderOAuthError(
    "failed",
    `YouTube channel lookup failed (${reason || `HTTP ${status}`}).`
  );
}

function toBase64UrlSha256(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Official Google OAuth 2.0 + YouTube Data API v3 adapter.
 * Requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in server environment.
 */
export class YouTubeAdapter implements SocialProviderAdapter {
  readonly providerKey = "youtube";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: false,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: YOUTUBE_MAX_DESCRIPTION,
      supportedMediaTypes: ["video/mp4"],
      isSandbox: false,
    };
  }

  async beginOAuth(context: OAuthContext): Promise<AuthorizationUrl> {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      throw new ProviderOAuthError(
        "oauth_client_error",
        "GOOGLE_CLIENT_ID is not configured."
      );
    }

    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", youtubeRedirectUri(context.redirectUri));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", YOUTUBE_SCOPES.join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", context.state);

    if (context.codeVerifier) {
      url.searchParams.set(
        "code_challenge",
        toBase64UrlSha256(context.codeVerifier)
      );
      url.searchParams.set("code_challenge_method", "S256");
    }

    return {
      url: url.toString(),
      state: context.state,
      usesPkce: Boolean(context.codeVerifier),
    };
  }

  async handleOAuthCallback(
    params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new ProviderOAuthError(
        "oauth_client_error",
        "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required."
      );
    }

    const body = new URLSearchParams({
      code: params.code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: youtubeRedirectUri(params.redirectUri),
      grant_type: "authorization_code",
    });
    if (params.codeVerifier) {
      body.set("code_verifier", params.codeVerifier);
    }

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw classifyGoogleTokenError(res.status, errText);
    }

    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: data.scope ? data.scope.split(" ") : YOUTUBE_SCOPES,
    };
  }

  async refreshToken(refreshToken: string): Promise<CredentialResult> {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required.");
    }

    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      const reason = data.error_description || data.error || `HTTP ${res.status}`;
      throw new Error(`Google access token refresh failed: ${reason}`);
    }

    return {
      accessToken: data.access_token,
      refreshToken,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: YOUTUBE_SCOPES,
    };
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const res = await fetch(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
      {
        headers: { Authorization: `Bearer ${credential.accessToken}` },
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      throw classifyYouTubeApiError(res.status, errText);
    }

    const data = (await res.json()) as {
      items?: Array<{
        id: string;
        snippet?: {
          title?: string;
          customUrl?: string;
          thumbnails?: { default?: { url?: string } };
        };
      }>;
    };

    return (data.items ?? []).map((ch) => ({
      externalAccountId: ch.id,
      displayName: ch.snippet?.title || `YouTube Channel (${ch.id})`,
      handle: ch.snippet?.customUrl || `@channel_${ch.id.slice(0, 8)}`,
      avatarUrl: ch.snippet?.thumbnails?.default?.url,
      accountType: "youtube_channel",
    }));
  }

  async validatePost(
    _account: ExternalAccount,
    post: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    const postType = post.youtubePostType ?? "video";
    if (!post.text || post.text.trim().length === 0) {
      errors.push(postType === "community" ? "YouTube Community post text cannot be empty." : "YouTube video title/description cannot be empty.");
    }
    if (post.text.length > YOUTUBE_MAX_DESCRIPTION) {
      errors.push(
        `YouTube description exceeds ${YOUTUBE_MAX_DESCRIPTION} characters.`
      );
    }
    if (postType === "video" && !post.mediaMimeTypes.includes("video/mp4")) {
      errors.push("YouTube requires an attached video/mp4 file.");
    }
    return { valid: errors.length === 0, errors };
  }

  async publish(
    account: ExternalAccount,
    post: PostPayload
  ): Promise<PublishResult> {
    const validation = await this.validatePost(account, post);
    if (!validation.valid) {
      return {
        status: "FAILED",
        errorCode: "VALIDATION_ERROR",
        errorMessage: validation.errors.join(" "),
        retryable: false,
      };
    }

    if (!post.accessToken) {
      return {
        status: "FAILED",
        errorCode: "UNAUTHORIZED",
        errorMessage: "Missing YouTube OAuth access token. Reconnect YouTube in Settings.",
        retryable: false,
      };
    }

    if ((post.youtubePostType ?? "video") === "community") {
      const response = await fetch("https://www.googleapis.com/youtube/v3/posts?part=snippet", {
        method: "POST",
        headers: { Authorization: `Bearer ${post.accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ snippet: { text: post.text } }),
      });
      const result = await response.json().catch(() => ({})) as { id?: string; error?: { message?: string; errors?: Array<{ reason?: string }> } };
      if (!response.ok || !result.id) {
        const reason = result.error?.errors?.[0]?.reason?.toLowerCase();
        const pilot = response.status === 403 || response.status === 404 || reason?.includes("accessnotconfigured");
        return { status: pilot ? "NOT_SUPPORTED" : "FAILED", errorCode: pilot ? "NOT_SUPPORTED" : "PROVIDER_ERROR", errorMessage: pilot ? "YouTube Community posts require YouTube Data API Posts pilot access for this Google Cloud project and channel." : `YouTube Community post failed (${response.status}): ${result.error?.message ?? "Provider rejected the request."}`, retryable: response.status >= 500 || response.status === 429 };
      }
      return { status: "PUBLISHED", externalPostId: result.id };
    }

    const videoUrl = (post.mediaUrls ?? []).find((u) => u.startsWith("/uploads/"));
    if (!videoUrl) {
      return {
        status: "NOT_SUPPORTED",
        errorCode: "NOT_SUPPORTED",
        errorMessage: "YouTube upload requires a locally uploaded MP4 file in Content Library.",
        retryable: false,
      };
    }

    const absPath = path.join(process.cwd(), "public", videoUrl.replace(/^\/+/, ""));
    const fileBuffer = await fs.readFile(absPath);
    const title = post.text.split("\n")[0].slice(0, 95) || "Uploaded via Peers Automate";

    const initRes = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${post.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(fileBuffer.byteLength),
          "X-Upload-Content-Type": "video/mp4",
        },
        body: JSON.stringify({
          snippet: { title, description: post.text },
          status: {
            privacyStatus: post.privacyStatus === "public" ? "public" : "private",
          },
        }),
      }
    );

    if (!initRes.ok) {
      const errText = await initRes.text();
      return {
        status: "FAILED",
        errorCode: "PROVIDER_ERROR",
        errorMessage: `YouTube upload init failed (${initRes.status}): ${errText}`,
        retryable: initRes.status >= 500 || initRes.status === 429,
      };
    }

    const uploadLocation = initRes.headers.get("location");
    if (!uploadLocation) {
      return {
        status: "FAILED",
        errorCode: "PROVIDER_ERROR",
        errorMessage: "YouTube did not return a resumable upload URL.",
        retryable: false,
      };
    }

    const putRes = await fetch(uploadLocation, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(fileBuffer.byteLength),
      },
      body: new Uint8Array(fileBuffer),
    });

    if (!putRes.ok) {
      const errText = await putRes.text();
      return {
        status: "FAILED",
        errorCode: "PROVIDER_ERROR",
        errorMessage: `YouTube binary upload failed (${putRes.status}): ${errText}`,
        retryable: putRes.status >= 500,
      };
    }

    const videoJson = (await putRes.json()) as { id?: string };
    return {
      status: "PUBLISHED",
      externalPostId: videoJson.id,
    };
  }
}
