import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { metaAdsConnections, oauthStates } from "@/db/schema";
import { apiError, apiSuccess, ApiError, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";
import { decryptSecret, generateSecureToken } from "@/lib/security/crypto";
import {
  getMetaAdAccounts, getMetaCampaigns, META_ADS_CALLBACK, META_ADS_OAUTH,
  metaAdsAuthorizationUrl, metaAdsConfigured, metaAdsManagementEnabled, setMetaCampaignStatus,
} from "@/lib/ads/meta";
import type { MetaAdsConnection } from "@/lib/ads/types";

const accountId = z.string().regex(/^act_[0-9]{1,32}$/);
const querySchema = z.object({
  account: accountId.optional(),
  after: z.string().min(1).max(4096).optional(),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "analytics.read");
    const query = querySchema.parse({
      account: request.nextUrl.searchParams.get("account") ?? undefined,
      after: request.nextUrl.searchParams.get("after") ?? undefined,
    });
    const [connection] = await db
      .select()
      .from(metaAdsConnections)
      .where(eq(metaAdsConnections.workspaceId, ctx.workspaceId));

    const status = !connection ? "disconnected"
      : connection.expiresAt && connection.expiresAt.getTime() <= Date.now() ? "expired" : "connected";

    if (query.account) {
      if (!connection || status !== "connected") {
        throw new ApiError(422, "NOT_SUPPORTED", "Connect Meta Ads to load campaigns.");
      }
      const page = await getMetaCampaigns(
        decryptSecret(connection.encryptedAccessToken), query.account, query.after
      );
      return apiSuccess({
        ...page,
        canManageCampaigns: metaAdsManagementEnabled() && connection.canManageCampaigns && ctx.permissions.has("workspace.manage"),
      }, requestId);
    }

    const result: MetaAdsConnection = {
      status,
      configured: metaAdsConfigured(),
      canManage: ctx.permissions.has("workspace.manage"),
      accounts: [],
      nextAccountCursor: null,
    };
    if (connection && status === "connected") {
      try {
        Object.assign(result, await getMetaAdAccounts(decryptSecret(connection.encryptedAccessToken), query.after));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.status === 401) result.status = "expired";
        else result.accountError = error.message;
      }
    }
    return apiSuccess(result, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    const origin = process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin;
    const redirectUri = new URL(META_ADS_CALLBACK, origin).href;
    const state = generateSecureToken(32);
    const authorizationUrl = metaAdsAuthorizationUrl(redirectUri, state);
    await db.insert(oauthStates).values({
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      providerKey: META_ADS_OAUTH,
      state,
      redirectUri,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    return apiSuccess({ authorizationUrl }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

export async function DELETE(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    await db.transaction(async (tx) => {
      await tx.delete(oauthStates).where(and(
        eq(oauthStates.workspaceId, ctx.workspaceId), eq(oauthStates.providerKey, META_ADS_OAUTH)
      ));
      const removed = await tx.delete(metaAdsConnections)
        .where(eq(metaAdsConnections.workspaceId, ctx.workspaceId)).returning();
      if (removed.length) await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId, organizationId: ctx.organizationId, actorUserId: ctx.userId,
        action: "ads.meta_disconnected", resourceType: "workspace", resourceId: ctx.workspaceId, requestId,
      });
    });
    return apiSuccess({ disconnected: true }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

const campaignStatusChange = z.object({
  account: accountId,
  campaignId: z.string().regex(/^[0-9]{1,32}$/),
  status: z.enum(["ACTIVE", "PAUSED"]),
});

export async function PATCH(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    const change = campaignStatusChange.parse(await request.json().catch(() => null));
    const [connection] = await db.select().from(metaAdsConnections)
      .where(eq(metaAdsConnections.workspaceId, ctx.workspaceId));
    if (!metaAdsManagementEnabled() || !connection?.canManageCampaigns) {
      throw new ApiError(403, "FORBIDDEN", "Enable Meta Ads management and reconnect with ads_management permission.");
    }
    if (connection.expiresAt && connection.expiresAt.getTime() <= Date.now()) {
      throw new ApiError(401, "UNAUTHORIZED", "Meta authorization expired. Reconnect Meta Ads.");
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId, organizationId: ctx.organizationId, actorUserId: ctx.userId,
      action: "ads.campaign_status_requested", resourceType: "meta_ad_campaign",
      resourceId: change.campaignId, metadata: { accountId: change.account, status: change.status }, requestId,
    });
    const changed = await setMetaCampaignStatus(
      decryptSecret(connection.encryptedAccessToken), change.account, change.campaignId, change.status
    );
    return apiSuccess({ status: change.status, changed }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
