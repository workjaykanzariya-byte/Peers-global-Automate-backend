import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { posts, publishJobs } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const rescheduleSchema = z.object({
  scheduledAt: z.string().datetime(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: postId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.publish");

    const body = await request.json();
    const input = rescheduleSchema.parse(body);
    const nextDate = new Date(input.scheduledAt);

    const existing = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, ctx.workspaceId)))
      .limit(1);

    if (existing.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Calendar item not found.");
    }

    if (existing[0].status === "PUBLISHED") {
      throw new ApiError(
        409,
        "CONFLICT",
        "Published posts cannot be rescheduled."
      );
    }

    await db
      .update(posts)
      .set({
        scheduledAt: nextDate,
        status: "SCHEDULED",
        updatedAt: new Date(),
      })
      .where(eq(posts.id, postId));

    await db
      .update(publishJobs)
      .set({ runAt: nextDate })
      .where(
        and(eq(publishJobs.postId, postId), eq(publishJobs.status, "PENDING"))
      );

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "calendar.rescheduled",
      resourceType: "post",
      resourceId: postId,
      metadata: { scheduledAt: nextDate.toISOString() },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess(
      { id: postId, scheduledAt: nextDate.toISOString(), status: "SCHEDULED" },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
