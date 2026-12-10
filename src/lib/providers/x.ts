import { createHash } from "node:crypto";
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

const X_OAUTH_BASE = "https://x.com/i/oauth2/authorize";
const X_TOKEN_URL = "https://api.x.com/2/oauth2/token";
const X_API_BASE = "https://api.x.com/2";

const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access"];

function getXCredentials() {
  const clientId = process.env.X_CLIENT_ID;
  const clientSecret = process.env.X_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("X_CLIENT_ID and X_CLIENT_SECRET must be configured.");
  }
  return { clientId, clientSecret };
}

function createPkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

export class XAdapter implements SocialProviderAdapter {
  providerKey = "x";
  displayName = "X";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: true,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: 280,
      supportedMediaTypes: [],
      isSandbox: false,
    };
  }

  async beginOAuth(ctx: OAuthContext): Promise<AuthorizationUrl> {
    const { clientId } = getXCredentials();
    if (!ctx.codeVerifier) {
      throw new Error("PKCE codeVerifier is required for X OAuth.");
    }
    const redirectUri = process.env.X_REDIRECT_URI || ctx.redirectUri;
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: X_SCOPES.join(" "),
      state: ctx.state,
      code_challenge: createPkceChallenge(ctx.codeVerifier),
      code_challenge_method: "S256",
    });

    return {
      url: `${X_OAUTH_BASE}?${params.toString()}`,
      state: ctx.state,
      usesPkce: true,
    };
  }

  async handleOAuthCallback(
    params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    const { clientId, clientSecret } = getXCredentials();
    if (!params.codeVerifier) {
      throw new Error("PKCE codeVerifier is missing for X OAuth callback.");
    }
    const redirectUri = process.env.X_REDIRECT_URI || params.redirectUri;

    const body = new URLSearchParams({
      code: params.code,
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: params.codeVerifier,
    });

    const res = await fetch(X_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicAuthHeader(clientId, clientSecret),
      },
      body: body.toString(),
    });

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      console.error("[X OAuth] Token exchange failed:", {
        status: res.status,
        error: data.error,
        description: data.error_description,
      });
      throw new Error(
        data.error_description ||
          data.error ||
          "Failed to exchange X OAuth code."
      );
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: data.scope ? data.scope.split(" ") : X_SCOPES,
    };
  }

  async refreshToken(refreshToken: string): Promise<CredentialResult> {
    const { clientId, clientSecret } = getXCredentials();
    const body = new URLSearchParams({
      refresh_token: refreshToken,
      grant_type: "refresh_token",
      client_id: clientId,
    });

    const res = await fetch(X_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicAuthHeader(clientId, clientSecret),
      },
      body: body.toString(),
    });

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      throw new Error(
        data.error_description || data.error || "Failed to refresh X token."
      );
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? refreshToken,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: data.scope ? data.scope.split(" ") : X_SCOPES,
    };
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const res = await fetch(
      `${X_API_BASE}/users/me?user.fields=profile_image_url,name,username`,
      {
        headers: {
          Authorization: `Bearer ${credential.accessToken}`,
        },
      }
    );

    const data = (await res.json()) as {
      data?: {
        id: string;
        name: string;
        username: string;
        profile_image_url?: string;
      };
      detail?: string;
      title?: string;
    };

    if (!res.ok || !data.data) {
      throw new Error(
        data.detail || data.title || "Failed to fetch X user profile."
      );
    }

    return [
      {
        externalAccountId: data.data.id,
        displayName: data.data.name || data.data.username,
        handle: `@${data.data.username}`,
        avatarUrl: data.data.profile_image_url,
        accountType: "x_profile",
      },
    ];
  }

  async fetchMetrics(
    account: ExternalAccount,
    _range: { from: string; to: string },
    _cursor?: string,
    accessToken?: string
  ): Promise<MetricPage> {
    if (!accessToken) {
      return { status: "NOT_SUPPORTED", items: [] };
    }

    const res = await fetch(
      `${X_API_BASE}/users/${account.externalAccountId}?user.fields=public_metrics`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );

    const data = (await res.json()) as {
      data?: {
        id: string;
        public_metrics?: {
          followers_count: number;
          following_count: number;
          tweet_count: number;
          listed_count: number;
        };
      };
      detail?: string;
      title?: string;
    };

    if (!res.ok || !data.data?.public_metrics) {
      throw new Error(
        data.detail || data.title || "Failed to fetch X user metrics."
      );
    }

    return {
      status: "OK",
      items: [
        {
          source: "x",
          accountId: account.externalAccountId,
          metrics: data.data.public_metrics,
          collectedAt: new Date().toISOString(),
        },
      ],
    };
  }

  async validatePost(
    _account: ExternalAccount,
    payload: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    if (!payload.text.trim()) {
      errors.push("Post text cannot be empty.");
    }
    if (payload.text.length > 280) {
      errors.push("X posts cannot exceed 280 characters.");
    }
    return { valid: errors.length === 0, errors };
  }

  async publish(
    _account: ExternalAccount,
    payload: PostPayload
  ): Promise<PublishResult> {
    if (!payload.accessToken) {
      return {
        status: "FAILED",
        errorCode: "MISSING_TOKEN",
        errorMessage: "X access token is missing.",
        retryable: false,
      };
    }

    const res = await fetch(`${X_API_BASE}/tweets`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${payload.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: payload.text }),
    });

    const data = (await res.json()) as {
      data?: { id: string };
      detail?: string;
      title?: string;
    };

    if (!res.ok || !data.data?.id) {
      return {
        status: "FAILED",
        errorCode: `X_API_${res.status}`,
        errorMessage: data.detail || data.title || "Failed to publish to X.",
        retryable: res.status === 429 || res.status >= 500,
      };
    }

    return {
      status: "PUBLISHED",
      externalPostId: data.data.id,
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
        errorMessage: "X access token is missing for this account.",
      };
    }

    const res = await fetch(`${X_API_BASE}/tweets`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: message,
        reply: { in_reply_to_tweet_id: conversationId },
      }),
    });

    const data = (await res.json()) as {
      data?: { id: string };
      detail?: string;
      title?: string;
    };

    if (!res.ok || !data.data?.id) {
      return {
        status: "FAILED",
        errorMessage: data.detail || data.title || "Failed to send X reply.",
      };
    }

    return {
      status: "SENT",
      externalMessageId: data.data.id,
    };
  }
}
