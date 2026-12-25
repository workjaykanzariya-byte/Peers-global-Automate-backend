
import {
  AuthorizationUrl,
  CapabilitySet,
  CredentialResult,
  ExternalAccount,
  OAuthCallbackParams,
  OAuthContext,
  PostPayload,
  PublishResult,
  SocialProviderAdapter,
  ValidationResult,
} from "./types";

const META_GRAPH_BASE = "https://graph.facebook.com/v21.0";
const META_OAUTH_BASE = "https://www.facebook.com/v21.0/dialog/oauth";

const INSTAGRAM_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
];

function getMetaCredentials() {
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("META_APP_ID and META_APP_SECRET must be configured.");
  }
  return { appId, appSecret };
}

async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  attempts = 3,
  timeoutMs = 15_000
): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, {
        ...init,
        signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
      }
    }
  }
  const parsedUrl = new URL(url);
  const endpoint = `${parsedUrl.origin}${parsedUrl.pathname}`;
  const cause =
    lastErr instanceof Error && "cause" in lastErr
      ? (lastErr as Error & { cause?: { code?: string; message?: string } }).cause
      : undefined;
  const detail = cause?.code
    ? `${cause.code}${cause.message ? ` (${cause.message})` : ""}`
    : lastErr instanceof Error
      ? lastErr.message
      : "Unknown network error";
  throw new Error(`Meta Graph API network error at ${endpoint}: ${detail}`);
}

