import { and, eq, gt } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { socialAccounts } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "social.manage");
    const accounts = await db
      .select({
        id: socialAccounts.id,
        providerKey: socialAccounts.providerKey,
        externalAccountId: socialAccounts.externalAccountId,
        displayName: socialAccounts.displayName,
        handle: socialAccounts.handle,
        avatarUrl: socialAccounts.avatarUrl,
        accountType: socialAccounts.accountType,
        authMethod: socialAccounts.authMethod,
        linkedPageId: socialAccounts.linkedPageId,
        pendingExpiresAt: socialAccounts.pendingExpiresAt,
      })
      .from(socialAccounts)
      .where(and(
        eq(socialAccounts.workspaceId, ctx.workspaceId),
        eq(socialAccounts.healthStatus, "pending_selection"),
        gt(socialAccounts.pendingExpiresAt, new Date())
      ));
    return apiSuccess({ accounts }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
