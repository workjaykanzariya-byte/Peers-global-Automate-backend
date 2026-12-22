import {
  AuthorizationUrl,
  CapabilitySet,
  CredentialResult,
  ExternalAccount,
  OAuthCallbackParams,
  OAuthContext,
  PostPayload,
  ProviderOAuthError,
  SocialProviderAdapter,
  ValidationResult,
} from "./types";

const GOOGLE_OAUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GBP_ACCOUNTS_URL =
  "https://mybusinessaccountmanagement.googleapis.com/v1/accounts";
const GBP_INFO_BASE = "https://mybusinessbusinessinformation.googleapis.com/v1";
const REQUIRED_GBP_SCOPE = "https://www.googleapis.com/auth/business.manage";

function getGoogleBusinessCredentials() {
  const clientId = process.env.GOOGLE_BUSINESS_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_BUSINESS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new ProviderOAuthError(
      "provider_not_configured",
      "GOOGLE_BUSINESS_CLIENT_ID and GOOGLE_BUSINESS_CLIENT_SECRET must be configured."
    );
  }
  return { clientId, clientSecret };
}

function getGoogleBusinessScopes(): string[] {
  const raw = process.env.GOOGLE_BUSINESS_SCOPES?.trim();
  if (!raw) return [REQUIRED_GBP_SCOPE];
  const parsed = raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parsed.includes(REQUIRED_GBP_SCOPE)) {
    parsed.push(REQUIRED_GBP_SCOPE);
  }
  return parsed;
}

function getGoogleBusinessRedirectUri(fallback: string): string {
  return process.env.GOOGLE_BUSINESS_REDIRECT_URI?.trim() || fallback;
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
    // Ignore non-JSON body to avoid leaking upstream HTML/text.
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
  const safeDetail =
    errorCode || errorDescription.slice(0, 80) || `HTTP ${status}`;
  return new ProviderOAuthError(
    "oauth_token_error",
    `Google Business token exchange failed (${safeDetail}).`
  );
}

function classifyGbpApiError(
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
    // Ignore non-JSON body.
  }

  const normalizedReason = reason.toLowerCase();
  if (
    normalizedReason === "accessnotconfigured" ||
    normalizedReason === "service_disabled" ||
    /has not been used|not enabled|quota exceeded.*0|access not approved/i.test(
      message
    )
  ) {
    return new ProviderOAuthError(
      "google_business_api_disabled",
      "Google Business Profile API access is not enabled or approved for this Google Cloud project."
    );
  }
  if (
    normalizedReason === "insufficientpermissions" ||
    normalizedReason === "forbidden" ||
    status === 403
  ) {
    return new ProviderOAuthError(
      "google_business_scope_missing",
      "Google account did not grant required Business Profile permissions (business.manage)."
    );
  }
  if (status === 401) {
    return new ProviderOAuthError(
      "oauth_token_expired",
      "Google Business Profile authorization expired. Please reconnect."
    );
  }
  if (status === 429) {
    return new ProviderOAuthError(
      "provider_rate_limited",
      "Google Business Profile API rate limit exceeded. Please try again later."
    );
  }
  if (status >= 500) {
    return new ProviderOAuthError(
      "provider_unavailable",
      `Google Business Profile API returned ${status}.`
    );
  }
  return new ProviderOAuthError(
    "google_business_api_error",
    message || `Google Business Profile API failed (HTTP ${status}).`
  );
}