export class InstagramAdapter implements SocialProviderAdapter {
  providerKey = "instagram";
  displayName = "Instagram Professional";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: true,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: 2200,
      supportedMediaTypes: ["image/jpeg", "image/png", "video/mp4"],
      isSandbox: false,
    };
  }

  async beginOAuth(ctx: OAuthContext): Promise<AuthorizationUrl> {
    const redirectUri = process.env.INSTAGRAM_REDIRECT_URI || ctx.redirectUri;
    if (ctx.authMethod === "instagram_login") {
      const instagramId = process.env.INSTAGRAM_CLIENT_ID;
      if (!instagramId || !process.env.INSTAGRAM_CLIENT_SECRET) throw new Error("INSTAGRAM_CLIENT_ID and INSTAGRAM_CLIENT_SECRET are required for Instagram Login.");
      const params = new URLSearchParams({ client_id: instagramId, redirect_uri: redirectUri, response_type: "code", scope: "instagram_business_basic,instagram_business_content_publishing", state: ctx.state, enable_fb_login: "0" });
      return { url: `https://www.instagram.com/oauth/authorize?${params}`, state: ctx.state, usesPkce: false };
    }
    const { appId } = getMetaCredentials();
    const configId = ctx.authMethod === "instagram_unified"
      ? process.env.INSTAGRAM_CONFIG_ID
      : process.env.META_CONFIG_ID;
    if (ctx.authMethod === "instagram_unified" && !configId) {
      throw new Error("INSTAGRAM_CONFIG_ID is required for Instagram Unified Login.");
    }
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      state: ctx.state,
      response_type: "code",
    });
    if (configId) {
      params.set("config_id", configId);
      params.set("override_default_response_type", "true");
    } else {
      params.set("scope", INSTAGRAM_SCOPES.join(","));
    }

    return {
      url: `${META_OAUTH_BASE}?${params.toString()}`,
      state: ctx.state,
      usesPkce: false,
    };
  }

  async handleOAuthCallback(
    params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    const redirectUri =
      process.env.INSTAGRAM_REDIRECT_URI || params.redirectUri;

    if (params.authMethod === "instagram_login") {
      const clientId = process.env.INSTAGRAM_CLIENT_ID;
      const clientSecret = process.env.INSTAGRAM_CLIENT_SECRET;
      if (!clientId || !clientSecret) throw new Error("Instagram Login credentials are not configured.");
      const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code: params.code });
      const shortResponse = await fetchWithRetry("https://api.instagram.com/oauth/access_token", { method: "POST", body });
      const short = await shortResponse.json() as { access_token?: string; expires_in?: number; error_message?: string };
      if (!shortResponse.ok || !short.access_token) throw new Error(short.error_message || "Instagram code exchange failed.");
      const longUrl = new URL("https://graph.instagram.com/v23.0/access_token");
      longUrl.search = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: clientSecret, access_token: short.access_token }).toString();
      const longResponse = await fetchWithRetry(longUrl.toString());
      const long = await longResponse.json() as { access_token?: string; expires_in?: number; error?: { message?: string } };
      if (!longResponse.ok || !long.access_token) throw new Error(long.error?.message || "Instagram long-lived token exchange failed.");
      return { accessToken: long.access_token, expiresAt: long.expires_in ? new Date(Date.now() + long.expires_in * 1000) : undefined, grantedScopes: ["instagram_business_basic", "instagram_business_content_publishing"] };
    }

    const { appId, appSecret } = getMetaCredentials();

    const tokenUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", appId);
    tokenUrl.searchParams.set("client_secret", appSecret);
    tokenUrl.searchParams.set("redirect_uri", redirectUri);
    tokenUrl.searchParams.set("code", params.code);

    const res = await fetchWithRetry(tokenUrl.toString());
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: { message?: string };
    };

    if (!res.ok || !data.access_token) {
      console.error("[Instagram OAuth] Token exchange failed:", {
        status: res.status,
        error: data.error?.message ?? "Unknown error",
        redirectUri,
      });
      throw new Error(
        data.error?.message ?? "Failed to exchange Meta OAuth code."
      );
    }

    if (params.authMethod === "instagram_unified") {
      return {
        accessToken: data.access_token,
        expiresAt: data.expires_in
          ? new Date(Date.now() + data.expires_in * 1000)
          : undefined,
        grantedScopes: ["instagram_basic", "instagram_content_publish"],
        authMethod: "instagram_unified",
      };
    }

    // Exchange for a long-lived user token (60 days)
    const longLivedUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    longLivedUrl.searchParams.set("grant_type", "fb_exchange_token");
    longLivedUrl.searchParams.set("client_id", appId);
    longLivedUrl.searchParams.set("client_secret", appSecret);
    longLivedUrl.searchParams.set("fb_exchange_token", data.access_token);

    const llRes = await fetchWithRetry(longLivedUrl.toString());
    const llData = (await llRes.json()) as {
      access_token?: string;
      expires_in?: number;
    };

    const finalToken = llData.access_token ?? data.access_token;
    const expiresIn = llData.expires_in ?? data.expires_in;
    const expiresAt = expiresIn
      ? new Date(Date.now() + expiresIn * 1000)
      : undefined;

    return {
      accessToken: finalToken,
      expiresAt,
      grantedScopes: INSTAGRAM_SCOPES,
      authMethod: "facebook_login",
    };
  }

  async refreshToken(refreshToken: string, authMethod?: string): Promise<CredentialResult> {
    if (authMethod === "instagram_login") {
      const url = new URL("https://graph.instagram.com/v23.0/refresh_access_token");
      url.search = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: refreshToken }).toString();
      const response = await fetchWithRetry(url.toString());
      const data = await response.json() as { access_token?: string; expires_in?: number; error?: { message?: string } };
      if (!response.ok || !data.access_token) throw new Error(data.error?.message || "Instagram token refresh failed.");
      return { accessToken: data.access_token, expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : undefined, grantedScopes: ["instagram_business_basic", "instagram_business_content_publishing"] };
    }
    const { appId, appSecret } = getMetaCredentials();
    const url = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    url.searchParams.set("grant_type", "fb_exchange_token");
    url.searchParams.set("client_id", appId);
    url.searchParams.set("client_secret", appSecret);
    url.searchParams.set("fb_exchange_token", refreshToken);

    const res = await fetchWithRetry(url.toString());
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: { message?: string };
    };

    if (!res.ok || !data.access_token) {
      throw new Error(
        data.error?.message ?? "Failed to refresh Meta access token."
      );
    }

    return {
      accessToken: data.access_token,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: INSTAGRAM_SCOPES,
    };
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    if (credential.authMethod === "instagram_unified") {
      const accountsUrl = new URL(`${META_GRAPH_BASE}/me/assigned_instagram_accounts`);
      accountsUrl.search = new URLSearchParams({
        fields: "id,username",
        access_token: credential.accessToken,
      }).toString();
      const response = await fetchWithRetry(accountsUrl.toString());
      const data = await response.json() as {
        data?: Array<{ id: string; username?: string }>;
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(data.error?.message || "Could not list Instagram accounts shared through Unified Login.");
      }
      return (data.data ?? []).map((account) => ({
        externalAccountId: account.id,
        displayName: account.username || account.id,
        handle: account.username ? `@${account.username}` : account.id,
        accountType: "instagram_business",
        authMethod: "instagram_unified",
      }));
    }
    if (credential.grantedScopes.includes("instagram_business_basic")) {
      const profileUrl = new URL("https://graph.instagram.com/v23.0/me");
      profileUrl.search = new URLSearchParams({ fields: "user_id,username,account_type,profile_picture_url", access_token: credential.accessToken }).toString();
      const profileResponse = await fetchWithRetry(profileUrl.toString());
      const profile = await profileResponse.json() as { user_id?: string; username?: string; account_type?: string; profile_picture_url?: string; error?: { message?: string } };
      if (!profileResponse.ok || !profile.user_id) throw new Error(profile.error?.message || "Could not retrieve Instagram profile.");
      const type = (profile.account_type || "").toUpperCase();
      if (type && type !== "BUSINESS" && type !== "CREATOR") throw new Error("Only Instagram Business and Creator accounts are supported.");
      return [{ externalAccountId: profile.user_id, displayName: profile.username || profile.user_id, handle: profile.username ? `@${profile.username}` : profile.user_id, avatarUrl: profile.profile_picture_url, accountType: type === "CREATOR" ? "instagram_creator" : "instagram_business", authMethod: "instagram_login" }];
    }
    const url = new URL(`${META_GRAPH_BASE}/me/accounts`);
    url.searchParams.set(
      "fields",
      "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url,account_type}"
    );
    url.searchParams.set("access_token", credential.accessToken);

    const res = await fetchWithRetry(url.toString());
    const data = (await res.json()) as {
      data?: Array<{
        id: string;
        name: string;
        access_token?: string;
        instagram_business_account?: {
          id: string;
          username?: string;
          name?: string;
          profile_picture_url?: string;
          account_type?: string;
        };
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      throw new Error(
        data.error?.message ?? "Failed to list Instagram Business accounts."
      );
    }

    const accounts: ExternalAccount[] = [];
    for (const page of data.data ?? []) {
      const ig = page.instagram_business_account;
      if (!ig) continue;
      accounts.push({
        externalAccountId: ig.id,
        displayName: ig.name || ig.username || page.name,
        handle: ig.username ? `@${ig.username}` : ig.id,
        avatarUrl: ig.profile_picture_url,
        providerAccessToken: page.access_token,
        accountType: (ig.account_type || "").toUpperCase() === "CREATOR" ? "instagram_creator" : "instagram_business",
        authMethod: "facebook_login",
        linkedPageId: page.id,
      });
    }
    if (accounts.length === 0) {
      throw new Error(
        `No Instagram Business/Creator account linked to a Facebook Page was returned. Meta /me/accounts response: ${JSON.stringify(data)}`
      );
    }
    return accounts;
  }

  async validatePost(
    _account: ExternalAccount,
    payload: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    if (payload.text.length > 2200) {
      errors.push("Instagram captions cannot exceed 2200 characters.");
    }
    if (!payload.mediaUrls || payload.mediaUrls.length === 0) {
      errors.push("Instagram posts require at least one image or video.");
    }
    if (payload.mediaUrls && payload.mediaUrls.length > 1) {
      errors.push("This Instagram publisher supports one image or video per post.");
    }
    const isVideo = payload.mediaMimeTypes[0]?.startsWith("video/");
    if (payload.instagramFormat === "reel" && !isVideo) {
      errors.push("Instagram Reels require a video.");
    }
    if (payload.instagramFormat === "story" && !isVideo) {
      errors.push("Instagram Stories require a video.");
    }
    if (payload.instagramFormat === "post" && isVideo) {
      errors.push("Select Reel for an Instagram video.");
    }
    return { valid: errors.length === 0, errors };
  }

  async publish(
    account: ExternalAccount,
    payload: PostPayload,
    _idempotencyKey: string
  ): Promise<PublishResult> {
    const token = payload.accessToken;
    if (!token) {
      return {
        status: "FAILED",
        errorCode: "MISSING_TOKEN",
        errorMessage: "Missing Instagram access token.",
        retryable: false,
      };
    }

    const mediaPath = payload.mediaUrls?.[0];
    const publicAppUrl = process.env.NEXT_PUBLIC_APP_URL;
    const mediaUrl =
      mediaPath?.startsWith("/uploads/") && publicAppUrl
        ? new URL(mediaPath, publicAppUrl).href
        : mediaPath;
    if (!mediaUrl || !/^https?:\/\//i.test(mediaUrl)) {
      return {
        status: "FAILED",
        errorCode: "PUBLIC_MEDIA_URL_REQUIRED",
        errorMessage:
          "Instagram Graph API requires a publicly accessible http(s) media URL.",
        retryable: false,
      };
    }

    const isVideo = payload.mediaMimeTypes[0]?.startsWith("video/");
    const format = payload.instagramFormat ?? (isVideo ? "reel" : "post");
    const validation = await this.validatePost(account, { ...payload, instagramFormat: format });
    if (!validation.valid) {
      return { status: "FAILED", errorCode: "INVALID_INSTAGRAM_FORMAT", errorMessage: validation.errors.join(" "), retryable: false };
    }
    const containerParams = new URLSearchParams({
      access_token: token,
    });
    if (format !== "story") containerParams.set("caption", payload.text);
    if (format === "story") containerParams.set("media_type", "STORIES");
    if (isVideo) {
      if (format === "reel") containerParams.set("media_type", "REELS");
      containerParams.set("video_url", mediaUrl);
    } else {
      containerParams.set("image_url", mediaUrl);
    }

    const graphBase = account.authMethod === "instagram_login" ? "https://graph.instagram.com/v23.0" : META_GRAPH_BASE;
    const containerRes = await fetchWithRetry(
      `${graphBase}/${account.externalAccountId}/media`,
      {
        method: "POST",
        body: containerParams,
      }
    );
    const containerData = (await containerRes.json()) as {
      id?: string;
      error?: { message?: string };
    };

    if (!containerRes.ok || !containerData.id) {
      return {
        status: "FAILED",
        errorCode: "INSTAGRAM_CONTAINER_FAILED",
        errorMessage:
          containerData.error?.message ??
          "Failed to create Instagram media container.",
        retryable: true,
      };
    }

    if (isVideo) {
      let ready = false;
      for (let attempt = 0; attempt < 12; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 5000));
        const statusUrl = new URL(`${graphBase}/${containerData.id}`);
        statusUrl.search = new URLSearchParams({
          fields: "status_code,status",
          access_token: token,
        }).toString();
        const statusRes = await fetchWithRetry(statusUrl.toString());
        const statusData = (await statusRes.json()) as {
          status_code?: string;
          status?: string;
          error?: { message?: string };
        };
        if (!statusRes.ok) {
          return {
            status: "FAILED",
            errorCode: "INSTAGRAM_CONTAINER_STATUS_FAILED",
            errorMessage: statusData.error?.message ?? "Could not check Instagram video processing.",
            retryable: true,
          };
        }
        if (statusData.status_code === "FINISHED") {
          ready = true;
          break;
        }
        if (statusData.status_code === "ERROR" || statusData.status_code === "EXPIRED") {
          return {
            status: "FAILED",
            errorCode: "INSTAGRAM_VIDEO_PROCESSING_FAILED",
            errorMessage: statusData.status ?? "Instagram could not process the video. Check its format and public URL.",
            retryable: false,
          };
        }
      }
      if (!ready) {
        return {
          status: "FAILED",
          errorCode: "INSTAGRAM_VIDEO_PROCESSING_PENDING",
          errorMessage: "Instagram is still processing the video. Wait a minute, then try posting again.",
          retryable: true,
        };
      }
    }

    const publishParams = new URLSearchParams({
      creation_id: containerData.id,
      access_token: token,
    });

    const publishRes = await fetchWithRetry(
      `${graphBase}/${account.externalAccountId}/media_publish`,
      {
        method: "POST",
        body: publishParams,
      }
    );
    const publishData = (await publishRes.json()) as {
      id?: string;
      error?: { message?: string };
    };

    if (!publishRes.ok || !publishData.id) {
      return {
        status: "FAILED",
        errorCode: "INSTAGRAM_PUBLISH_FAILED",
        errorMessage:
          publishData.error?.message ?? "Failed to publish Instagram media.",
        retryable: true,
      };
    }

    return {
      status: "PUBLISHED",
      externalPostId: publishData.id,
    };
  }
}
