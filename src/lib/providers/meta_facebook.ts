import { ApiError } from "@/lib/api/response";
import {
  AuthorizationUrl,
  CapabilitySet,
  CredentialResult,
  ExternalAccount,
  MetricPage,
  OAuthCallbackParams,
  OAuthContext,
  PostPayload,
  PublishResult,
  SendResult,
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

async function fetchFacebookOAuth(
  url: URL,
  step: string,
  attempts = 1,
  timeoutMs = 8000
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url.toString(), { signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      if (attempt >= attempts) {
        const cause = error instanceof Error ? error.cause : undefined;
        const code = (cause as { code?: unknown } | undefined)?.code;
        let detail = "";
        if (error instanceof Error && error.name === "TimeoutError") {
          detail = ` (timed out after ${timeoutMs / 1000} seconds)`;
        } else if (typeof code === "string" && /^[A-Z0-9_]+$/.test(code)) {
          detail = ` (${code})`;
        }
        throw new ApiError(
          502,
          "VALIDATION_ERROR",
          `Could not reach Meta while ${step}${detail}. Start a new Facebook connection to retry.`
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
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
    });
    if (process.env.FACEBOOK_CONFIG_ID) {
      params.set("config_id", process.env.FACEBOOK_CONFIG_ID);
      params.set("override_default_response_type", "true");
    } else {
      params.set("scope", FACEBOOK_SCOPES.join(","));
      params.set("auth_type", "rerequest");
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

    const res = await fetchFacebookOAuth(
      tokenUrl,
      "exchanging the authorization code",
      1,
      25000
    );
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: { message?: string };
    };

    if (!res.ok || !data.access_token) {
      console.error("[Facebook OAuth] Token exchange failed:", {
        status: res.status,
        error: data.error?.message ?? "Unknown error",
        redirectUri,
      });
      throw new Error(
        data.error?.message ?? "Failed to exchange Meta OAuth code."
      );
    }

    const llUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    llUrl.searchParams.set("grant_type", "fb_exchange_token");
    llUrl.searchParams.set("client_id", appId);
    llUrl.searchParams.set("client_secret", appSecret);
    llUrl.searchParams.set("fb_exchange_token", data.access_token);

    const llData = await fetchFacebookOAuth(llUrl, "extending the Facebook token")
      .then((response) => response.ok ? response.json() : undefined)
      .catch(() => undefined) as {
      access_token?: string;
      expires_in?: number;
    } | undefined;

    const finalToken = llData?.access_token ?? data.access_token;
    const expiresIn = llData?.access_token ? llData.expires_in : data.expires_in;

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

  async sendReply(
    conversationId: string,
    message: string,
    _idempotencyKey: string,
    accessToken?: string
  ): Promise<SendResult> {
    if (!accessToken) {
      return {
        status: "FAILED",
        errorMessage: "Facebook access token is missing for this account.",
      };
    }

    const url = new URL(`${META_GRAPH_BASE}/${conversationId}/comments`);
    url.searchParams.set("access_token", accessToken);
    const res = await fetch(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    });

    const data = (await res.json()) as {
      id?: string;
      error?: { message?: string };
    };

    if (!res.ok || !data.id) {
      return {
        status: "FAILED",
        errorMessage:
          data.error?.message || "Failed to send Facebook comment reply.",
      };
    }

    return {
      status: "SENT",
      externalMessageId: data.id,
    };
  }

  async fetchMetrics(
    account: ExternalAccount,
    range: { from: string; to: string },
    _cursor?: string,
    accessToken?: string
  ): Promise<MetricPage> {
    if (!accessToken) {
      return { status: "NOT_SUPPORTED", items: [] };
    }

    const url = new URL(
      `${META_GRAPH_BASE}/${account.externalAccountId}/insights`
    );
    url.searchParams.set(
      "metric",
      "page_impressions,page_post_engagements,page_fans"
    );
    url.searchParams.set("period", "day");
    url.searchParams.set("since", range.from);
    url.searchParams.set("until", range.to);
    url.searchParams.set("access_token", accessToken);

    const res = await fetch(url.toString());
    const data = (await res.json()) as {
      data?: Array<{
        name: string;
        period: string;
        values?: Array<{ value: number; end_time: string }>;
      }>;
      error?: { message?: string };
    };

    if (!res.ok || !data.data) {
      throw new Error(
        data.error?.message || "Failed to fetch Facebook Page insights."
      );
    }

    const collectedAt = new Date().toISOString();
    const items = data.data.map((m) => ({
      source: "meta_facebook",
      accountId: account.externalAccountId,
      metric: m.name,
      period: m.period,
      values: m.values ?? [],
      collectedAt,
    }));

    return { status: "OK", items };
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const url = new URL(`${META_GRAPH_BASE}/me/accounts`);
    url.searchParams.set("fields", "id,name,picture{url}");
    url.searchParams.set("access_token", credential.accessToken);

    const accounts: ExternalAccount[] = [];
    const seenCursors = new Set<string>();
    while (true) {
      const res = await fetchFacebookOAuth(url, "listing Facebook Pages", 2);
      const data = (await res.json()) as {
        data?: Array<{
          id: string;
          name: string;
          picture?: { data?: { url?: string } };
        }>;
        paging?: { next?: string; cursors?: { after?: string } };
        error?: { message?: string };
      };

      if (!res.ok || data.error || !Array.isArray(data.data)) {
        throw new Error("Meta could not list Facebook Pages for this connection.");
      }

      accounts.push(
        ...data.data.map((page): ExternalAccount => ({
          externalAccountId: page.id,
          displayName: page.name,
          handle: page.id,
          avatarUrl: page.picture?.data?.url,
          accountType: "facebook_page",
        }))
      );

      if (!data.paging?.next) break;
      const cursor = data.paging.cursors?.after;
      if (!cursor || seenCursors.has(cursor)) {
        throw new Error("Meta returned an invalid Facebook Page pagination cursor.");
      }
      seenCursors.add(cursor);
      url.searchParams.set("after", cursor);
    }

    if (accounts.length > 0) return accounts;

    const permissionsUrl = new URL(`${META_GRAPH_BASE}/me/permissions`);
    const permissions = await fetch(permissionsUrl.toString(), {
      headers: { Authorization: `Bearer ${credential.accessToken}` },
    }).then(async (res) => {
      if (!res.ok) return undefined;
      const body = (await res.json()) as {
        data?: Array<{ permission: string; status: string }>;
      };
      return Array.isArray(body.data) ? body.data : undefined;
    }).catch(() => undefined);

    if (permissions && !permissions.some(
      (entry) => entry.permission === "pages_show_list" && entry.status === "granted"
    )) {
      const remedy = process.env.FACEBOOK_CONFIG_ID
        ? "Enable pages_show_list in the Facebook Login for Business configuration and grant it when reconnecting."
        : "Grant access to your Facebook Pages when reconnecting.";
      throw new ApiError(422, "VALIDATION_ERROR", `Facebook did not grant pages_show_list. ${remedy}`);
    }

    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      "Meta returned no Facebook Pages. Reconnect with a Facebook profile that has access to the Page and select that Page during authorization."
    );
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
