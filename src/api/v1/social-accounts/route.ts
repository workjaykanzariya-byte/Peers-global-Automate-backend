import { NextRequest } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/db";
import { socialAccounts, accountCapabilities } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { pinterestSandbox } from "@/lib/providers/pinterest";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "social.read");

    const rows = await db
      .select({
        id: socialAccounts.id,
        providerKey: socialAccounts.providerKey,
        externalAccountId: socialAccounts.externalAccountId,
        displayName: socialAccounts.displayName,
        handle: socialAccounts.handle,
        avatarUrl: socialAccounts.avatarUrl,
        accountType: socialAccounts.accountType,
        healthStatus: socialAccounts.healthStatus,
        grantedScopes: socialAccounts.grantedScopes,
        tokenExpiresAt: socialAccounts.tokenExpiresAt,
        createdAt: socialAccounts.createdAt,
        capabilities: {
          canPublish: accountCapabilities.canPublish,
          canSchedule: accountCapabilities.canSchedule,
          canInbox: accountCapabilities.canInbox,
          canAnalytics: accountCapabilities.canAnalytics,
          canListening: accountCapabilities.canListening,
          maxTextLength: accountCapabilities.maxTextLength,
          supportedMediaTypes: accountCapabilities.supportedMediaTypes,
          isSandbox: accountCapabilities.isSandbox,
        },
      })
      .from(socialAccounts)
      .leftJoin(
        accountCapabilities,
        eq(socialAccounts.id, accountCapabilities.socialAccountId)
      )
      .where(and(
        eq(socialAccounts.workspaceId, ctx.workspaceId),
        ne(socialAccounts.healthStatus, "pending_selection")
      ));

    const accounts = rows.filter(row =>
      row.providerKey !== "pinterest" || row.capabilities?.isSandbox === pinterestSandbox
    );
    return apiSuccess({ accounts }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
