import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { posts, postVariants, socialAccounts, mediaAssets } from "@/db/schema";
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
  variants: z.array(z.object({
    socialAccountId: z.string().uuid(),
    customCopy: z.string().max(5000).optional(),
    mediaAssetIds: z.array(z.string().uuid()).default([]),
    instagramFormat: z.enum(["post", "reel", "story"]).optional(),
    youtubePostType: z.enum(["video", "community"]).optional(),
  })).min(1).optional(),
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
    const [existing] = await db.select().from(posts)
      .where(and(eq(posts.id, id), eq(posts.workspaceId, ctx.workspaceId))).limit(1);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }
    if (existing.status !== "DRAFT" && existing.status !== "FAILED" && existing.status !== "SCHEDULED") {
      throw new ApiError(409, "CONFLICT", "Only drafts, scheduled posts, and fully failed posts can be edited.");
    }
    if (input.variants) {
      const accountIds = input.variants.map((variant) => variant.socialAccountId);
      if (new Set(accountIds).size !== accountIds.length) {
        throw new ApiError(422, "VALIDATION_ERROR", "Select each social account once.");
      }
      const accounts = await db.select({ id: socialAccounts.id, providerKey: socialAccounts.providerKey })
        .from(socialAccounts)
        .where(and(eq(socialAccounts.workspaceId, ctx.workspaceId), inArray(socialAccounts.id, accountIds)));
      if (accounts.length !== accountIds.length) {
        throw new ApiError(422, "VALIDATION_ERROR", "A selected account is unavailable in this workspace.");
      }
      for (const variant of input.variants) {
        if (variant.instagramFormat && accounts.find((account) => account.id === variant.socialAccountId)?.providerKey !== "instagram") {
          throw new ApiError(422, "VALIDATION_ERROR", "Instagram format can only be set for Instagram accounts.");
        }
        if (Object.hasOwn(variant, "youtubePostType") && accounts.find((account) => account.id === variant.socialAccountId)?.providerKey !== "youtube") {
          throw new ApiError(422, "VALIDATION_ERROR", "YouTube post type can only be set for YouTube accounts.");
        }
      }
      const mediaIds = [...new Set(input.variants.flatMap((variant) => variant.mediaAssetIds))];
      if (mediaIds.length > 0) {
        const assets = await db.select({ id: mediaAssets.id }).from(mediaAssets)
          .where(and(eq(mediaAssets.workspaceId, ctx.workspaceId), inArray(mediaAssets.id, mediaIds)));
        if (assets.length !== mediaIds.length) {
          throw new ApiError(422, "VALIDATION_ERROR", "A selected media file is unavailable in this workspace.");
        }
      }
    }

    const updated = await db.transaction(async (transaction) => {
      const [post] = await transaction.update(posts)
        .set({ title: input.title, sharedCopy: input.sharedCopy, status: "DRAFT", updatedAt: new Date() })
        .where(and(eq(posts.id, id), eq(posts.workspaceId, ctx.workspaceId), inArray(posts.status, ["DRAFT", "FAILED", "SCHEDULED"])))
        .returning();
      if (!post) throw new ApiError(409, "CONFLICT", "This draft has already changed status.");
      if (input.variants) {
        await transaction.delete(postVariants).where(and(eq(postVariants.postId, id), eq(postVariants.workspaceId, ctx.workspaceId)));
        await transaction.insert(postVariants).values(input.variants.map((variant) => ({
          workspaceId: ctx.workspaceId,
          postId: id,
          socialAccountId: variant.socialAccountId,
          customCopy: variant.customCopy ?? null,
          mediaAssetIds: variant.mediaAssetIds,
          instagramFormat: variant.instagramFormat ?? null,
          youtubePostType: variant.youtubePostType ?? "video",
          targetStatus: "DRAFT",
        })));
      }
      return post;
    });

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

    return apiSuccess({ post: updated }, requestId);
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
