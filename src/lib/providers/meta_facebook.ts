import {
  AuthorizationUrl,
  CapabilitySet,
  CredentialResult,
  ExternalAccount,
  MetricPage,
  OAuthCallbackParams,
  OAuthContext,
  PostPayload,
  ProviderOAuthError,
  PublishResult,
  SendResult,
  SocialProviderAdapter,
  ValidationResult,
} from "./types";

const META_GRAPH_BASE = "https://graph.facebook.com/v27.0";
const META_OAUTH_BASE = "https://www.facebook.com/v27.0/dialog/oauth";

const FACEBOOK_SCOPES = [
  "public_profile",
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
];

const REQUIRED_PAGE_PUBLISH_TASKS = ["CREATE_CONTENT", "MANAGE"];

interface MetaGraphErrorInfo {
  status: number;
  message: string;
  type?: string;
  code?: number;
  errorSubcode?: number;
  fbtraceId?: string;
}

function parseMetaGraphError(status: number, body: unknown): MetaGraphErrorInfo {
  const err = (body as {
    error?: {
      message?: string;
      type?: string;
      code?: number;
      error_subcode?: number;
      fbtrace_id?: string;
    };
  } | null)?.error;
  return {
    status,
    message: err?.message ?? `Meta Graph API returned HTTP ${status}.`,
    type: err?.type,
    code: err?.code,
    errorSubcode: err?.error_subcode,
    fbtraceId: err?.fbtrace_id,
  };
}

function classifyMetaOAuthError(
  step: string,
  info: MetaGraphErrorInfo,
  defaultReason: string
): ProviderOAuthError {
  const msg = info.message;
  let reason = defaultReason;
  if (info.code === 100 && /redirect_uri|redirect uri/i.test(msg)) {
    reason = "oauth_redirect_mismatch";
  } else if (
    info.code === 101 ||
    info.code === 102 ||
    /client secret|app secret|validating application|invalid client/i.test(msg)
  ) {
    reason = "oauth_client_error";
  } else if (
    info.code === 190 ||
    (info.code === 100 && /verification code|authorization code/i.test(msg))
  ) {
    reason = "oauth_token_error";
  } else if (info.code === 10 || info.code === 200 || info.code === 283) {
    reason = "meta_pages_permission_missing";
  } else if (info.status >= 500) {
    reason = "provider_unavailable";
  }

  console.error(`[Facebook OAuth] ${step} failed:`, {
    httpStatus: info.status,
    errorCode: info.code ?? null,
    errorSubcode: info.errorSubcode ?? null,
    errorType: info.type ?? null,
    fbtraceId: info.fbtraceId ?? null,
    message: msg,
    classifiedReason: reason,
  });

  const traceSuffix = info.fbtraceId ? ` [fbtrace_id=${info.fbtraceId}]` : "";
  const codeSuffix = info.code !== undefined ? ` (code ${info.code}${info.errorSubcode !== undefined ? `/${info.errorSubcode}` : ""})` : "";
  return new ProviderOAuthError(
    reason,
    `${step} failed${codeSuffix}: ${msg}${traceSuffix}`,
    info.code !== undefined ? String(info.code) : undefined,
    info.errorSubcode !== undefined ? String(info.errorSubcode) : undefined
  );
}

function hasPagePublishTask(tasks?: string[]): boolean {
  if (!Array.isArray(tasks) || tasks.length === 0) return true;
  return tasks.some((task) => REQUIRED_PAGE_PUBLISH_TASKS.includes(task));
}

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
        throw new ProviderOAuthError(
          "provider_unavailable",
          `Could not reach Meta while ${step}${detail}. Start a new Facebook connection to retry.`
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
}

