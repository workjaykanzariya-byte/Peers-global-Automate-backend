import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { posts, approvalRequests } from "@/db/schema";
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
    const { id: postId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");

    const postRows = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, ctx.workspaceId)))
      .limit(1);

    if (postRows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }
    const post = postRows[0];

    const contentHash = crypto
      .createHash("sha256")
      .update(`${post.title}:${post.sharedCopy}`)
      .digest("hex");

    await db
      .update(posts)
      .set({ status: "PENDING_APPROVAL", updatedAt: new Date() })
      .where(eq(posts.id, postId));

    const [approval] = await db
      .insert(approvalRequests)
      .values({
        workspaceId: ctx.workspaceId,
        postId,
        submittedByUserId: ctx.userId,
        status: "PENDING",
        contentHash,
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "approval.submitted",
      resourceType: "approval_request",
      resourceId: approval.id,
      metadata: { postId, contentHash },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ approval }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