export class GoogleBusinessAdapter implements SocialProviderAdapter {
  providerKey = "google_business";
  displayName = "Google Business Profile";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: false,
      canSchedule: false,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: 1500,
      supportedMediaTypes: [],
      isSandbox: false,
    };
  }

  async beginOAuth(ctx: OAuthContext): Promise<AuthorizationUrl> {
    const { clientId } = getGoogleBusinessCredentials();
    const redirectUri = getGoogleBusinessRedirectUri(ctx.redirectUri);
    const scopes = getGoogleBusinessScopes();

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state: ctx.state,
    });

    return {
      url: `${GOOGLE_OAUTH_URL}?${params.toString()}`,
      state: ctx.state,
      usesPkce: false,
    };
  }

  async handleOAuthCallback(
    params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    const { clientId, clientSecret } = getGoogleBusinessCredentials();
    const redirectUri = getGoogleBusinessRedirectUri(params.redirectUri);

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: params.code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    });

    const rawBody = await res.text();
    if (!res.ok) {
      throw classifyGoogleTokenError(res.status, rawBody);
    }

    const data = JSON.parse(rawBody) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    if (!data.access_token) {
      throw new ProviderOAuthError(
        "oauth_token_error",
        "Google did not return an access token."
      );
    }

    const grantedScopes = data.scope
      ? data.scope.split(/\s+/).filter(Boolean)
      : getGoogleBusinessScopes();

    if (data.scope && !grantedScopes.includes(REQUIRED_GBP_SCOPE)) {
      throw new ProviderOAuthError(
        "google_business_scope_missing",
        "Required Google Business Profile scope (business.manage) was not granted."
      );
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes,
    };
  }

  async refreshToken(refreshToken: string): Promise<CredentialResult> {
    const { clientId, clientSecret } = getGoogleBusinessCredentials();

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
      }).toString(),
    });

    const rawBody = await res.text();
    if (!res.ok) {
      throw classifyGoogleTokenError(res.status, rawBody);
    }

    const data = JSON.parse(rawBody) as {
      access_token?: string;
      expires_in?: number;
      scope?: string;
    };

    if (!data.access_token) {
      throw new ProviderOAuthError(
        "oauth_token_error",
        "Google did not return a refreshed access token."
      );
    }

    return {
      accessToken: data.access_token,
      refreshToken,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: data.scope
        ? data.scope.split(/\s+/).filter(Boolean)
        : getGoogleBusinessScopes(),
    };
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const accRes = await fetch(GBP_ACCOUNTS_URL, {
      headers: { Authorization: `Bearer ${credential.accessToken}` },
    });
    const accBody = await accRes.text();
    if (!accRes.ok) {
      throw classifyGbpApiError(accRes.status, accBody);
    }

    const accData = JSON.parse(accBody) as {
      accounts?: Array<{
        name: string;
        accountName?: string;
        type?: string;
      }>;
    };

    const accounts = accData.accounts ?? [];
    if (accounts.length === 0) {
      throw new ProviderOAuthError(
        "google_business_no_accounts",
        "No Google Business Profile accounts were found for this Google user."
      );
    }

    const results: ExternalAccount[] = [];
    for (const acc of accounts) {
      const locUrl = new URL(`${GBP_INFO_BASE}/${acc.name}/locations`);
      locUrl.searchParams.set("readMask", "name,title,storefrontAddress");

      const locRes = await fetch(locUrl.toString(), {
        headers: { Authorization: `Bearer ${credential.accessToken}` },
      });
      const locBody = await locRes.text();
      if (!locRes.ok) {
        throw classifyGbpApiError(locRes.status, locBody);
      }

      const locData = JSON.parse(locBody) as {
        locations?: Array<{
          name: string;
          title?: string;
          storefrontAddress?: { locality?: string; administrativeArea?: string };
        }>;
      };

      for (const loc of locData.locations ?? []) {
        const area = [
          loc.storefrontAddress?.locality,
          loc.storefrontAddress?.administrativeArea,
        ]
          .filter(Boolean)
          .join(", ");

        results.push({
          externalAccountId: `${acc.name}/${loc.name}`,
          displayName: loc.title || acc.accountName || loc.name,
          handle: area || loc.name,
          accountType: "google_business_location",
        });
      }
    }

    if (results.length === 0) {
      throw new ProviderOAuthError(
        "google_business_no_locations",
        "No Google Business Profile locations were found for this account."
      );
    }

    return results;
  }

  async validatePost(
    _account: ExternalAccount,
    _payload: PostPayload
  ): Promise<ValidationResult> {
    return {
      valid: false,
      errors: [
        "Google Business Profile post publishing is not enabled yet; only account and location connection is supported.",
      ],
    };
  }
}
