import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { oauthStates } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { generateSecureToken } from "@/lib/security/crypto";
import {
  getProviderAdapter,
  getProviderCatalogEntry,
} from "@/lib/providers/registry";
import { ProviderOAuthError } from "@/lib/providers/types";
import { recordAuditEvent } from "@/lib/audit";
import { oauthClient } from "@/lib/auth/oauth-return";
import { z } from "zod";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  const requestId = createRequestId();
  try {
    const { provider } = await context.params;
    let authMethod: "instagram_login" | "facebook_login" | "instagram_unified" | undefined;
    if (provider === "instagram") {
      const body = await request.json().catch(() => ({}));
      const parsed = z.object({ authMethod: z.enum(["instagram_login", "facebook_login", "instagram_unified"]) }).safeParse(body);
      if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "Choose instagram_login, instagram_unified, or facebook_login.");
      authMethod = parsed.data.authMethod;
    }
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "social.manage");

    const catalog = getProviderCatalogEntry(provider);
    if (!catalog) {
      throw new ApiError(404, "NOT_FOUND", `Unknown provider: ${provider}`);
    }
    if (provider === "instagram") {
      const directLoginConfigured = Boolean(
        process.env.INSTAGRAM_CLIENT_ID &&
          process.env.INSTAGRAM_CLIENT_SECRET
      );
      const facebookLoginConfigured = Boolean(
        process.env.META_APP_ID && process.env.META_APP_SECRET
      );
      const unifiedLoginConfigured = Boolean(
        process.env.INSTAGRAM_CONFIG_ID &&
          process.env.META_APP_ID &&
          process.env.META_APP_SECRET
      );
      const methodConfigured =
        authMethod === "instagram_login"
          ? directLoginConfigured
          : authMethod === "instagram_unified"
            ? unifiedLoginConfigured
            : facebookLoginConfigured;
      if (!methodConfigured) {
        throw new ApiError(
          422,
          "NOT_SUPPORTED",
          authMethod === "instagram_login"
            ? "Direct Instagram Login is not configured. Set INSTAGRAM_CLIENT_ID and INSTAGRAM_CLIENT_SECRET."
            : authMethod === "instagram_unified"
              ? "Instagram Unified Login is not configured. Set INSTAGRAM_CONFIG_ID and the Meta app credentials."
              : "Facebook Login for Instagram is not configured. Set META_APP_ID and META_APP_SECRET."
        );
      }
    } else if (!catalog.configured) {
      throw new ApiError(
        422,
        "NOT_SUPPORTED",
        `Provider '${catalog.name}' is not configured. Missing: ${catalog.requiredEnvVars.join(", ")}.`
      );
    }

    const adapter = getProviderAdapter(provider);
    if (!adapter) {
      throw new ApiError(
        422,
        "NOT_SUPPORTED",
        `Provider adapter for '${provider}' is not enabled yet.`
      );
    }

    const clientPlatform = oauthClient(request);
    const state = generateSecureToken(24);
    const codeVerifier = generateSecureToken(32);
    const origin =
      process.env.NEXT_PUBLIC_APP_URL ||
      request.nextUrl.origin ||
      "http://localhost:3000";
    const redirectUri = `${origin}/api/v1/oauth/${provider}/callback`;

    await db.insert(oauthStates).values({
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      providerKey: provider,
      authMethod,
      state,
      codeVerifier,
      redirectUri,
      clientPlatform,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });

    let authUrl;
    try {
      authUrl = await adapter.beginOAuth({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        state,
        redirectUri,
        codeVerifier,
        authMethod,
      });
    } catch (err) {
      if (err instanceof ProviderOAuthError) {
        throw new ApiError(422, "NOT_SUPPORTED", err.safeMessage);
      }
      throw err;
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "social_account.oauth_started",
      metadata: { clientPlatform },
      resourceType: "social_provider",
      resourceId: provider,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess(
      {
        provider,
        authorizationUrl: authUrl.url,
        clientPlatform,
        state: authUrl.state,
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
