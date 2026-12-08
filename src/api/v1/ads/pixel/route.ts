import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { workspaces } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const pixelSettings = z.object({
  pixelId: z.string().trim().regex(/^[1-9][0-9]{0,24}$/, "Enter a valid Meta Pixel ID.").nullable(),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.read");
    const [workspace] = await db
      .select({ pixelId: workspaces.metaPixelId })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.workspaceId));

    return apiSuccess({
      pixelId: workspace?.pixelId ?? null,
      canManage: ctx.permissions.has("workspace.manage"),
    }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

export async function PUT(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    const { pixelId } = pixelSettings.parse(await request.json().catch(() => null));

    await db.transaction(async (tx) => {
      await tx.update(workspaces)
        .set({ metaPixelId: pixelId, updatedAt: new Date() })
        .where(eq(workspaces.id, ctx.workspaceId));

      await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: pixelId ? "ads.pixel_saved" : "ads.pixel_removed",
        resourceType: "workspace",
        resourceId: ctx.workspaceId,
        requestId,
      });
    });

    return apiSuccess({ pixelId }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
