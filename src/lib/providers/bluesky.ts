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

const BLUESKY_MAX_TEXT = 300;

/**
 * Official Bluesky AT Protocol adapter.
 * Requires BLUESKY_HANDLE and BLUESKY_APP_PASSWORD in server environment variables.
 */
export class BlueskyAdapter implements SocialProviderAdapter {
  readonly providerKey = "bluesky";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: true,
      canInbox: false,
      canAnalytics: false,
      canListening: true,
      maxTextLength: BLUESKY_MAX_TEXT,
      supportedMediaTypes: ["image/png", "image/jpeg"],
      isSandbox: false,
    };
  }

  async beginOAuth(context: OAuthContext): Promise<AuthorizationUrl> {
    const url = new URL(context.redirectUri);
    url.searchParams.set("code", "atproto_session");
    url.searchParams.set("state", context.state);
    return {
      url: url.toString(),
      state: context.state,
      usesPkce: false,
    };
  }

  async handleOAuthCallback(
    _params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    const identifier = process.env.BLUESKY_HANDLE;
    const password = process.env.BLUESKY_APP_PASSWORD;
    if (!identifier || !password) {
      throw new Error(
        "BLUESKY_HANDLE and BLUESKY_APP_PASSWORD must be configured."
      );
    }

    const res = await fetch(
      "https://bsky.social/xrpc/com.atproto.server.createSession",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, password }),
      }
    );

    if (!res.ok) {
      throw new Error(`Bluesky authentication failed (HTTP ${res.status}).`);
    }

    const data = (await res.json()) as {
      accessJwt: string;
      refreshJwt: string;
      did: string;
    };

    return {
      accessToken: data.accessJwt,
      refreshToken: data.refreshJwt,
      grantedScopes: ["atproto.createRecord"],
    };
  }

  async listEligibleAccounts(): Promise<ExternalAccount[]> {
    const handle = process.env.BLUESKY_HANDLE || "bluesky.user";
    return [
      {
        externalAccountId: handle,
        displayName: handle,
        handle: `@${handle}`,
        accountType: "atproto_profile",
      },
    ];
  }

  async validatePost(
    _account: ExternalAccount,
    post: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    if (!post.text || post.text.trim().length === 0) {
      errors.push("Post text cannot be empty.");
    }
    if (post.text.length > BLUESKY_MAX_TEXT) {
      errors.push(`Bluesky posts cannot exceed ${BLUESKY_MAX_TEXT} characters.`);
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

    const identifier = process.env.BLUESKY_HANDLE;
    const password = process.env.BLUESKY_APP_PASSWORD;
    if (!identifier || !password) {
      return {
        status: "FAILED",
        errorCode: "UNCONFIGURED",
        errorMessage: "Bluesky credentials are not configured.",
        retryable: false,
      };
    }

    const sessionRes = await fetch(
      "https://bsky.social/xrpc/com.atproto.server.createSession",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, password }),
      }
    );
    if (!sessionRes.ok) {
      return {
        status: "FAILED",
        errorCode: "AUTH_ERROR",
        errorMessage: `Bluesky session failed (${sessionRes.status}).`,
        retryable: sessionRes.status >= 500,
      };
    }
    const session = (await sessionRes.json()) as {
      accessJwt: string;
      did: string;
    };

    const recordRes = await fetch(
      "https://bsky.social/xrpc/com.atproto.repo.createRecord",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.accessJwt}`,
        },
        body: JSON.stringify({
          repo: session.did,
          collection: "app.bsky.feed.post",
          record: {
            $type: "app.bsky.feed.post",
            text: post.text,
            createdAt: new Date().toISOString(),
          },
        }),
      }
    );

    if (!recordRes.ok) {
      return {
        status: "FAILED",
        errorCode: "PROVIDER_ERROR",
        errorMessage: `Bluesky publish failed (${recordRes.status}).`,
        retryable: recordRes.status >= 500 || recordRes.status === 429,
      };
    }

    const created = (await recordRes.json()) as { uri: string };
    return {
      status: "PUBLISHED",
      externalPostId: created.uri,
    };
  }
}
