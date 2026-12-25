import { lockSocialWorkspace } from "@/lib/auth/social-limit";
import { NextRequest } from "next/server";
import { oauthReturn } from "@/lib/auth/oauth-return";
import { and, eq, gt } from "drizzle-orm";
import { getDb } from "@/db";
import {
  oauthStates,
  socialAccounts,
  oauthCredentials,
  accountCapabilities,
} from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { encryptSecret } from "@/lib/security/crypto";
import { getProviderAdapter } from "@/lib/providers/registry";
import { ProviderOAuthError } from "@/lib/providers/types";
import { recordAuditEvent } from "@/lib/audit";

export function HEAD() {
  // Express otherwise falls back to GET, which consumes the one-time state.
  return new Response(null, {
    status: 405,
    headers: { Allow: "GET", "Cache-Control": "no-store" },
  });
}

function mapProviderErrorParam(errorParam: string): string {
  const normalized = errorParam.toLowerCase();
  if (normalized === "redirect_uri_mismatch") return "oauth_redirect_mismatch";
  if (normalized === "unauthorized_client" || normalized === "invalid_client") {
    return "oauth_client_error";
  }
  if (
    normalized === "org_internal" ||
    normalized === "admin_policy_enforced" ||
    normalized === "access_blocked"
  ) {
    return "google_consent_blocked";
  }
  return "denied";
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  const requestId = createRequestId();
  let clientPlatform: string | null = null;
  const accept = request.headers.get("accept");
  const acceptsJson = accept?.includes("application/json") && !accept.includes("text/html");
  const redirectBase = process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin;
  let reason = "failed";
  let providerName = "unknown";
  let metaErrorCode: string | undefined;
  let metaErrorSubcode: string | undefined;
  try {
    const { provider } = await context.params;
    providerName = provider;
    const errorParam = request.nextUrl.searchParams.get("error");
    const errorReason = request.nextUrl.searchParams.get("error_reason");
    const errorCode = request.nextUrl.searchParams.get("error_code");
    const code = request.nextUrl.searchParams.get("code");
    const state = request.nextUrl.searchParams.get("state");

    if (!state) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        "Missing required OAuth callback state."
      );
    }

    const db = await getDb();
    const [oauthState] = await db
      .delete(oauthStates)
      .where(
        and(
          eq(oauthStates.state, state),
          eq(oauthStates.providerKey, provider),
          gt(oauthStates.expiresAt, new Date())
        )
      )
      .returning();

    if (!oauthState) {
      reason = "expired";
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "This connection attempt has expired or was already used. Go back to Peers Settings and start a new connection."
      );
    }
    clientPlatform = oauthState.clientPlatform;

    if (errorParam) {
      reason = mapProviderErrorParam(errorParam);
      if (errorCode && /^\d{1,10}$/.test(errorCode)) {
        metaErrorCode = errorCode;
      }
      console.warn("[OAuth Callback] Provider returned error query:", {
        requestId,
        provider,
        errorParam,
        errorReason: errorReason ?? null,
        errorCode: errorCode ?? null,
        mappedReason: reason,
      });
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `Provider authorization returned '${errorParam}'${errorCode ? ` (code ${errorCode})` : ""}.`
      );
    }
    if (!code) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        "Missing required OAuth callback code."
      );
    }

    const adapter = getProviderAdapter(provider);
    if (!adapter) {
      throw new ApiError(422, "NOT_SUPPORTED", "Provider adapter unavailable.");
    }

    let credential;
    let eligible;
    try {
      credential = await adapter.handleOAuthCallback({
        code,
        state,
        redirectUri: oauthState.redirectUri,
        codeVerifier: oauthState.codeVerifier ?? undefined,
        authMethod: oauthState.authMethod === "instagram_unified"
          ? "instagram_unified"
          : oauthState.authMethod === "facebook_login"
            ? "facebook_login"
            : "instagram_login",
      });

      eligible = await adapter.listEligibleAccounts(credential);
    } catch (providerErr) {
      if (providerErr instanceof ProviderOAuthError) {
        reason = providerErr.reason;
        metaErrorCode = providerErr.providerCode;
        metaErrorSubcode = providerErr.providerSubcode;
        throw new ApiError(502, "VALIDATION_ERROR", providerErr.safeMessage);
      }
      if (providerErr instanceof ApiError) {
        reason = providerErr.status >= 500 ? "provider_unavailable" : "validation_error";
        throw providerErr;
      }
      reason = "provider_unavailable";
      const msg = provider === "meta_facebook"
        ? "Facebook could not complete the connection. Check Meta app credentials, redirect URI, token status, and granted Page permissions, then retry."
        : providerErr instanceof Error
          ? providerErr.message
          : "Provider OAuth exchange failed.";
      throw new ApiError(502, "VALIDATION_ERROR", msg);
    }
    if (eligible.length === 0) {
      reason = provider === "youtube" ? "youtube_no_channel" : "no_accounts";
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        provider === "youtube"
          ? "No YouTube channel was found on that Google account."
          : "No eligible accounts returned by provider."
      );
    }

    const { connectedAccounts, skippedCount } = await db.transaction(async (tx) => {
      await lockSocialWorkspace(tx, oauthState.workspaceId);
      const connectedAccounts = [];
      let skippedCount = 0;
      const seenExternalIds = new Set<string>();
      for (const ext of eligible) {
        if (seenExternalIds.has(ext.externalAccountId)) {
          skippedCount++;
          continue;
        }
        seenExternalIds.add(ext.externalAccountId);
        const capabilities = await adapter.getCapabilities(ext);

        const existing = await tx
          .select({ id: socialAccounts.id, healthStatus: socialAccounts.healthStatus })
          .from(socialAccounts)
          .where(
            and(
              eq(socialAccounts.workspaceId, oauthState.workspaceId),
              eq(socialAccounts.providerKey, provider),
              eq(socialAccounts.externalAccountId, ext.externalAccountId)
            )
          )
          .limit(1);

        let accountId: string;
        const needsAccountSelection = (provider === "instagram" && (!existing.length || existing[0].healthStatus === "pending_selection")) || (provider === "meta_facebook" &&
          ext.accountType === "facebook_page" &&
          (!existing.length || existing[0].healthStatus === "pending_selection"));
        // Reuse the profile's workspace slot when its first board becomes available.
        if (!existing.length && provider === "pinterest" && ext.pinterestProfileId) {
          const [profile] = await tx.select({
            id: socialAccounts.id,
            healthStatus: socialAccounts.healthStatus,
          }).from(socialAccounts)
            .where(and(
              eq(socialAccounts.workspaceId, oauthState.workspaceId),
              eq(socialAccounts.providerKey, provider),
              eq(socialAccounts.accountType, "pinterest_profile"),
              eq(socialAccounts.externalAccountId, ext.pinterestProfileId)
            ));
          if (profile) existing.push(profile);
        }
        if (existing.length > 0) {
          accountId = existing[0].id;
          await tx
            .update(socialAccounts)
            .set({
              externalAccountId: ext.externalAccountId,
              accountType: ext.accountType,
              displayName: ext.displayName,
              handle: ext.handle,
              avatarUrl: ext.avatarUrl ?? null,
              authMethod: ext.authMethod ?? oauthState.authMethod ?? null,
              linkedPageId: ext.linkedPageId ?? null,
              pendingExpiresAt: needsAccountSelection ? new Date(Date.now() + 15 * 60 * 1000) : null,
              healthStatus: needsAccountSelection ? "pending_selection" : "connected",
              grantedScopes: credential.grantedScopes,
              tokenExpiresAt: credential.expiresAt ?? null,
              updatedAt: new Date(),
            })
            .where(eq(socialAccounts.id, accountId));
        } else {
          const [inserted] = await tx
            .insert(socialAccounts)
            .values({
              workspaceId: oauthState.workspaceId,
              providerKey: provider,
              externalAccountId: ext.externalAccountId,
              displayName: ext.displayName,
              handle: ext.handle,
              avatarUrl: ext.avatarUrl ?? null,
              accountType: ext.accountType,
              authMethod: ext.authMethod ?? oauthState.authMethod ?? null,
              linkedPageId: ext.linkedPageId ?? null,
              pendingExpiresAt: needsAccountSelection ? new Date(Date.now() + 15 * 60 * 1000) : null,
              healthStatus: needsAccountSelection ? "pending_selection" : "connected",
              grantedScopes: credential.grantedScopes,
              tokenExpiresAt: credential.expiresAt ?? null,
            })
            .returning({ id: socialAccounts.id });
          accountId = inserted.id;
        }

        const encryptedAccessToken = encryptSecret(
          ext.providerAccessToken ?? credential.accessToken
        );
        const encryptedRefreshToken = credential.refreshToken
          ? encryptSecret(credential.refreshToken)
          : null;

        await tx
          .insert(oauthCredentials)
          .values({
            workspaceId: oauthState.workspaceId,
            socialAccountId: accountId,
            encryptedAccessToken,
            encryptedRefreshToken,
            expiresAt: credential.expiresAt ?? null,
          })
          .onConflictDoUpdate({
            target: oauthCredentials.socialAccountId,
            set: {
              encryptedAccessToken,
              encryptedRefreshToken,
              expiresAt: credential.expiresAt ?? null,
              updatedAt: new Date(),
            },
          });

        if (!needsAccountSelection) {
          await tx
            .insert(accountCapabilities)
            .values({
              workspaceId: oauthState.workspaceId,
              socialAccountId: accountId,
              ...capabilities,
            })
            .onConflictDoUpdate({
              target: accountCapabilities.socialAccountId,
              set: capabilities,
            });
        }

        await recordAuditEvent(tx, {
          workspaceId: oauthState.workspaceId,
          actorUserId: oauthState.userId,
          action: needsAccountSelection
            ? "social_account.selection_pending"
            : "social_account.connected",
          resourceType: "social_account",
          resourceId: accountId,
          metadata: {
            provider,
            externalAccountId: ext.externalAccountId,
            isSandbox: capabilities.isSandbox,
            pendingSelection: needsAccountSelection,
          },
          requestId,
          ipAddress: request.headers.get("x-forwarded-for"),
        });

        if (!needsAccountSelection) connectedAccounts.push({
          id: accountId,
          providerKey: provider,
          displayName: ext.displayName,
          handle: ext.handle,
          capabilities,
        });
      }
      return { connectedAccounts, skippedCount };
    });

    console.info("[OAuth Callback] Completed:", {
      requestId,
      provider,
      eligibleCount: eligible.length,
      connectedCount: connectedAccounts.length,
      pendingSelectionCount: eligible.length - connectedAccounts.length,
    });

    if (acceptsJson && clientPlatform !== "android") {
      return apiSuccess({ connectedAccounts, skippedCount }, requestId);
    }

    const extraParams =
      provider === "meta_facebook" &&
      eligible.every((ext) => ext.accountType !== "facebook_page")
        ? { facebook_pages: "0" }
        : undefined;

    return oauthReturn(
      clientPlatform,
      redirectBase,
      undefined,
      skippedCount,
      undefined,
      undefined,
      undefined,
      extraParams
    );
  } catch (err) {
    console.error("[OAuth Callback] Error:", {
      requestId,
      provider: providerName,
      reason,
      errorCode: metaErrorCode ?? null,
      errorSubcode: metaErrorSubcode ?? null,
      message: providerName === "meta_facebook"
        ? (err instanceof ApiError ? err.message : "Facebook OAuth failed.")
        : err instanceof Error ? err.message : "Unknown error",
    });
    const response = apiError(err, requestId);
    response.headers.set("Cache-Control", "no-store");
    if (acceptsJson && clientPlatform !== "android") return response;
    if (err instanceof ApiError && err.message.startsWith("Membership ended")) {
      reason = "membership";
    }
    return oauthReturn(
      clientPlatform,
      redirectBase,
      reason,
      0,
      requestId,
      metaErrorCode,
      metaErrorSubcode
    );
  }
}
