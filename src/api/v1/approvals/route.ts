import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { approvalRequests, approvalDecisions, posts, users } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const rows = await db
      .select({
        id: approvalRequests.id,
        postId: approvalRequests.postId,
        status: approvalRequests.status,
        contentHash: approvalRequests.contentHash,
        createdAt: approvalRequests.createdAt,
        postTitle: posts.title,
        postSharedCopy: posts.sharedCopy,
        postStatus: posts.status,
        submittedByName: users.name,
      })
      .from(approvalRequests)
      .innerJoin(posts, eq(approvalRequests.postId, posts.id))
      .innerJoin(users, eq(approvalRequests.submittedByUserId, users.id))
      .where(eq(approvalRequests.workspaceId, ctx.workspaceId))
      .orderBy(desc(approvalRequests.createdAt));

    const items = await Promise.all(
      rows.map(async (req) => {
        const decisions = await db
          .select({
            id: approvalDecisions.id,
            decision: approvalDecisions.decision,
            comment: approvalDecisions.comment,
            createdAt: approvalDecisions.createdAt,
            actorName: users.name,
          })
          .from(approvalDecisions)
          .innerJoin(users, eq(approvalDecisions.actorUserId, users.id))
          .where(eq(approvalDecisions.approvalRequestId, req.id))
          .orderBy(desc(approvalDecisions.createdAt));

        return { ...req, decisions };
      })
    );

    return apiSuccess({ items, canDecide: ctx.permissions.has("approvals.decide") }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
