import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  posts,
  postVariants,
  socialAccounts,
  accountCapabilities,
  mediaAssets,
  publishJobs,
} from "@/db/schema";
import { publishingToken } from "@/lib/providers/publishing-token";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { getProviderAdapter } from "@/lib/providers/registry";
import { recordAuditEvent } from "@/lib/audit";
import { POST as runPublishWorker } from "@/api/v1/worker/run/route";

async function runBackgroundPublishWorker(
  request: NextRequest,
  retryNumber = 0
): Promise<void> {
  try {
    const response = await runPublishWorker(request);
    if (!response.ok) return;

    const body = await response.json();
    const retryScheduled = body?.data?.processed?.some(
      (job: { status?: string }) => job.status === "RETRY_SCHEDULED"
    );
    if (retryScheduled && retryNumber < 2) {
      const delayMs = 2 ** (retryNumber + 1) * 60_000;
      const timer = setTimeout(() => {
        void runBackgroundPublishWorker(request, retryNumber + 1);
      }, delayMs);
      timer.unref?.();
    }
  } catch (workerErr) {
    console.error("[Publish Worker] Background Reel publish failed:", workerErr);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: postId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.publish");

    const postRows = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, ctx.workspaceId)))
      .limit(1);

    if (postRows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Post not found.");
    }
    const post = postRows[0];

    const body = await request.json().catch(() => ({}));
    const privacyStatus =
      body?.privacyStatus === "public" ? "public" : "private";

    const headerKey =
      request.headers.get("idempotency-key") || `pub_${postId}`;

    const variants = await db
      .select({
        variantId: postVariants.id,
        customCopy: postVariants.customCopy,
        mediaAssetIds: postVariants.mediaAssetIds,
        instagramFormat: postVariants.instagramFormat,
        youtubePostType: postVariants.youtubePostType,
        targetStatus: postVariants.targetStatus,
        externalPostId: postVariants.externalPostId,
        socialAccountId: socialAccounts.id,
        providerKey: socialAccounts.providerKey,
        externalAccountId: socialAccounts.externalAccountId,
        displayName: socialAccounts.displayName,
        handle: socialAccounts.handle,
        accountType: socialAccounts.accountType,
        authMethod: socialAccounts.authMethod,
        canPublish: accountCapabilities.canPublish,
      })
      .from(postVariants)
      .innerJoin(
        socialAccounts,
        eq(postVariants.socialAccountId, socialAccounts.id)
      )
      .leftJoin(
        accountCapabilities,
        eq(socialAccounts.id, accountCapabilities.socialAccountId)
      )
      .where(eq(postVariants.postId, postId));

    const results = [];
    let anyPublished = false;
    let anyFailed = false;
    let anyProcessing = false;
    let queuedInstagramVideo = false;

    for (const v of variants) {
      const targetIdempotencyKey = crypto
        .createHash("sha256")
        .update(`${headerKey}:${v.variantId}`)
        .digest("hex");

      // Idempotency check: if already published or job already completed, return existing result
      const existingJob = await db
        .select()
        .from(publishJobs)
        .where(eq(publishJobs.idempotencyKey, targetIdempotencyKey))
        .limit(1);

      if (existingJob.length > 0 && existingJob[0].status === "PUBLISHED") {
        anyPublished = true;
        results.push({
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          status: "PUBLISHED",
          externalPostId: v.externalPostId,
          idempotentReplay: true,
        });
        continue;
      }
      if (existingJob.length > 0 && ["PENDING", "PROCESSING"].includes(existingJob[0].status)) {
        anyProcessing = true;
        queuedInstagramVideo ||= v.providerKey === "instagram";
        results.push({
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          status: "PROCESSING",
        });
        continue;
      }

      if (!v.canPublish) {
        anyFailed = true;
        await db
          .update(postVariants)
          .set({
            targetStatus: "FAILED",
            lastError: "Account lacks publishing capability.",
          })
          .where(eq(postVariants.id, v.variantId));
        results.push({
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          status: "FAILED",
          error: "Account lacks publishing capability.",
        });
        continue;
      }

      const adapter = getProviderAdapter(v.providerKey);
      if (!adapter || !adapter.publish) {
        anyFailed = true;
        await db
          .update(postVariants)
          .set({
            targetStatus: "FAILED",
            lastError: `Provider '${v.providerKey}' does not support publishing.`,
          })
          .where(eq(postVariants.id, v.variantId));
        results.push({
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          status: "FAILED",
          error: `Provider '${v.providerKey}' does not support publishing.`,
        });
        continue;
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

      // Instagram may take a minute or longer to process a Reel. Queue it and
      // return to the mobile client immediately instead of holding its request
      // open until Meta finishes transcoding.
      if (
        v.providerKey === "instagram" &&
        v.instagramFormat === "reel" &&
        mediaRows.some((media) => media.mimeType.startsWith("video/"))
      ) {
        await db
          .insert(publishJobs)
          .values({
            workspaceId: ctx.workspaceId,
            postId,
            postVariantId: v.variantId,
            socialAccountId: v.socialAccountId,
            idempotencyKey: targetIdempotencyKey,
            runAt: new Date(),
            status: "PENDING",
            attempts: 0,
          })
          .onConflictDoUpdate({
            target: publishJobs.idempotencyKey,
            set: {
              runAt: new Date(),
              status: "PENDING",
              attempts: 0,
              lastError: null,
              completedAt: null,
            },
          });
        await db
          .update(postVariants)
          .set({ targetStatus: "PROCESSING", lastError: null })
          .where(eq(postVariants.id, v.variantId));
        anyProcessing = true;
        queuedInstagramVideo = true;
        results.push({
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          status: "PROCESSING",
        });
        continue;
      }

      const accessToken = await publishingToken(db, v.socialAccountId, adapter);

      const publishResult = await adapter.publish(
        {
          externalAccountId: v.externalAccountId,
          displayName: v.displayName,
          handle: v.handle,
          accountType: v.accountType,
          authMethod: v.authMethod === "instagram_login" || v.authMethod === "facebook_login" || v.authMethod === "instagram_unified" ? v.authMethod : undefined,
        },
        {
          text: v.customCopy ?? post.sharedCopy,
          mediaMimeTypes: mediaRows.map((m) => m.mimeType),
          workspaceId: ctx.workspaceId,
          mediaUrls: mediaRows.map((m) => m.url),
          instagramFormat: v.instagramFormat as "post" | "reel" | "story" | undefined,
          youtubePostType: (v.youtubePostType ?? "video") as "video" | "community",
          accessToken,
          privacyStatus,
        },
        targetIdempotencyKey
      );

      if (publishResult.status === "PUBLISHED") {
        anyPublished = true;
        await db
          .insert(publishJobs)
          .values({
            workspaceId: ctx.workspaceId,
            postId,
            postVariantId: v.variantId,
            socialAccountId: v.socialAccountId,
            idempotencyKey: targetIdempotencyKey,
            runAt: new Date(),
            status: "PUBLISHED",
            attempts: 1,
            completedAt: new Date(),
          })
          .onConflictDoNothing({ target: publishJobs.idempotencyKey });

        await db
          .update(postVariants)
          .set({
            targetStatus: "PUBLISHED",
            externalPostId: publishResult.externalPostId ?? null,
            lastError: null,
          })
          .where(eq(postVariants.id, v.variantId));

        results.push({
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          status: "PUBLISHED",
          externalPostId: publishResult.externalPostId,
        });
      } else {
        anyFailed = true;
        await db
          .insert(publishJobs)
          .values({
            workspaceId: ctx.workspaceId,
            postId,
            postVariantId: v.variantId,
            socialAccountId: v.socialAccountId,
            idempotencyKey: targetIdempotencyKey,
            runAt: new Date(),
            status: "FAILED",
            attempts: 1,
            lastError: publishResult.errorMessage ?? "Publish failed",
          })
          .onConflictDoNothing({ target: publishJobs.idempotencyKey });

        await db
          .update(postVariants)
          .set({
            targetStatus: "FAILED",
            lastError: publishResult.errorMessage ?? "Publish failed",
          })
          .where(eq(postVariants.id, v.variantId));

        results.push({
          variantId: v.variantId,
          socialAccountId: v.socialAccountId,
          status: "FAILED",
          error: publishResult.errorMessage,
        });
      }
    }

    const finalPostStatus = anyProcessing
      ? "PROCESSING"
      : anyPublished && !anyFailed
      ? "PUBLISHED"
      : anyPublished
      ? "PARTIAL_FAILED"
      : "FAILED";

    await db
      .update(posts)
      .set({ status: finalPostStatus, updatedAt: new Date() })
      .where(eq(posts.id, postId));

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "post.publish_attempted",
      resourceType: "post",
      resourceId: postId,
      metadata: { finalPostStatus, targetCount: results.length },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    if (queuedInstagramVideo) {
      const workerRequest = new NextRequest(
        new URL("/api/v1/worker/run", request.url),
        {
          method: "POST",
          headers: {
            cookie: request.headers.get("cookie") ?? "",
            "x-workspace-id": ctx.workspaceId,
          },
        }
      );
      setTimeout(() => {
        void runBackgroundPublishWorker(workerRequest);
      }, 0);
    }

    return apiSuccess(
      { postId, status: finalPostStatus, results },
      requestId,
      anyProcessing ? 202 : 200
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
