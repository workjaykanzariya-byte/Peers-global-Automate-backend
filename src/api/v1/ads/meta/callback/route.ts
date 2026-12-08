import { and, eq, gt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { metaAdsConnections, oauthStates } from "@/db/schema";
import { ApiError, createRequestId } from "@/lib/api/response";
import { requireAuth, requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";
import { encryptSecret } from "@/lib/security/crypto";
import { exchangeMetaAdsCode, META_ADS_OAUTH } from "@/lib/ads/meta";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  const returnUrl = new URL("/ads", process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin);
  try {
    const db = await getDb();
    const session = await requireAuth(request, db);
    const state = request.nextUrl.searchParams.get("state") ?? "";
    const code = request.nextUrl.searchParams.get("code");

    const stateFilter = and(
      eq(oauthStates.state, state),
      eq(oauthStates.userId, session.userId),
      eq(oauthStates.providerKey, META_ADS_OAUTH),
      gt(oauthStates.expiresAt, new Date())
    );
    const [pending] = await db.select().from(oauthStates).where(stateFilter);
    if (!pending) throw new ApiError(400, "VALIDATION_ERROR", "Invalid or expired Meta authorization state.");
    const headers = new Headers(request.headers);
    headers.set("X-Workspace-Id", pending.workspaceId);
    const ctx = await requireWorkspaceContext(new NextRequest(request.url, { headers }), db, "workspace.manage");

    if (!code || request.nextUrl.searchParams.has("error")) {
      await db.delete(oauthStates).where(eq(oauthStates.id, pending.id));
      returnUrl.searchParams.set("meta", "denied");
      return NextResponse.redirect(returnUrl);
    }
    const grant = await exchangeMetaAdsCode(code, pending.redirectUri);
    const encryptedAccessToken = encryptSecret(grant.token);
    await db.transaction(async (tx) => {
      const [consumed] = await tx.delete(oauthStates).where(and(
        eq(oauthStates.id, pending.id), gt(oauthStates.expiresAt, new Date())
      )).returning({ id: oauthStates.id });
      if (!consumed) throw new ApiError(400, "VALIDATION_ERROR", "Meta authorization expired. Try connecting again.");

      await tx.insert(metaAdsConnections).values({
        workspaceId: ctx.workspaceId, encryptedAccessToken, expiresAt: grant.expiresAt,
        canManageCampaigns: grant.canManageCampaigns,
      }).onConflictDoUpdate({
        target: metaAdsConnections.workspaceId,
        set: { encryptedAccessToken, expiresAt: grant.expiresAt, canManageCampaigns: grant.canManageCampaigns },
      });
      await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId, organizationId: ctx.organizationId, actorUserId: ctx.userId,
        action: "ads.meta_connected", resourceType: "workspace", resourceId: ctx.workspaceId, requestId,
      });
    });
    returnUrl.searchParams.set("meta", "connected");
  } catch (error) {
    returnUrl.searchParams.set("meta", error instanceof ApiError && error.status === 403 ? "permission" : "failed");
  }
  return NextResponse.redirect(returnUrl);
}
