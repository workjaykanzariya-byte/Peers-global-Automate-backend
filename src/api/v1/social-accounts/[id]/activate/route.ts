import { and, eq, gt } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { accountCapabilities, socialAccounts } from "@/db/schema";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";
import { getProviderAdapter } from "@/lib/providers/registry";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "social.manage");
    const [account] = await db
      .select()
      .from(socialAccounts)
      .where(and(
        eq(socialAccounts.id, id),
        eq(socialAccounts.workspaceId, ctx.workspaceId)
      ))
      .limit(1);
    if (!account) throw new ApiError(404, "NOT_FOUND", "Social account not found.");
    if (account.healthStatus === "connected") {
      return apiSuccess({ connected: true, id: account.id }, requestId);
    }
    if (account.healthStatus !== "pending_selection") {
      throw new ApiError(409, "CONFLICT", "This account is not waiting for selection.");
    }

    const adapter = getProviderAdapter(account.providerKey);
    if (!adapter) throw new ApiError(422, "NOT_SUPPORTED", "Provider adapter unavailable.");
    const capabilities = await adapter.getCapabilities({
      externalAccountId: account.externalAccountId,
      displayName: account.displayName,
      handle: account.handle,
      accountType: account.accountType,
    });

    await db.transaction(async (tx) => {
      const [activated] = await tx
        .update(socialAccounts)
        .set({ healthStatus: "connected", pendingExpiresAt: null, updatedAt: new Date() })
        .where(and(
          eq(socialAccounts.id, id),
          eq(socialAccounts.workspaceId, ctx.workspaceId),
          eq(socialAccounts.healthStatus, "pending_selection"),
          gt(socialAccounts.pendingExpiresAt, new Date())
        ))
        .returning({ id: socialAccounts.id });
      if (!activated) throw new ApiError(409, "CONFLICT", "This account was already selected or removed.");

      await tx
        .insert(accountCapabilities)
        .values({ workspaceId: ctx.workspaceId, socialAccountId: id, ...capabilities })
        .onConflictDoUpdate({
          target: accountCapabilities.socialAccountId,
          set: capabilities,
        });
      await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "social_account.connected",
        resourceType: "social_account",
        resourceId: id,
        metadata: { providerKey: account.providerKey, accountType: account.accountType },
        requestId,
        ipAddress: request.headers.get("x-forwarded-for"),
      });
    });
    return apiSuccess({ connected: true, id }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