// Some business logins grant individual Pages but return an empty /me/accounts.
async function selectedFacebookPages(token: string, userId: string): Promise<ExternalAccount[]> {
  const { appId, appSecret } = getMetaCredentials();
  const debug = new URL(META_GRAPH_BASE + "/debug_token");
  debug.searchParams.set("input_token", token);
  const response = await fetch(debug.toString(), {
    headers: { Authorization: "Bearer " + appId + "|" + appSecret },
    signal: AbortSignal.timeout(5000),
  });
  const debugBody = await response.json().catch(() => ({}));
  const debugInfo = parseMetaGraphError(response.status, debugBody);
  if (!response.ok || (debugBody as { error?: unknown }).error) {
    throw classifyMetaOAuthError(
      "Meta selected Page permission lookup",
      debugInfo,
      "meta_pages_failed"
    );
  }
  const { data } = debugBody as { data?: {
    is_valid: boolean;
    app_id: string;
    user_id: string;
    granular_scopes?: Array<{ scope: string; target_ids?: string[] }>;
  } };
  if (!data?.is_valid || data.app_id !== appId || data.user_id !== userId) {
    throw new ProviderOAuthError(
      "meta_pages_failed",
      "Meta could not validate the Facebook login token while resolving selected Pages. Reconnect and grant access to your Pages."
    );
  }
  const grants = data.granular_scopes ?? [];
  const ids = [...new Set(grants.flatMap(grant =>
    grant.scope === "pages_manage_posts" ? grant.target_ids ?? [] : []
  ))].filter(id => /^\d+$/.test(id) && id !== userId && grants.every(grant =>
    !["pages_show_list", "pages_read_engagement"].includes(grant.scope) ||
    !grant.target_ids?.length || grant.target_ids.includes(id)
  ));
  const pages: ExternalAccount[] = [];
  for (const id of ids) {
    const url = new URL(`${META_GRAPH_BASE}/${id}`);
    url.searchParams.set("fields", "id,name,access_token");
    const result = await fetch(url.toString(), {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(5000),
    });
    const page = await result.json().catch(() => ({}));
    if (!result.ok || page?.error) {
      throw classifyMetaOAuthError(
        "Meta selected Page details lookup",
        parseMetaGraphError(result.status, page),
        "meta_pages_failed"
      );
    }
    if (page?.id !== id || !page.name || !page.access_token) continue;
    pages.push({
      accountType: "facebook_page", externalAccountId: id, handle: id,
      displayName: page.name, providerAccessToken: page.access_token,
    });
  }
  return pages;
}

export class MetaFacebookAdapter implements SocialProviderAdapter {
  providerKey = "meta_facebook";
  displayName = "Meta / Facebook Pages";

  async getCapabilities(account: ExternalAccount): Promise<CapabilitySet> {
    const canPublish =
      account.accountType === "facebook_page" && hasPagePublishTask(account.tasks);
    return {
      canPublish,
      canSchedule: canPublish,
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
      auth_type: "rerequest",
      display: "page",
    });
    if (process.env.FACEBOOK_CONFIG_ID) {
      params.set("config_id", process.env.FACEBOOK_CONFIG_ID);
      params.set("override_default_response_type", "true");
    } else {
      params.set("scope", FACEBOOK_SCOPES.join(","));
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
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: {
        message?: string;
        type?: string;
        code?: number;
        error_subcode?: number;
        fbtrace_id?: string;
      };
    };

    if (!res.ok || !data.access_token) {
      const info = parseMetaGraphError(res.status, data);
      console.error("[Facebook OAuth] Token exchange context:", {
        redirectUri,
        hasConfigId: Boolean(process.env.FACEBOOK_CONFIG_ID),
      });
      throw classifyMetaOAuthError("Meta OAuth token exchange", info, "oauth_token_error");
    }

    const llUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
    llUrl.searchParams.set("grant_type", "fb_exchange_token");
    llUrl.searchParams.set("client_id", appId);
    llUrl.searchParams.set("client_secret", appSecret);
    llUrl.searchParams.set("fb_exchange_token", data.access_token);

    const llRes = await fetchFacebookOAuth(llUrl, "extending the Facebook token").catch(() => undefined);
    const llData = llRes
      ? ((await llRes.json().catch(() => undefined)) as {
          access_token?: string;
          expires_in?: number;
          error?: {
            message?: string;
            type?: string;
            code?: number;
            error_subcode?: number;
            fbtrace_id?: string;
          };
        } | undefined)
      : undefined;

    if (llRes && (!llRes.ok || llData?.error)) {
      const llInfo = parseMetaGraphError(llRes.status, llData);
      console.warn("[Facebook OAuth] Long-lived token exchange fell back to short-lived token:", {
        httpStatus: llInfo.status,
        errorCode: llInfo.code ?? null,
        errorSubcode: llInfo.errorSubcode ?? null,
        fbtraceId: llInfo.fbtraceId ?? null,
        message: llInfo.message,
      });
    }

    const finalToken = llData?.access_token ?? data.access_token;
    const expiresIn = llData?.access_token ? llData.expires_in : data.expires_in;

