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
  PublishResult,
  SocialProviderAdapter,
  ValidationResult,
} from "./types";

function getUnityAppConfig(env: "prod" | "dev" = "prod") {
  const isDev = env === "dev";
  const baseUrl = (
    (isDev ? process.env.UNITY_APP_DEV_URL : process.env.UNITY_APP_URL) ||
    (isDev ? "https://dev.peersunity.com" : "https://peersunity.com")
  ).replace(/\/+$/, "");
  const token = isDev
    ? process.env.UNITY_APP_DEV_TOKEN || process.env.UNITY_APP_TOKEN
    : process.env.UNITY_APP_TOKEN;
  const email = isDev
    ? process.env.UNITY_APP_DEV_EMAIL || process.env.UNITY_APP_EMAIL
    : process.env.UNITY_APP_EMAIL;
  const password = isDev
    ? process.env.UNITY_APP_DEV_PASSWORD || process.env.UNITY_APP_PASSWORD
    : process.env.UNITY_APP_PASSWORD;

  if (!token && (!email || !password)) {
    throw new Error(
      isDev
        ? "UNITY_APP_DEV_TOKEN or (UNITY_APP_DEV_EMAIL and UNITY_APP_DEV_PASSWORD) must be configured."
        : "UNITY_APP_TOKEN or (UNITY_APP_EMAIL and UNITY_APP_PASSWORD) must be configured."
    );
  }
  return { baseUrl, token, email, password };
}

export class UnityAppAdapter implements SocialProviderAdapter {
  private readonly env: "prod" | "dev";
  providerKey: string;
  displayName: string;

  constructor(env: "prod" | "dev" = "prod") {
    this.env = env;
    this.providerKey = env === "dev" ? "unity_app_dev" : "unity_app";
    this.displayName =
      env === "dev" ? "Peers Global Unity (Dev)" : "Peers Global Unity";
  }

  async getCapabilities(): Promise<CapabilitySet> {
    return {
      canPublish: true,
      canSchedule: true,
      canInbox: false,
      canAnalytics: false,
      canListening: false,
      maxTextLength: 5000,
      supportedMediaTypes: ["image/jpeg", "image/png", "video/mp4"],
      isSandbox: false,
    };
  }

  async beginOAuth(ctx: OAuthContext): Promise<AuthorizationUrl> {
    getUnityAppConfig(this.env);
    const url = `${ctx.redirectUri}?code=unity_app_env&state=${encodeURIComponent(ctx.state)}`;
    return {
      url,
      state: ctx.state,
      usesPkce: false,
    };
  }

