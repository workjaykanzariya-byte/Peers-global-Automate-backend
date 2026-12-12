import { checkSocialLimit, lockSocialWorkspace } from "@/lib/auth/social-limit";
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
  const acceptsJson = accept?.includes("application/json");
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
      if (!acceptsJson && accept?.includes("text/html")) {
        return new Response(
          `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connection attempt unavailable</title>
<main>
  <h1>Connection attempt unavailable</h1>
  <p>This connection attempt expired or was already used.</p>
  <p>Close this tab and return to Peers Settings. If the account is still disconnected, start a new connection there.</p>
  <p>Request ID: ${requestId}</p>
</main>
</html>`,
          {
            status: 400,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
            },
          }
        );
      }
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "This connection attempt has expired or was already used. Go back to Peers Settings and start a new connection."
      );
    }
    clientPlatform = oauthState.clientPlatform;

    if (errorParam) {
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

    const connectedAccounts = await db.transaction(async (tx) => {
      await lockSocialWorkspace(tx, oauthState.workspaceId);
      const connectedAccounts = [];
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
          await checkSocialLimit(tx, oauthState.workspaceId);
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
      return connectedAccounts;
    });

    if (acceptsJson) {
      return apiSuccess({ connectedAccounts }, requestId);
    }

    const redirectBase =
      process.env.FRONTEND_URL ||
      process.env.NEXT_PUBLIC_APP_URL ||
      request.nextUrl.origin;
    if (clientPlatform === "android") {
      return NextResponse.redirect("peersautomate://oauth/callback?status=connected");
    }
    return NextResponse.redirect(new URL("/settings?connected=1", redirectBase));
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
    return response;
  }
}