    const grantedPermissions = await this.fetchGrantedPermissions(finalToken);
    const grantedScopes =
      grantedPermissions
        ?.filter((entry) => entry.status === "granted")
        .map((entry) => entry.permission) ?? FACEBOOK_SCOPES;

    console.info("[Facebook OAuth] Token exchange succeeded:", {
      extendedToLongLived: Boolean(llData?.access_token),
      expiresIn: expiresIn ?? null,
      grantedScopes,
    });

    return {
      accessToken: finalToken,
      expiresAt: expiresIn
        ? new Date(Date.now() + expiresIn * 1000)
        : undefined,
      grantedScopes,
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

  private async fetchGrantedPermissions(
    accessToken: string
  ): Promise<Array<{ permission: string; status: string }> | undefined> {
    try {
      const permissionsUrl = new URL(`${META_GRAPH_BASE}/me/permissions`);
      const res = await fetch(permissionsUrl.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: Array<{ permission: string; status: string }>;
        error?: {
          message?: string;
          type?: string;
          code?: number;
          error_subcode?: number;
          fbtrace_id?: string;
        };
      };
      if (!res.ok || body.error || !Array.isArray(body.data)) {
        if (res.status !== 404 || body.error) {
          const info = parseMetaGraphError(res.status, body);
          console.warn("[Facebook OAuth] Permissions lookup failed:", {
            httpStatus: info.status,
            errorCode: info.code ?? null,
            errorSubcode: info.errorSubcode ?? null,
            fbtraceId: info.fbtraceId ?? null,
            message: info.message,
          });
        }
        return undefined;
      }
      return body.data;
    } catch (err) {
      console.warn("[Facebook OAuth] Permissions lookup error:", {
        message: err instanceof Error ? err.message : "Unknown error",
      });
      return undefined;
    }
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const profileUrl = new URL(`${META_GRAPH_BASE}/me`);
    profileUrl.searchParams.set("fields", "id,name,picture{url}");
    profileUrl.searchParams.set("access_token", credential.accessToken);
    const profileResponse = await fetchFacebookOAuth(
      profileUrl,
      "loading the Facebook profile"
    );
    const profileData = (await profileResponse.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      picture?: { data?: { url?: string } };
      error?: {
        message?: string;
        type?: string;
        code?: number;
        error_subcode?: number;
        fbtrace_id?: string;
      };
    };
    if (!profileResponse.ok || profileData.error || !profileData.id || !profileData.name) {
      const info = parseMetaGraphError(profileResponse.status, profileData);
      throw classifyMetaOAuthError("Meta profile lookup", info, "meta_profile_failed");
    }

    const url = new URL(`${META_GRAPH_BASE}/me/accounts`);
    url.searchParams.set("fields", "id,name,picture{url},access_token,tasks");
    url.searchParams.set("access_token", credential.accessToken);

    const accounts: ExternalAccount[] = [];
    const seenCursors = new Set<string>();
    const pagesWithoutToken: Array<{ id: string; name: string; tasks?: string[] }> = [];

    while (true) {
      const res = await fetchFacebookOAuth(url, "listing Facebook Pages", 2);
      const data = (await res.json().catch(() => ({}))) as {
        data?: Array<{
          id: string;
          name: string;
          picture?: { data?: { url?: string } };
          access_token?: string;
          tasks?: string[];
        }>;
        paging?: { next?: string; cursors?: { after?: string } };
        error?: {
          message?: string;
          type?: string;
          code?: number;
          error_subcode?: number;
          fbtrace_id?: string;
        };
      };

      if (!res.ok || data.error || !Array.isArray(data.data)) {
        const info = parseMetaGraphError(res.status, data);
        throw classifyMetaOAuthError("Meta Facebook Pages lookup", info, "meta_pages_failed");
      }

      console.info("[Facebook OAuth] /me/accounts page discovery:", {
        pageCount: data.data.length,
        pages: data.data.map((page) => ({
          id: page.id,
          hasPageToken: Boolean(page.access_token),
          tasks: page.tasks ?? [],
        })),
      });

      for (const page of data.data) {
        if (!page.access_token) {
          pagesWithoutToken.push({
            id: page.id,
            name: page.name,
            tasks: page.tasks,
          });
          continue;
        }
        accounts.push({
          externalAccountId: page.id,
          providerAccessToken: page.access_token,
          displayName: page.name,
          handle: page.id,
          avatarUrl: page.picture?.data?.url,
          accountType: "facebook_page",
          ...(Array.isArray(page.tasks) ? { tasks: page.tasks } : {}),
        });
      }

      if (!data.paging?.next) break;
      const cursor = data.paging.cursors?.after;
      if (!cursor || seenCursors.has(cursor)) {
        throw new ProviderOAuthError(
          "meta_pages_failed",
          "Meta returned an invalid Facebook Page pagination cursor."
        );
      }
      seenCursors.add(cursor);
      url.searchParams.set("after", cursor);
    }

    if (pagesWithoutToken.length > 0) {
      console.warn("[Facebook OAuth] Pages returned without page access_token:", {
        pagesWithoutToken,
      });
    }

    if (accounts.length > 0) {
      accounts.push({
        externalAccountId: profileData.id,
        displayName: profileData.name,
        handle: profileData.id,
        avatarUrl: profileData.picture?.data?.url,
        accountType: "facebook_profile",
      });
      return accounts;
    }

    if (pagesWithoutToken.length > 0) {
      throw new ProviderOAuthError(
        "meta_page_token_missing",
        "Meta returned Facebook Pages without publishing access tokens. Grant pages_manage_posts and pages_read_engagement and ensure your profile has CREATE_CONTENT or MANAGE task access."
      );
    }

    const permissions = await this.fetchGrantedPermissions(credential.accessToken);
    if (permissions) {
      const granted = new Set(
        permissions
          .filter((entry) => entry.status === "granted")
          .map((entry) => entry.permission)
      );
      const missingRequired = [
        "pages_show_list",
        "pages_read_engagement",
        "pages_manage_posts",
      ].filter((scope) => !granted.has(scope));

      if (missingRequired.length > 0) {
        const remedy = process.env.FACEBOOK_CONFIG_ID
          ? "Enable these permissions in the Facebook Login for Business configuration and grant them when reconnecting."
          : "Grant access to your Facebook Pages and publishing permissions when reconnecting.";
        throw new ProviderOAuthError(
          "meta_pages_permission_missing",
          `Facebook did not grant ${missingRequired.join(", ")}. ${remedy}`
        );
      }
    }

    if (permissions) {
      accounts.push(...await selectedFacebookPages(credential.accessToken, profileData.id));
    }
    return [...accounts, {
      externalAccountId: profileData.id,
      displayName: profileData.name,
      handle: profileData.id,
      avatarUrl: profileData.picture?.data?.url,
      accountType: "facebook_profile",
    }];
  }

  async validatePost(
    account: ExternalAccount,
    payload: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    if (account.accountType !== "facebook_page") {
      errors.push("Facebook personal profiles can be connected for identity only. Select a Facebook Page to publish.");
    }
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
    if (account.accountType !== "facebook_page") {
      return {
        status: "NOT_SUPPORTED",
        errorCode: "FACEBOOK_PROFILE_PUBLISH_UNSUPPORTED",
        errorMessage: "Facebook personal profiles cannot be published through this connection. Select a Facebook Page.",
      };
    }
    const pageToken = payload.accessToken;
    if (!pageToken) {
      return {
        status: "FAILED",
        errorCode: "MISSING_TOKEN",
        errorMessage: "Missing Facebook access token.",
        retryable: false,
      };
    }

    const rawMediaUrl = payload.mediaUrls?.[0];
    let mediaUrl = rawMediaUrl;
    if (rawMediaUrl?.startsWith("/uploads/")) {
      const mediaBase = process.env.PUBLIC_MEDIA_BASE_URL || process.env.NEXT_PUBLIC_APP_URL;
      if (mediaBase) {
        try {
          mediaUrl = new URL(rawMediaUrl, mediaBase).toString();
        } catch {
          mediaUrl = undefined;
        }
      }
    }
    const isVideo = payload.mediaMimeTypes[0]?.startsWith("video/");

    if (rawMediaUrl && (!mediaUrl || !/^https?:\/\//i.test(mediaUrl))) {
      return {
        status: "FAILED",
        errorCode: "PUBLIC_MEDIA_URL_REQUIRED",
        errorMessage: "Facebook requires a publicly accessible media URL. Configure PUBLIC_MEDIA_BASE_URL or NEXT_PUBLIC_APP_URL for uploaded media.",
        retryable: false,
      };
    }

    if (mediaUrl) {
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
