import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { socialAccounts } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "social.manage");

    const deleted = await db
      .delete(socialAccounts)
      .where(
        and(
          eq(socialAccounts.id, id),
          eq(socialAccounts.workspaceId, ctx.workspaceId)
        )
      )
      .returning({ id: socialAccounts.id, providerKey: socialAccounts.providerKey });

    if (deleted.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Social account not found.");
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "social_account.disconnected",
      resourceType: "social_account",
      resourceId: id,
      metadata: { providerKey: deleted[0].providerKey },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ disconnected: true, id }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
