import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { posts, postVariants, publishJobs, socialAccounts } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const scheduleSchema = z.object({
  scheduledAt: z.string().datetime(),
  timezone: z.string().max(64).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: postId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.publish");

    const body = await request.json();
    const input = scheduleSchema.parse(body);
    const runAt = new Date(input.scheduledAt);

    const postRows = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, ctx.workspaceId)))
      .limit(1);

    if (postRows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }

    const [profile] = await db.select({ id: socialAccounts.id }).from(postVariants)
      .innerJoin(socialAccounts, eq(postVariants.socialAccountId, socialAccounts.id))
      .where(and(eq(postVariants.postId, postId), eq(socialAccounts.accountType, "pinterest_profile")))
      .limit(1);
    if (profile) {
      throw new ApiError(422, "VALIDATION_ERROR", "Create a public Pinterest board and reconnect before scheduling.");
    }

    const [community] = await db.select({ id: postVariants.id }).from(postVariants)
      .innerJoin(socialAccounts, eq(postVariants.socialAccountId, socialAccounts.id))
      .where(and(eq(postVariants.postId, postId), eq(socialAccounts.providerKey, "youtube"), eq(postVariants.youtubePostType, "community")))
      .limit(1);
    if (community) throw new ApiError(422, "VALIDATION_ERROR", "YouTube Community posts publish immediately and cannot be scheduled.");

    await db
      .update(posts)
      .set({
        status: "SCHEDULED",
        scheduledAt: runAt,
        timezone: input.timezone || ctx.workspaceTimezone,
        updatedAt: new Date(),
      })
      .where(eq(posts.id, postId));

    const variants = await db
      .select()
      .from(postVariants)
      .where(eq(postVariants.postId, postId));

    for (const v of variants) {
      await db
        .update(postVariants)
        .set({ targetStatus: "SCHEDULED" })
        .where(eq(postVariants.id, v.id));

      await db
        .insert(publishJobs)
        .values({
          workspaceId: ctx.workspaceId,
          postId,
          postVariantId: v.id,
          socialAccountId: v.socialAccountId,
          idempotencyKey: `sched_${postId}_${v.id}`,
          runAt,
          status: "PENDING",
        })
        .onConflictDoUpdate({
          target: publishJobs.idempotencyKey,
          set: { runAt, status: "PENDING" },
        });
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "post.scheduled",
      resourceType: "post",
      resourceId: postId,
      metadata: { scheduledAt: runAt.toISOString() },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess(
      { postId, status: "SCHEDULED", scheduledAt: runAt.toISOString() },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
