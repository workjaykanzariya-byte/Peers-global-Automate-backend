import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { advocacyItems } from "@/db/schema";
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
    const ctx = await requireWorkspaceContext(request, db, "content.write");

    const deleted = await db
      .delete(advocacyItems)
      .where(
        and(
          eq(advocacyItems.id, id),
          eq(advocacyItems.workspaceId, ctx.workspaceId)
        )
      )
      .returning({ id: advocacyItems.id });

    if (deleted.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Advocacy item not found.");
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "advocacy.item_deleted",
      resourceType: "advocacy_item",
      resourceId: id,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ deleted: true, id }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
