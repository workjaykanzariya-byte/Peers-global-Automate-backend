import crypto from "node:crypto";
import {
  AuthorizationUrl,
  CapabilitySet,
  CredentialResult,
  ExternalAccount,
  OAuthCallbackParams,
  OAuthContext,
  PostPayload,
  PublishResult,
  PublishStatus,
  SocialProviderAdapter,
  ValidationResult,
} from "./types";

const SANDBOX_MAX_TEXT = 500;
const SANDBOX_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "video/mp4"];

/**
 * Clearly labeled Sandbox Provider for development and acceptance testing
 * when live social network developer credentials are unavailable.
 * Never mistaken for production: `isSandbox: true` is persisted and surfaced in UI.
 */
export class SandboxSocialAdapter implements SocialProviderAdapter {
  readonly providerKey = "sandbox_social";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: true,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: SANDBOX_MAX_TEXT,
      supportedMediaTypes: SANDBOX_MEDIA_TYPES,
      isSandbox: true,
    };
  }

  async beginOAuth(context: OAuthContext): Promise<AuthorizationUrl> {
    const url = new URL(context.redirectUri);
    url.searchParams.set("code", `sbx_code_${context.state.slice(0, 12)}`);
    url.searchParams.set("state", context.state);
    return {
      url: url.toString(),
      state: context.state,
      usesPkce: true,
    };
  }

  async handleOAuthCallback(
    params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    if (!params.code.startsWith("sbx_code_")) {
      throw new Error("Invalid sandbox authorization code.");
    }
    return {
      accessToken: `sbx_access_${crypto.randomBytes(16).toString("hex")}`,
      refreshToken: `sbx_refresh_${crypto.randomBytes(16).toString("hex")}`,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      grantedScopes: ["sandbox.publish", "sandbox.profile.read"],
    };
  }

  async listEligibleAccounts(): Promise<ExternalAccount[]> {
    return [
      {
        externalAccountId: "sbx_acct_brand_01",
        displayName: "Sandbox Brand Page",
        handle: "@sandbox_brand",
        accountType: "sandbox_page",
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
    if (post.text.length > SANDBOX_MAX_TEXT) {
      errors.push(`Post exceeds ${SANDBOX_MAX_TEXT} character limit.`);
    }
    for (const mime of post.mediaMimeTypes) {
      if (!SANDBOX_MEDIA_TYPES.includes(mime)) {
        errors.push(`Unsupported media type: ${mime}`);
      }
    }
    return { valid: errors.length === 0, errors };
  }

  async publish(
    _account: ExternalAccount,
    post: PostPayload,
    idempotencyKey: string
  ): Promise<PublishResult> {
    const validation = await this.validatePost(
      {
        externalAccountId: "sbx",
        displayName: "Sandbox",
        handle: "@sandbox",
        accountType: "sandbox_page",
      },
      post
    );
    if (!validation.valid) {
      return {
        status: "FAILED",
        errorCode: "VALIDATION_ERROR",
        errorMessage: validation.errors.join(" "),
        retryable: false,
      };
    }
    const digest = crypto
      .createHash("sha256")
      .update(idempotencyKey)
      .digest("hex")
      .slice(0, 16);
    return {
      status: "PUBLISHED",
      externalPostId: `sbx_post_${digest}`,
    };
  }

  async getPublishStatus(
    _account: ExternalAccount,
    externalPostId: string
  ): Promise<PublishStatus> {
    return {
      status: "PUBLISHED",
      externalPostId,
    };
  }
}
