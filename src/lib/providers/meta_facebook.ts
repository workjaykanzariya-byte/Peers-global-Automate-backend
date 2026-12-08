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

const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
];

function getMetaCredentials() {
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("META_APP_ID and META_APP_SECRET must be configured.");
  }
  return { appId, appSecret };
}

export class MetaFacebookAdapter implements SocialProviderAdapter {
  providerKey = "meta_facebook";
  displayName = "Meta / Facebook Pages";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: true,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: 63206,
      supportedMediaTypes: ["image/jpeg", "image/png", "video/mp4"],
      isSandbox: false,
    };
  }

  async beginOAuth(ctx: OAuthContext): Promise<AuthorizationUrl> {
    const { appId } = getMetaCredentials();
    const redirectUri = process.env.FACEBOOK_REDIRECT_URI || ctx.redirectUri;
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      state: ctx.state,
      response_type: "code",
      scope: FACEBOOK_SCOPES.join(","),
    });
    if (process.env.FACEBOOK_CONFIG_ID) {
      params.set("config_id", process.env.FACEBOOK_CONFIG_ID);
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
    const { appId, appSecret } = getMetaCredentials();
    const redirectUri = process.env.FACEBOOK_REDIRECT_URI || params.redirectUri;

    const tokenUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", appId);
    tokenUrl.searchParams.set("client_secret", appSecret);
    tokenUrl.searchParams.set("redirect_uri", redirectUri);
    tokenUrl.searchParams.set("code", params.code);

    const res = await fetch(tokenUrl.toString());
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: { message?: string };
    };

    if (!res.ok || !data.access_token) {
      throw new Error(
        data.error?.message ?? "Failed to exchange Meta OAuth code."
      );
    }

    const llUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    llUrl.searchParams.set("grant_type", "fb_exchange_token");
    llUrl.searchParams.set("client_id", appId);
    llUrl.searchParams.set("client_secret", appSecret);
    llUrl.searchParams.set("fb_exchange_token", data.access_token);

    const llRes = await fetch(llUrl.toString());
    const llData = (await llRes.json()) as {
      access_token?: string;
      expires_in?: number;
    };

    const finalToken = llData.access_token ?? data.access_token;
    const expiresIn = llData.expires_in ?? data.expires_in;

    return {
      accessToken: finalToken,
      expiresAt: expiresIn
        ? new Date(Date.now() + expiresIn * 1000)
        : undefined,
      grantedScopes: FACEBOOK_SCOPES,
    };
  }

  async refreshToken(refreshToken: string): Promise<CredentialResult> {
    const { appId, appSecret } = getMetaCredentials();
    const url = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    url.searchParams.set("grant_type", "fb_exchange_token");
    url.searchParams.set("client_id", appId);
    url.searchParams.set("client_secret", appSecret);
    url.searchParams.set("fb_exchange_token", refreshToken);

    const res = await fetch(url.toString());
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
      grantedScopes: FACEBOOK_SCOPES,
    };
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const url = new URL(`${META_GRAPH_BASE}/me/accounts`);
    url.searchParams.set("fields", "id,name,picture{url}");
    url.searchParams.set("access_token", credential.accessToken);

    const res = await fetch(url.toString());
    const data = (await res.json()) as {
      data?: Array<{
        id: string;
        name: string;
        picture?: { data?: { url?: string } };
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      throw new Error(
        data.error?.message ?? "Failed to list Facebook Pages."
      );
    }

    return (data.data ?? []).map((page) => ({
      externalAccountId: page.id,
      displayName: page.name,
      handle: page.id,
      avatarUrl: page.picture?.data?.url,
      accountType: "facebook_page",
    }));
  }

  async validatePost(
    _account: ExternalAccount,
    payload: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    if (!payload.text.trim() && (!payload.mediaUrls || payload.mediaUrls.length === 0)) {
      errors.push("Facebook Page posts require text or media.");
    }
    return { valid: errors.length === 0, errors };
  }

  async publish(
    account: ExternalAccount,
    payload: PostPayload,
    _idempotencyKey: string
  ): Promise<PublishResult> {
    const userToken = payload.accessToken;
    if (!userToken) {
      return {
        status: "FAILED",
        errorCode: "MISSING_TOKEN",
        errorMessage: "Missing Facebook access token.",
        retryable: false,
      };
    }

    // Fetch Page-scoped access token
    const pageTokenUrl = new URL(
      `${META_GRAPH_BASE}/${account.externalAccountId}`
    );
    pageTokenUrl.searchParams.set("fields", "access_token");
    pageTokenUrl.searchParams.set("access_token", userToken);

    const ptRes = await fetch(pageTokenUrl.toString());
    const ptData = (await ptRes.json()) as {
      access_token?: string;
      error?: { message?: string };
    };

    if (!ptRes.ok || !ptData.access_token) {
      return {
        status: "FAILED",
        errorCode: "FACEBOOK_PAGE_TOKEN_FAILED",
        errorMessage:
          ptData.error?.message ?? "Failed to obtain Facebook Page token.",
        retryable: false,
      };
    }

    const pageToken = ptData.access_token;
    const mediaUrl = payload.mediaUrls?.[0];
    const isVideo = payload.mediaMimeTypes[0]?.startsWith("video/");

    if (mediaUrl && /^https?:\/\//i.test(mediaUrl)) {
      const endpoint = isVideo ? "videos" : "photos";
      const body = new URLSearchParams({
        access_token: pageToken,
        ...(isVideo ? { file_url: mediaUrl, description: payload.text } : { url: mediaUrl, caption: payload.text }),
      });

      const res = await fetch(
        `${META_GRAPH_BASE}/${account.externalAccountId}/${endpoint}`,
        { method: "POST", body }
      );
      const data = (await res.json()) as { id?: string; error?: { message?: string } };
      if (!res.ok || !data.id) {
        return {
          status: "FAILED",
          errorCode: "FACEBOOK_PUBLISH_FAILED",
          errorMessage: data.error?.message ?? "Facebook media publish failed.",
          retryable: res.status >= 500,
        };
      }
      return { status: "PUBLISHED", externalPostId: data.id };
    }

    const body = new URLSearchParams({
      message: payload.text,
      access_token: pageToken,
    });
    const res = await fetch(
      `${META_GRAPH_BASE}/${account.externalAccountId}/feed`,
      { method: "POST", body }
    );
    const data = (await res.json()) as { id?: string; error?: { message?: string } };
    if (!res.ok || !data.id) {
      return {
        status: "FAILED",
        errorCode: "FACEBOOK_PUBLISH_FAILED",
        errorMessage: data.error?.message ?? "Facebook feed publish failed.",
        retryable: res.status >= 500,
      };
    }
    return { status: "PUBLISHED", externalPostId: data.id };
  }
}
