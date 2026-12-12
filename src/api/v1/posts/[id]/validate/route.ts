import { NextRequest } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  posts,
  postVariants,
  socialAccounts,
  mediaAssets,
} from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { getProviderAdapter } from "@/lib/providers/registry";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: postId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const postRows = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, ctx.workspaceId)))
      .limit(1);

    if (postRows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }
    const post = postRows[0];

    const variants = await db
      .select({
        variantId: postVariants.id,
        customCopy: postVariants.customCopy,
        mediaAssetIds: postVariants.mediaAssetIds,
        instagramFormat: postVariants.instagramFormat,
        socialAccountId: socialAccounts.id,
        providerKey: socialAccounts.providerKey,
        externalAccountId: socialAccounts.externalAccountId,
        displayName: socialAccounts.displayName,
        handle: socialAccounts.handle,
        accountType: socialAccounts.accountType,
      })
      .from(postVariants)
      .innerJoin(
        socialAccounts,
        eq(postVariants.socialAccountId, socialAccounts.id)
      )
      .where(eq(postVariants.postId, postId));

    const results = await Promise.all(
      variants.map(async (v) => {
        const adapter = getProviderAdapter(v.providerKey);
        if (!adapter) {
          return {
            variantId: v.variantId,
            socialAccountId: v.socialAccountId,
            valid: false,
            errors: [`Provider '${v.providerKey}' adapter is not enabled.`],
          };
        }

        const mediaIds = v.mediaAssetIds ?? [];
        const mediaRows =
          mediaIds.length > 0
            ? await db
                .select({ mimeType: mediaAssets.mimeType, url: mediaAssets.url })
                .from(mediaAssets)
                .where(
                  and(
                    eq(mediaAssets.workspaceId, ctx.workspaceId),
                    inArray(mediaAssets.id, mediaIds)
                  )
                )
            : [];

        const text = v.customCopy ?? post.sharedCopy;
        const validation = await adapter.validatePost(
          {
            externalAccountId: v.externalAccountId,
            displayName: v.displayName,
            handle: v.handle,
            accountType: v.accountType,
          },
          {
            text,
            mediaMimeTypes: mediaRows.map((m) => m.mimeType),
            workspaceId: ctx.workspaceId,
            mediaUrls: mediaRows.map((m) => m.url),
            instagramFormat: v.instagramFormat as "post" | "reel" | "story" | undefined,
          }
        );

        return {
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          displayName: v.displayName,
          ...validation,
        };
      })
    );

    const allValid = results.every((r) => r.valid);
    return apiSuccess({ valid: allValid, results }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
