import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  posts,
  postVariants,
  socialAccounts,
  accountCapabilities,
  oauthCredentials,
  mediaAssets,
  publishJobs,
} from "@/db/schema";
import { decryptSecret } from "@/lib/security/crypto";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { getProviderAdapter } from "@/lib/providers/registry";
import { recordAuditEvent } from "@/lib/audit";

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
        targetStatus: postVariants.targetStatus,
        externalPostId: postVariants.externalPostId,
        socialAccountId: socialAccounts.id,
        providerKey: socialAccounts.providerKey,
        externalAccountId: socialAccounts.externalAccountId,
        displayName: socialAccounts.displayName,
        handle: socialAccounts.handle,
        accountType: socialAccounts.accountType,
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

      const credRows = await db
        .select({ encryptedAccessToken: oauthCredentials.encryptedAccessToken })
        .from(oauthCredentials)
        .where(eq(oauthCredentials.socialAccountId, v.socialAccountId))
        .limit(1);

      const accessToken = credRows[0]?.encryptedAccessToken
        ? decryptSecret(credRows[0].encryptedAccessToken)
        : undefined;

      const publishResult = await adapter.publish(
        {
          externalAccountId: v.externalAccountId,
          displayName: v.displayName,
          handle: v.handle,
          accountType: v.accountType,
        },
        {
          text: v.customCopy ?? post.sharedCopy,
          mediaMimeTypes: mediaRows.map((m) => m.mimeType),
          mediaUrls: mediaRows.map((m) => m.url),
          instagramFormat: v.instagramFormat as "post" | "reel" | "story" | undefined,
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

    const finalPostStatus = anyPublished && !anyFailed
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

    return apiSuccess({ postId, status: finalPostStatus, results }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
