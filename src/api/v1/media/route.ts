import { NextRequest } from "next/server";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { mediaAssets } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const createMediaSchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(3).max(120),
  sizeBytes: z.number().int().positive().max(100 * 1024 * 1024),
  url: z.string().url(),
  folder: z.string().min(1).max(80).default("general"),
  tags: z.array(z.string().max(40)).default([]),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const items = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.workspaceId, ctx.workspaceId))
      .orderBy(desc(mediaAssets.createdAt));

    return apiSuccess({ items }, requestId);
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
    const input = createMediaSchema.parse(body);

    const [asset] = await db
      .insert(mediaAssets)
      .values({
        workspaceId: ctx.workspaceId,
        uploadedByUserId: ctx.userId,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        url: input.url,
        folder: input.folder,
        tags: input.tags,
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "media.created",
      resourceType: "media_asset",
      resourceId: asset.id,
      metadata: { filename: asset.filename, mimeType: asset.mimeType },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ asset }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
