import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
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

const LINKEDIN_AUTH_URL = "https://www.linkedin.com/oauth/v2/authorization";
const LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const LINKEDIN_USERINFO_URL = "https://api.linkedin.com/v2/userinfo";
const LINKEDIN_ASSETS_URL = "https://api.linkedin.com/v2/assets?action=registerUpload";
const LINKEDIN_UGC_URL = "https://api.linkedin.com/v2/ugcPosts";

const LINKEDIN_SCOPES = ["openid", "profile", "email", "w_member_social"];

function getLinkedInCredentials() {
  const clientId = process.env.LINKEDIN_CLIENT_ID;
  const clientSecret = process.env.LINKEDIN_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET must be configured."
    );
  }
  return { clientId, clientSecret };
}

export class LinkedInAdapter implements SocialProviderAdapter {
  providerKey = "linkedin";
  displayName = "LinkedIn";

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: true,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: 3000,
      supportedMediaTypes: ["image/jpeg", "image/png", "video/mp4"],
      isSandbox: false,
    };
  }

  async beginOAuth(ctx: OAuthContext): Promise<AuthorizationUrl> {
    const { clientId } = getLinkedInCredentials();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: ctx.redirectUri,
      state: ctx.state,
      scope: LINKEDIN_SCOPES.join(" "),
    });

    return {
      url: `${LINKEDIN_AUTH_URL}?${params.toString()}`,
      state: ctx.state,
      usesPkce: false,
    };
  }

  async handleOAuthCallback(
    params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    const { clientId, clientSecret } = getLinkedInCredentials();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
    });

    const res = await fetch(LINKEDIN_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
      scope?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      throw new Error(
        data.error_description ?? "Failed to exchange LinkedIn OAuth code."
      );
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: data.scope ? data.scope.split(/[\s,]+/) : LINKEDIN_SCOPES,
    };
  }

  async refreshToken(refreshToken: string): Promise<CredentialResult> {
    const { clientId, clientSecret } = getLinkedInCredentials();
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });

    const res = await fetch(LINKEDIN_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      throw new Error(
        data.error_description ?? "Failed to refresh LinkedIn token."
      );
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? refreshToken,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
      grantedScopes: LINKEDIN_SCOPES,
    };
  }

  async listEligibleAccounts(
    credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const res = await fetch(LINKEDIN_USERINFO_URL, {
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
      },
    });

    const data = (await res.json()) as {
      sub?: string;
      name?: string;
      email?: string;
      picture?: string;
      message?: string;
    };

    if (!res.ok || !data.sub) {
      throw new Error(
        data.message ?? "Failed to fetch LinkedIn user profile."
      );
    }

    return [
      {
        externalAccountId: data.sub,
        displayName: data.name || data.email || "LinkedIn Member",
        handle: data.email || data.sub,
        avatarUrl: data.picture,
        accountType: "linkedin_member",
      },
    ];
  }

  async validatePost(
    _account: ExternalAccount,
    payload: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    if (!payload.text.trim()) {
      errors.push("LinkedIn posts require text content.");
    }
    if (payload.text.length > 3000) {
      errors.push("LinkedIn posts cannot exceed 3000 characters.");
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
        errorMessage: "Missing LinkedIn access token.",
        retryable: false,
      };
    }

    const authorUrn = `urn:li:person:${account.externalAccountId}`;
    let shareMediaCategory: "NONE" | "IMAGE" | "VIDEO" = "NONE";
    let mediaEntries: Array<{ status: string; media: string }> | undefined;

    const mediaUrl = payload.mediaUrls?.[0];
    if (mediaUrl) {
      const mimeType = payload.mediaMimeTypes[0] || "application/octet-stream";
      const isVideo = mimeType.startsWith("video/");
      const recipe = isVideo
        ? "urn:li:digitalmediaRecipe:feedshare-video"
        : "urn:li:digitalmediaRecipe:feedshare-image";

      const regRes = await fetch(LINKEDIN_ASSETS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify({
          registerUploadRequest: {
            recipes: [recipe],
            owner: authorUrn,
            // LinkedIn processes image assets asynchronously by default. A post
            // created before that processing finishes can publish without a
            // renderable image, so request a completed image upload response.
            ...(isVideo ? {} : { supportedUploadMechanism: ["SYNCHRONOUS_UPLOAD"] }),
            serviceRelationships: [
              {
                relationshipType: "OWNER",
                identifier: "urn:li:userGeneratedContent",
              },
            ],
          },
        }),
      });

      if (!regRes.ok) {
        const regErr = await regRes.text();
        return {
          status: "FAILED",
          errorCode: "LINKEDIN_MEDIA_REGISTER_FAILED",
          errorMessage: regErr || `LinkedIn registerUpload returned ${regRes.status}`,
          retryable: regRes.status >= 500,
        };
      }

      const regData = (await regRes.json()) as {
        value?: {
          asset?: string;
          uploadMechanism?: {
            "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"?: {
              uploadUrl?: string;
            };
          };
        };
      };

      const assetUrn = regData.value?.asset;
      const uploadUrl =
        regData.value?.uploadMechanism?.[
          "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"
        ]?.uploadUrl;

      if (!assetUrn || !uploadUrl) {
        return {
          status: "FAILED",
          errorCode: "LINKEDIN_MEDIA_REGISTER_FAILED",
          errorMessage: "LinkedIn did not return an upload URL or asset URN.",
          retryable: false,
        };
      }

      let fileBytes: Buffer;
      if (/^https?:\/\//i.test(mediaUrl)) {
        const fileRes = await fetch(mediaUrl);
        if (!fileRes.ok) {
          return {
            status: "FAILED",
            errorCode: "MEDIA_FETCH_FAILED",
            errorMessage: `Failed to fetch media URL (${fileRes.status}).`,
            retryable: true,
          };
        }
        fileBytes = Buffer.from(await fileRes.arrayBuffer());
      } else {
        const localPath = path.join(
          process.cwd(),
          "public",
          mediaUrl.replace(/^\/+/, "")
        );
        fileBytes = await fs.readFile(localPath);
      }

      if (!isVideo && mimeType.startsWith("image/")) {
        try {
          fileBytes = await sharp(fileBytes).rotate().toBuffer();
          const image = sharp(fileBytes);
          const metadata = await image.metadata();
          if (metadata.width && metadata.height && metadata.height / metadata.width > 1.25) {
            const targetWidth = Math.ceil(metadata.height / 1.25);
            const sidePadding = Math.ceil((targetWidth - metadata.width) / 2);
            fileBytes = await image
              .extend({
                left: sidePadding,
                right: targetWidth - metadata.width - sidePadding,
                top: 0,
                bottom: 0,
                background: { r: 255, g: 255, b: 255, alpha: 1 },
              })
              .toBuffer();
          }
        } catch {
          return {
            status: "FAILED",
            errorCode: "LINKEDIN_MEDIA_PROCESSING_FAILED",
            errorMessage: "Could not prepare the image for LinkedIn without cropping.",
            retryable: false,
          };
        }
      }

      const uploadRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": mimeType,
        },
        body: new Uint8Array(fileBytes),
      });

      if (!uploadRes.ok) {
        const upErr = await uploadRes.text();
        return {
          status: "FAILED",
          errorCode: "LINKEDIN_MEDIA_UPLOAD_FAILED",
          errorMessage: upErr || `LinkedIn media upload returned ${uploadRes.status}`,
          retryable: uploadRes.status >= 500,
        };
      }

      shareMediaCategory = isVideo ? "VIDEO" : "IMAGE";
      mediaEntries = [{ status: "READY", media: assetUrn }];
    }

    const res = await fetch(LINKEDIN_UGC_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Restli-Protocol-Version": "2.0.0",
      },
      body: JSON.stringify({
        author: authorUrn,
        lifecycleState: "PUBLISHED",
        specificContent: {
          "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text: payload.text },
            shareMediaCategory,
            ...(mediaEntries ? { media: mediaEntries } : {}),
          },
        },
        visibility: {
          "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC",
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return {
        status: "FAILED",
        errorCode: "LINKEDIN_PUBLISH_FAILED",
        errorMessage: errText || `LinkedIn API returned ${res.status}`,
        retryable: res.status >= 500,
      };
    }

    const postId = res.headers.get("x-restli-id") ?? undefined;
    return {
      status: "PUBLISHED",
      externalPostId: postId,
    };
  }
}
