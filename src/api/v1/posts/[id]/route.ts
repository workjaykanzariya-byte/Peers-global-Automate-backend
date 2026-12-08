import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { posts, postVariants } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const updatePostSchema = z.object({
  title: z.string().max(200).optional(),
  sharedCopy: z.string().max(5000).optional(),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const rows = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, id), eq(posts.workspaceId, ctx.workspaceId)))
      .limit(1);

    if (rows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }

    const variants = await db
      .select()
      .from(postVariants)
      .where(eq(postVariants.postId, id));

    return apiSuccess({ post: rows[0], variants }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const input = updatePostSchema.parse(await request.json());

    const updated = await db
      .update(posts)
      .set({ ...input, updatedAt: new Date() })
      .where(and(eq(posts.id, id), eq(posts.workspaceId, ctx.workspaceId)))
      .returning();

    if (updated.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "post.updated",
      resourceType: "post",
      resourceId: id,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ post: updated[0] }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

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
      .delete(posts)
      .where(and(eq(posts.id, id), eq(posts.workspaceId, ctx.workspaceId)))
      .returning({ id: posts.id });

    if (deleted.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "post.deleted",
      resourceType: "post",
      resourceId: id,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ deleted: true, id }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
