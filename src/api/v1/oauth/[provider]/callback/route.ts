import { SocialLimitError, checkSocialLimit, lockSocialWorkspace } from "@/lib/auth/social-limit";
import { NextRequest, NextResponse } from "next/server";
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
import { recordAuditEvent } from "@/lib/audit";

export function HEAD() {
  // Express otherwise falls back to GET, which consumes the one-time state.
  return new Response(null, {
    status: 405,
    headers: { Allow: "GET", "Cache-Control": "no-store" },
  });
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
  try {
    const { provider } = await context.params;
    const errorParam = request.nextUrl.searchParams.get("error");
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
      reason = "denied";
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `Provider denied authorization: ${errorParam}`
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
      });

      eligible = await adapter.listEligibleAccounts(credential);
    } catch (providerErr) {
      if (providerErr instanceof ApiError) throw providerErr;
      const msg =
        providerErr instanceof Error
          ? providerErr.message
          : "Provider OAuth exchange failed.";
      throw new ApiError(502, "VALIDATION_ERROR", msg);
    }
    if (eligible.length === 0) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        "No eligible accounts returned by provider."
      );
    }

    const { connectedAccounts, skippedCount } = await db.transaction(async (tx) => {
      await lockSocialWorkspace(tx, oauthState.workspaceId);
      const connectedAccounts = [];
      let limitError: SocialLimitError | undefined;
      let skippedCount = 0;
      for (const ext of eligible) {
        const capabilities = await adapter.getCapabilities(ext);

        const existing = await tx
          .select({ id: socialAccounts.id })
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
        // Reuse the profile's workspace slot when its first board becomes available.
        if (!existing.length && provider === "pinterest" && ext.pinterestProfileId) {
          const [profile] = await tx.select({ id: socialAccounts.id }).from(socialAccounts)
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
              healthStatus: "connected",
              grantedScopes: credential.grantedScopes,
              tokenExpiresAt: credential.expiresAt ?? null,
              updatedAt: new Date(),
            })
            .where(eq(socialAccounts.id, accountId));
        } else {
          // Keep processing reconnects even after all new slots are used.
          if (!limitError) {
            try {
              await checkSocialLimit(tx, oauthState.workspaceId);
            } catch (err) {
              if (!(err instanceof SocialLimitError)) throw err;
              limitError = err;
            }
          }
          if (limitError) {
            skippedCount++;
            continue;
          }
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
              healthStatus: "connected",
              grantedScopes: credential.grantedScopes,
              tokenExpiresAt: credential.expiresAt ?? null,
            })
            .returning({ id: socialAccounts.id });
          accountId = inserted.id;
        }

        const encryptedAccessToken = encryptSecret(credential.accessToken);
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

        await recordAuditEvent(tx, {
          workspaceId: oauthState.workspaceId,
          actorUserId: oauthState.userId,
          action: "social_account.connected",
          resourceType: "social_account",
          resourceId: accountId,
          metadata: {
            provider,
            externalAccountId: ext.externalAccountId,
            isSandbox: capabilities.isSandbox,
          },
          requestId,
          ipAddress: request.headers.get("x-forwarded-for"),
        });

        connectedAccounts.push({
          id: accountId,
          providerKey: provider,
          displayName: ext.displayName,
          handle: ext.handle,
          capabilities,
        });
      }
      if (!connectedAccounts.length && limitError) throw limitError;
      return { connectedAccounts, skippedCount };
    });

    if (acceptsJson) {
      return apiSuccess({ connectedAccounts, skippedCount }, requestId);
    }

    const target = clientPlatform === "android"
      ? new URL("peersautomate://oauth/callback?status=connected")
      : new URL("/settings?connected=1", redirectBase);
    if (skippedCount) target.searchParams.set("skipped", String(skippedCount));
    return NextResponse.redirect(target);
  } catch (err) {
    console.error("[OAuth Callback] Error:", {
      requestId,
      message: err instanceof Error ? err.message : "Unknown error",
    });
    const response = apiError(err, requestId);
    response.headers.set("Cache-Control", "no-store");
    if (clientPlatform === "android") {
      return NextResponse.redirect("peersautomate://oauth/callback?status=error");
    }
    if (acceptsJson) return response;
    if (err instanceof SocialLimitError) {
      reason = "limit";
    } else if (err instanceof ApiError && err.message.startsWith("Membership ended")) {
      reason = "membership";
    }
    const target = new URL("/settings", redirectBase);
    target.searchParams.set("connection_error", reason);
    const redirect = NextResponse.redirect(target, 303);
    redirect.headers.set("Cache-Control", "no-store");
    redirect.headers.set("Referrer-Policy", "no-referrer");
    return redirect;
  }
}
