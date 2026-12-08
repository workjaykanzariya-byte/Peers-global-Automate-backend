import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const mfaSchema = z.object({
  enabled: z.boolean(),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const auth = await requireAuth(request, db);
    const input = mfaSchema.parse(await request.json());

    await db
      .update(users)
      .set({ mfaEnabled: input.enabled, updatedAt: new Date() })
      .where(eq(users.id, auth.userId));

    await recordAuditEvent(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: input.enabled ? "auth.mfa_enabled" : "auth.mfa_disabled",
      resourceType: "user",
      resourceId: auth.userId,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ mfaEnabled: input.enabled }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