  async handleOAuthCallback(
    _params: OAuthCallbackParams
  ): Promise<CredentialResult> {
    const { baseUrl, token, email, password } = getUnityAppConfig(this.env);

    if (token) {
      return {
        accessToken: token,
        grantedScopes: ["posts:write"],
      };
    }

    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "ngrok-skip-browser-warning": "true",
      },
      body: JSON.stringify({ email, password }),
    });

    const data = (await res.json()) as {
      token?: string;
      access_token?: string;
      data?: { token?: string; access_token?: string };
      message?: string;
    };

    const accessToken =
      data.token ||
      data.access_token ||
      data.data?.token ||
      data.data?.access_token;

    if (!res.ok || !accessToken) {
      throw new Error(
        data.message ?? `Unity App login failed (${res.status}).`
      );
    }

    return {
      accessToken,
      grantedScopes: ["posts:write"],
    };
  }

  async refreshToken(refreshToken: string): Promise<CredentialResult> {
    return {
      accessToken: refreshToken,
      grantedScopes: ["posts:write"],
    };
  }

  async listEligibleAccounts(
    _credential: CredentialResult
  ): Promise<ExternalAccount[]> {
    const { email } = getUnityAppConfig(this.env);
    return [
      {
        externalAccountId: email || "unity-app-user",
        displayName: "Peers Global Unity",
        handle: email || "unity-app",
        accountType: "unity_app_user",
      },
    ];
  }

  async validatePost(
    _account: ExternalAccount,
    payload: PostPayload
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    if (!payload.text.trim()) {
      errors.push("Posts require text content.");
    }
    if (payload.text.length > 5000) {
      errors.push("Peers Global Unity posts cannot exceed 5000 characters.");
    }
    return { valid: errors.length === 0, errors };
  }

  async publish(
    _account: ExternalAccount,
    payload: PostPayload,
    _idempotencyKey: string
  ): Promise<PublishResult> {
    const { baseUrl } = getUnityAppConfig(this.env);
    const token = payload.accessToken;
    if (!token) {
      return {
        status: "FAILED",
        errorCode: "MISSING_TOKEN",
        errorMessage: "Missing Peers Global Unity access token.",
        retryable: false,
      };
    }

    const mediaEntries: Array<{ id: string; type: string }> = [];
    const mediaUrls = payload.mediaUrls ?? [];
    for (let i = 0; i < mediaUrls.length; i++) {
      const mediaUrl = mediaUrls[i];
      const mimeType = payload.mediaMimeTypes[i] || "image/png";
      const isVideo = mimeType.startsWith("video/");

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

      const form = new FormData();
      const fileName = path.basename(mediaUrl.split("?")[0]) || (isVideo ? "video.mp4" : "image.png");
      form.append("file", new Blob([new Uint8Array(fileBytes)], { type: mimeType }), fileName);

      const uploadRes = await fetch(`${baseUrl}/api/v1/files/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "ngrok-skip-browser-warning": "true",
        },
        body: form,
      });

      const uploadJson = (await uploadRes.json().catch(() => ({}))) as {
        id?: string;
        url?: string;
        asset?: { id?: string; url?: string; filename?: string };
        data?: {
          id?: string;
          url?: string;
          asset?: { id?: string; url?: string; filename?: string };
        };
        message?: string;
      };
      // Peers Automate's upload API wraps the media record as data.asset;
      // Unity's own upload API may instead return data.id.
      const uploadedAsset = uploadJson.data?.asset ?? uploadJson.asset;
      const fileId = uploadedAsset?.id ?? uploadJson.data?.id ?? uploadJson.id;
      const uploadedFileUrl =
        uploadedAsset?.url ??
        uploadJson.data?.url ??
        uploadJson.url ??
        (fileId ? `${baseUrl}/api/v1/files/${fileId}` : null);

      console.info("[UnityApp] Media upload response:", {
        uploadStatus: uploadRes.status,
        fileId: fileId ?? null,
        uploadedFileUrl,
        mimeType,
      });

      if (!uploadRes.ok || !fileId) {
        console.warn("[UnityApp] Media upload failed:", {
          uploadStatus: uploadRes.status,
          fileId: fileId ?? null,
          message: uploadJson.message ?? null,
        });
        return {
          status: "FAILED",
          errorCode: "UNITY_APP_MEDIA_UPLOAD_FAILED",
          errorMessage:
            uploadJson.message ?? `Media upload failed (${uploadRes.status}).`,
          retryable: uploadRes.status >= 500,
        };
      }

      mediaEntries.push({ id: fileId, type: isVideo ? "video" : "image" });
    }

    const res = await fetch(`${baseUrl}/api/v1/posts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        "ngrok-skip-browser-warning": "true",
      },
      body: JSON.stringify({
        content_text: payload.text,
        visibility: "public",
        ...(mediaEntries.length > 0 ? { media: mediaEntries } : {}),
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      data?: {
        id?: string;
        image?: string | null;
        media_url?: string | null;
        media?: Array<{ id?: string; type?: string; url?: string | null }>;
      };
      media?: Array<{ id?: string; type?: string; url?: string | null }>;
      message?: string;
    };

    const externalPostId = data.data?.id ?? data.id;
    const responseMedia = data.data?.media ?? data.media ?? [];
    const attachedMediaIds =
      responseMedia.length > 0
        ? responseMedia.map((m) => m.id).filter((id): id is string => Boolean(id))
        : mediaEntries.map((m) => m.id);
    const finalImageUrl =
      responseMedia.find((m) => m.url)?.url ??
      data.data?.media_url ??
      data.data?.image ??
      (attachedMediaIds[0] ? `${baseUrl}/api/v1/files/${attachedMediaIds[0]}` : null);

    console.info("[UnityApp] Post publish response:", {
      postStatus: res.status,
      externalPostId: externalPostId ?? null,
      requestedMediaIds: mediaEntries.map((m) => m.id),
      attachedMediaIds,
      finalImageUrl,
    });

    if (!res.ok) {
      return {
        status: "FAILED",
        errorCode: "UNITY_APP_PUBLISH_FAILED",
        errorMessage:
          data.message ?? `Peers Global Unity API returned ${res.status}.`,
        retryable: res.status >= 500,
      };
    }

    return {
      status: "PUBLISHED",
      externalPostId: externalPostId ?? `unity_${Date.now()}`,
    };
  }
}
