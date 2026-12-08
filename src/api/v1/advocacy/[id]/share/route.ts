import { NextRequest } from "next/server";
import { and, eq, sql } from "drizzle-orm";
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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const item = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(advocacyItems)
        .set({ shareCount: sql`${advocacyItems.shareCount} + 1` })
        .where(
          and(
            eq(advocacyItems.id, id),
            eq(advocacyItems.workspaceId, ctx.workspaceId)
          )
        )
        .returning();

      if (!updated) throw new ApiError(404, "NOT_FOUND", "Advocacy item not found.");
      await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "advocacy.item_shared",
        resourceType: "advocacy_item",
        resourceId: id,
        requestId,
        ipAddress: request.headers.get("x-forwarded-for"),
      });
      return updated;
    });

    return apiSuccess({ item }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
