import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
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

const bulkRowSchema = z.object({
  scheduledAt: z.string().datetime(),
  title: z.string().max(200).default(""),
  copy: z.string().min(1).max(5000),
  socialAccountId: z.string().uuid(),
});

const bulkImportSchema = z.object({
  rows: z.array(bulkRowSchema).min(1).max(100),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.publish");
    const input = bulkImportSchema.parse(await request.json());

    const accountIds = Array.from(
      new Set(input.rows.map((r) => r.socialAccountId))
    );
    const validAccounts = await db
      .select({ id: socialAccounts.id, accountType: socialAccounts.accountType })
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.workspaceId, ctx.workspaceId),
          inArray(socialAccounts.id, accountIds)
        )
      );
    const accountTypes = new Map(validAccounts.map((a) => [a.id, a.accountType]));

    const seenKeys = new Set<string>();
    let createdCount = 0;
    let skippedDuplicates = 0;
    const errors: Array<{ row: number; message: string }> = [];

    for (let i = 0; i < input.rows.length; i++) {
      const row = input.rows[i];
      if (accountTypes.get(row.socialAccountId) === "pinterest_profile") {
        errors.push({ row: i + 1, message: "Create a public Pinterest board and reconnect before scheduling." });
        continue;
      }
      if (!accountTypes.has(row.socialAccountId)) {
        errors.push({
          row: i + 1,
          message: "Social account does not belong to this workspace.",
        });
        continue;
      }

      const dedupeKey = crypto
        .createHash("sha256")
        .update(
          `${ctx.workspaceId}:${row.socialAccountId}:${row.scheduledAt}:${row.copy.trim()}`
        )
        .digest("hex");

      if (seenKeys.has(dedupeKey)) {
        skippedDuplicates++;
        continue;
      }
      seenKeys.add(dedupeKey);

      const existingJob = await db
        .select({ id: publishJobs.id })
        .from(publishJobs)
        .where(eq(publishJobs.idempotencyKey, `bulk_${dedupeKey}`))
        .limit(1);

      if (existingJob.length > 0) {
        skippedDuplicates++;
        continue;
      }

      const runAt = new Date(row.scheduledAt);
      const [post] = await db
        .insert(posts)
        .values({
          workspaceId: ctx.workspaceId,
          authorUserId: ctx.userId,
          title: row.title,
          sharedCopy: row.copy,
          status: "SCHEDULED",
          scheduledAt: runAt,
          timezone: ctx.workspaceTimezone,
        })
        .returning();

      const [variant] = await db
        .insert(postVariants)
        .values({
          workspaceId: ctx.workspaceId,
          postId: post.id,
          socialAccountId: row.socialAccountId,
          targetStatus: "SCHEDULED",
        })
        .returning();

      await db.insert(publishJobs).values({
        workspaceId: ctx.workspaceId,
        postId: post.id,
        postVariantId: variant.id,
        socialAccountId: row.socialAccountId,
        idempotencyKey: `bulk_${dedupeKey}`,
        runAt,
        status: "PENDING",
      });

      createdCount++;
    }

    if (createdCount === 0 && errors.length > 0) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        "All rows failed validation.",
        errors
      );
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "calendar.bulk_imported",
      resourceType: "post",
      metadata: { createdCount, skippedDuplicates, errorCount: errors.length },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess(
      { createdCount, skippedDuplicates, errors },
      requestId,
      201
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
