import { NextRequest } from "next/server";
import { asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { mediaAssets, posts, postVariants, socialAccounts } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const rows = await db
      .select()
      .from(posts)
      .where(eq(posts.workspaceId, ctx.workspaceId))
      .orderBy(asc(posts.scheduledAt), asc(posts.createdAt));

    const items = await Promise.all(
      rows.map(async (p) => {
        const targetRows = await db
          .select({
            socialAccountId: socialAccounts.id,
            providerKey: socialAccounts.providerKey,
            displayName: socialAccounts.displayName,
            handle: socialAccounts.handle,
            targetStatus: postVariants.targetStatus,
            mediaAssetIds: postVariants.mediaAssetIds,
          })
          .from(postVariants)
          .innerJoin(
            socialAccounts,
            eq(postVariants.socialAccountId, socialAccounts.id)
          )
          .where(eq(postVariants.postId, p.id));

        const targets = await Promise.all(targetRows.map(async (target) => {
          const ids = target.mediaAssetIds ?? [];
          if (!ids.length) return { ...target, mediaItems: [], mediaUrl: null, mediaMimeType: null };
          const assets = await db
            .select({ id: mediaAssets.id, url: mediaAssets.url, mimeType: mediaAssets.mimeType })
            .from(mediaAssets)
            .where(inArray(mediaAssets.id, ids));
          const byId = new Map(assets.map((asset) => [asset.id, asset]));
          const mediaItems = ids.flatMap((mediaId) => {
            const asset = byId.get(mediaId);
            return asset ? [{ url: asset.url, mimeType: asset.mimeType }] : [];
          });
          return { ...target, mediaItems, mediaUrl: mediaItems[0]?.url ?? null, mediaMimeType: mediaItems[0]?.mimeType ?? null };
        }));

        const mediaItems = targets.flatMap((target) => target.mediaItems);
        const mediaUrl = mediaItems[0]?.url ?? null;
        const mediaMimeType = mediaItems[0]?.mimeType ?? null;

        return { ...p, targets, mediaItems, mediaUrl, mediaMimeType };
      })
    );

    return apiSuccess(
      { timezone: ctx.workspaceTimezone, items },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
