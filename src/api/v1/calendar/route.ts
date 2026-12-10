import { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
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
          const mediaId = target.mediaAssetIds?.[0];
          if (!mediaId) return { ...target, mediaUrl: null, mediaMimeType: null };
          const [asset] = await db
            .select({ url: mediaAssets.url, mimeType: mediaAssets.mimeType })
            .from(mediaAssets)
            .where(eq(mediaAssets.id, mediaId))
            .limit(1);
          return { ...target, mediaUrl: asset?.url ?? null, mediaMimeType: asset?.mimeType ?? null };
        }));

        const firstMediaId = targets.find(
          (t) => Array.isArray(t.mediaAssetIds) && t.mediaAssetIds.length > 0
        )?.mediaAssetIds?.[0];

        let mediaUrl: string | null = null;
        let mediaMimeType: string | null = null;
        if (firstMediaId) {
          const mediaRows = await db
            .select({ url: mediaAssets.url, mimeType: mediaAssets.mimeType })
            .from(mediaAssets)
            .where(eq(mediaAssets.id, firstMediaId))
            .limit(1);
          mediaUrl = mediaRows[0]?.url ?? null;
          mediaMimeType = mediaRows[0]?.mimeType ?? null;
        }

        return { ...p, targets, mediaUrl, mediaMimeType };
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
