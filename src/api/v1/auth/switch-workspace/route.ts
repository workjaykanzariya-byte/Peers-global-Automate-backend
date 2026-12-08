import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { sessions, workspaceMembers } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const switchSchema = z.object({
  workspaceId: z.string().uuid(),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const auth = await requireAuth(request, db);
    const body = await request.json();
    const { workspaceId } = switchSchema.parse(body);

    const membership = await db
      .select({ id: workspaceMembers.id, status: workspaceMembers.status })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, auth.userId)
        )
      )
      .limit(1);

    if (membership.length === 0 || membership[0].status !== "active") {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "You do not have access to this workspace."
      );
    }

    await db
      .update(sessions)
      .set({ activeWorkspaceId: workspaceId })
      .where(eq(sessions.id, auth.sessionId));

    await recordAuditEvent(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: "workspace.switched",
      resourceType: "workspace",
      resourceId: workspaceId,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ activeWorkspaceId: workspaceId }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
