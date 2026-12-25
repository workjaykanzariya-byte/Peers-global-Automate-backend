import { NextRequest } from "next/server";
import { and, eq, lte, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  publishJobs,
  posts,
  postVariants,
  socialAccounts,
  mediaAssets,
} from "@/db/schema";
import { publishingToken } from "@/lib/providers/publishing-token";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { getProviderAdapter } from "@/lib/providers/registry";

const MAX_ATTEMPTS = 3;

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const internalToken = process.env.SCHEDULER_INTERNAL_TOKEN;
    const suppliedToken = request.headers.get("x-internal-scheduler-token");
    const scheduledWorkspaceId = request.headers.get("x-workspace-id");
    const internalSchedulerCall = Boolean(
      internalToken && suppliedToken && suppliedToken === internalToken && scheduledWorkspaceId
    );
    const workspaceId = internalSchedulerCall
      ? scheduledWorkspaceId!
      : (await requireWorkspaceContext(request, db, "content.publish")).workspaceId;

    const now = new Date();
    const dueJobs = await db
      .select()
      .from(publishJobs)
      .where(
        and(
          eq(publishJobs.workspaceId, workspaceId),
          eq(publishJobs.status, "PENDING"),
          lte(publishJobs.runAt, now)
        )
      )
      .limit(20);

    const processed: Array<{ jobId: string; status: string }> = [];

    for (const job of dueJobs) {
      const [claimed] = await db
        .update(publishJobs)
        .set({ status: "PROCESSING" })
        .where(
          and(eq(publishJobs.id, job.id), eq(publishJobs.status, "PENDING"))
        )
        .returning({ id: publishJobs.id });
      if (!claimed) continue;

      try {
        const [postRow] = await db
          .select()
          .from(posts)
          .where(eq(posts.id, job.postId))
          .limit(1);
        const [variantRow] = await db
          .select()
          .from(postVariants)
          .where(eq(postVariants.id, job.postVariantId))
          .limit(1);
        const [acctRow] = await db
          .select()
          .from(socialAccounts)
          .where(eq(socialAccounts.id, job.socialAccountId))
          .limit(1);

        if (!postRow || !variantRow || !acctRow) {
          await db
            .update(publishJobs)
            .set({ status: "FAILED", lastError: "Missing referenced record." })
            .where(eq(publishJobs.id, job.id));
          if (variantRow) {
            await db
              .update(postVariants)
              .set({ targetStatus: "FAILED", lastError: "Missing referenced record." })
              .where(eq(postVariants.id, variantRow.id));
          }
          processed.push({ jobId: job.id, status: "FAILED" });
          continue;
        }

        const adapter = getProviderAdapter(acctRow.providerKey);
        if (!adapter || !adapter.publish) {
          await db
            .update(publishJobs)
            .set({
              status: "FAILED",
              attempts: job.attempts + 1,
              lastError: "Provider adapter unavailable.",
            })
            .where(eq(publishJobs.id, job.id));
          processed.push({ jobId: job.id, status: "FAILED" });
          continue;
        }

        const mediaIds = variantRow.mediaAssetIds ?? [];
        const mediaRows =
          mediaIds.length > 0
            ? await db
                .select({ mimeType: mediaAssets.mimeType, url: mediaAssets.url })
                .from(mediaAssets)
                .where(inArray(mediaAssets.id, mediaIds))
            : [];
        const accessToken = await publishingToken(db, acctRow.id, adapter);

        const result = await adapter.publish(
          {
            externalAccountId: acctRow.externalAccountId,
            displayName: acctRow.displayName,
            handle: acctRow.handle,
            accountType: acctRow.accountType,
          },
          {
            text: variantRow.customCopy ?? postRow.sharedCopy,
            mediaMimeTypes: mediaRows.map((m) => m.mimeType),
            workspaceId,
            mediaUrls: mediaRows.map((m) => m.url),
            instagramFormat: variantRow.instagramFormat as "post" | "reel" | "story" | undefined,
            youtubePostType: (variantRow.youtubePostType ?? "video") as "video" | "community",
            accessToken,
          },
          job.idempotencyKey
        );

        if (result.status === "PUBLISHED") {
          await db
            .update(publishJobs)
            .set({
              status: "PUBLISHED",
              attempts: job.attempts + 1,
              completedAt: new Date(),
              lastError: null,
            })
            .where(eq(publishJobs.id, job.id));

          await db
            .update(postVariants)
            .set({
              targetStatus: "PUBLISHED",
              externalPostId: result.externalPostId ?? null,
              lastError: null,
            })
            .where(eq(postVariants.id, variantRow.id));

          await db
            .update(posts)
            .set({ status: "PUBLISHED", updatedAt: new Date() })
            .where(eq(posts.id, postRow.id));

          processed.push({ jobId: job.id, status: "PUBLISHED" });
        } else {
          const nextAttempts = job.attempts + 1;
          const deadLetter = !result.retryable || nextAttempts >= MAX_ATTEMPTS;
          const backoffMs = Math.pow(2, nextAttempts) * 60_000;

          await db
            .update(publishJobs)
            .set({
              status: deadLetter ? "FAILED" : "PENDING",
              attempts: nextAttempts,
              runAt: deadLetter ? job.runAt : new Date(Date.now() + backoffMs),
              lastError: result.errorMessage ?? "Publish error",
            })
            .where(eq(publishJobs.id, job.id));

          if (deadLetter) {
            await db
              .update(postVariants)
              .set({
                targetStatus: "FAILED",
                lastError: result.errorMessage ?? "Publish error",
              })
              .where(eq(postVariants.id, variantRow.id));
            await db
              .update(posts)
              .set({ status: "FAILED", updatedAt: new Date() })
              .where(eq(posts.id, postRow.id));
          }

          processed.push({
            jobId: job.id,
            status: deadLetter ? "FAILED" : "RETRY_SCHEDULED",
          });
        }
      } catch (jobErr) {
        const message = jobErr instanceof Error ? jobErr.message : "Publish worker failed.";
        await db
          .update(publishJobs)
          .set({
            status: "FAILED",
            attempts: job.attempts + 1,
            lastError: message,
          })
          .where(eq(publishJobs.id, job.id));
        await db
          .update(postVariants)
          .set({ targetStatus: "FAILED", lastError: message })
          .where(eq(postVariants.id, job.postVariantId));
        await db
          .update(posts)
          .set({ status: "FAILED", updatedAt: new Date() })
          .where(eq(posts.id, job.postId));
        processed.push({ jobId: job.id, status: "FAILED" });
      }
    }

    return apiSuccess({ processedCount: processed.length, processed }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
