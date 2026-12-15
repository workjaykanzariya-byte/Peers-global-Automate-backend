import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { mediaAssets } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "video/mp4",
]);

const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_VIDEO_BYTES = 200 * 1024 * 1024; // 200 MB

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");

    const formData = await request.formData();
    const file = formData.get("file");
    const folder = String(formData.get("folder") || "uploads").slice(0, 80);

    if (!(file instanceof File)) {
      throw new ApiError(422, "VALIDATION_ERROR", "Missing file upload.");
    }

    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        `Unsupported file type: ${file.type}. Allowed: PNG, JPEG, WEBP, GIF, MP4.`
      );
    }

    const maxBytes = file.type === "video/mp4" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    const maxSizeLabel = file.type === "video/mp4" ? "200 MB" : "25 MB";
    if (file.size <= 0 || file.size > maxBytes) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        `File size must be between 1 byte and ${maxSizeLabel}.`
      );
    }

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
    const storedName = `${crypto.randomUUID().slice(0, 8)}_${safeName}`;
    const relDir = path.join("public", "uploads", ctx.workspaceId);
    const absDir = path.join(process.cwd(), relDir);
    await fs.mkdir(absDir, { recursive: true });

    const buffer = Buffer.from(await file.arrayBuffer());
    await fs.writeFile(path.join(absDir, storedName), buffer);

    const publicUrl = `/uploads/${ctx.workspaceId}/${storedName}`;

    const [asset] = await db
      .insert(mediaAssets)
      .values({
        workspaceId: ctx.workspaceId,
        uploadedByUserId: ctx.userId,
        filename: safeName,
        mimeType: file.type,
        sizeBytes: file.size,
        url: publicUrl,
        folder,
        tags: [],
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "media.uploaded",
      resourceType: "media_asset",
      resourceId: asset.id,
      metadata: { filename: asset.filename, sizeBytes: asset.sizeBytes },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ asset }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
