import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { approvalRequests, approvalDecisions, posts } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const decideSchema = z.object({
  comment: z.string().max(1000).default(""),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "approvals.decide");

    const body = await request.json().catch(() => ({}));
    const input = decideSchema.parse(body);

    const rows = await db
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.id, id),
          eq(approvalRequests.workspaceId, ctx.workspaceId)
        )
      )
      .limit(1);

    if (rows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Approval request not found.");
    }
    const req = rows[0];
    if (req.status !== "PENDING") {
      throw new ApiError(409, "CONFLICT", "Approval request already decided.");
    }

    await db
      .update(approvalRequests)
      .set({ status: "APPROVED", updatedAt: new Date() })
      .where(eq(approvalRequests.id, id));

    await db
      .update(posts)
      .set({ status: "APPROVED", updatedAt: new Date() })
      .where(eq(posts.id, req.postId));

    const [decision] = await db
      .insert(approvalDecisions)
      .values({
        workspaceId: ctx.workspaceId,
        approvalRequestId: id,
        actorUserId: ctx.userId,
        decision: "APPROVED",
        comment: input.comment,
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "approval.approved",
      resourceType: "approval_request",
      resourceId: id,
      metadata: { postId: req.postId },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ status: "APPROVED", decision }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
