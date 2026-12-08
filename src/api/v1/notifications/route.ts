import { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { notifications } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

const markReadSchema = z.object({
  notificationId: z.string().uuid().optional(),
  markAll: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.read");

    const items = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.workspaceId, ctx.workspaceId),
          eq(notifications.userId, ctx.userId)
        )
      )
      .orderBy(desc(notifications.createdAt))
      .limit(50);

    const unreadCount = items.filter((n) => !n.readAt).length;
    return apiSuccess({ items, unreadCount }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function PATCH(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.read");
    const input = markReadSchema.parse(await request.json());

    if (input.markAll) {
      await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.workspaceId, ctx.workspaceId),
            eq(notifications.userId, ctx.userId)
          )
        );
    } else if (input.notificationId) {
      await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.id, input.notificationId),
            eq(notifications.workspaceId, ctx.workspaceId),
            eq(notifications.userId, ctx.userId)
          )
        );
    }

    return apiSuccess({ updated: true }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
