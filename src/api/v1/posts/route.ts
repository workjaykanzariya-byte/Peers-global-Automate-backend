import { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { posts, postVariants, socialAccounts } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const createPostSchema = z.object({
  title: z.string().max(200).default(""),
  sharedCopy: z.string().max(5000),
  scheduledAt: z.string().datetime().optional(),
  timezone: z.string().max(64).optional(),
  variants: z
    .array(
      z.object({
        socialAccountId: z.string().uuid(),
        customCopy: z.string().max(5000).optional(),
        mediaAssetIds: z.array(z.string().uuid()).default([]),
        instagramFormat: z.enum(["post", "reel", "story"]).optional(),
        youtubePostType: z.enum(["video", "community"]).optional(),
      })
    )
    .min(1),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const postRows = await db
      .select()
      .from(posts)
      .where(eq(posts.workspaceId, ctx.workspaceId))
      .orderBy(desc(posts.createdAt));

    const enriched = await Promise.all(
      postRows.map(async (p) => {
        const variants = await db
          .select({
            id: postVariants.id,
            socialAccountId: postVariants.socialAccountId,
            customCopy: postVariants.customCopy,
            mediaAssetIds: postVariants.mediaAssetIds,
            instagramFormat: postVariants.instagramFormat,
            youtubePostType: postVariants.youtubePostType,
            targetStatus: postVariants.targetStatus,
            externalPostId: postVariants.externalPostId,
            lastError: postVariants.lastError,
            providerKey: socialAccounts.providerKey,
            displayName: socialAccounts.displayName,
            handle: socialAccounts.handle,
          })
          .from(postVariants)
          .innerJoin(
            socialAccounts,
            eq(postVariants.socialAccountId, socialAccounts.id)
          )
          .where(eq(postVariants.postId, p.id));

        return { ...p, variants };
      })
    );

    return apiSuccess({ posts: enriched }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const body = await request.json();
    const input = createPostSchema.parse(body);

    const accountIds = input.variants.map((v) => v.socialAccountId);
    const validAccounts = await db
      .select({ id: socialAccounts.id, providerKey: socialAccounts.providerKey })
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.workspaceId, ctx.workspaceId),
          inArray(socialAccounts.id, accountIds)
        )
      );

    if (validAccounts.length !== new Set(accountIds).size) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        "One or more selected social accounts do not belong to this workspace."
      );
    }
    for (const variant of input.variants) {
      if (variant.instagramFormat && validAccounts.find((account) => account.id === variant.socialAccountId)?.providerKey !== "instagram") {
        throw new ApiError(422, "VALIDATION_ERROR", "Instagram format can only be set for Instagram accounts.");
      }
      if (Object.hasOwn(variant, "youtubePostType") && validAccounts.find((account) => account.id === variant.socialAccountId)?.providerKey !== "youtube") {
        throw new ApiError(422, "VALIDATION_ERROR", "YouTube post type can only be set for YouTube accounts.");
      }
    }

    const [createdPost] = await db
      .insert(posts)
      .values({
        workspaceId: ctx.workspaceId,
        authorUserId: ctx.userId,
        title: input.title,
        sharedCopy: input.sharedCopy,
        status: "DRAFT",
        scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
        timezone: input.timezone || ctx.workspaceTimezone,
      })
      .returning();

    const createdVariants = [];
    for (const v of input.variants) {
      const [variant] = await db
        .insert(postVariants)
        .values({
          workspaceId: ctx.workspaceId,
          postId: createdPost.id,
          socialAccountId: v.socialAccountId,
          customCopy: v.customCopy ?? null,
          mediaAssetIds: v.mediaAssetIds,
          instagramFormat: v.instagramFormat ?? null,
          youtubePostType: v.youtubePostType ?? "video",
          targetStatus: "DRAFT",
        })
        .returning();
      createdVariants.push(variant);
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "post.created",
      resourceType: "post",
      resourceId: createdPost.id,
      metadata: { targetCount: createdVariants.length },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess(
      { post: createdPost, variants: createdVariants },
      requestId,
      201
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
