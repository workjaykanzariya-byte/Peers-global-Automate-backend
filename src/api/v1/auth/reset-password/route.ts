import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { passwordResets, users, sessions } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { hashPassword, hashToken } from "@/lib/security/crypto";
import { recordAuditEvent } from "@/lib/audit";

const resetSchema = z.object({
  token: z.string().min(16),
  newPassword: z.string().min(8).max(128),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const body = await request.json();
    const input = resetSchema.parse(body);

    const db = await getDb();
    const tokenHash = hashToken(input.token);
    const rows = await db
      .select()
      .from(passwordResets)
      .where(
        and(
          eq(passwordResets.tokenHash, tokenHash),
          isNull(passwordResets.usedAt),
          gt(passwordResets.expiresAt, new Date())
        )
      )
      .limit(1);

    if (rows.length === 0) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Invalid or expired password reset token."
      );
    }

    const reset = rows[0];
    const passwordHash = await hashPassword(input.newPassword);

    await db
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, reset.userId));

    await db
      .update(passwordResets)
      .set({ usedAt: new Date() })
      .where(eq(passwordResets.id, reset.id));

    // Revoke all active sessions on password reset
    await db.delete(sessions).where(eq(sessions.userId, reset.userId));

    await recordAuditEvent(db, {
      actorUserId: reset.userId,
      action: "auth.password_reset_completed",
      resourceType: "user",
      resourceId: reset.userId,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ reset: true }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
