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
    const passwordHash = await hashPassword(input.newPassword);
    await db.transaction(async (tx) => {
      const [reset] = await tx.update(passwordResets).set({ usedAt: new Date() })
        .where(and(eq(passwordResets.tokenHash, tokenHash), isNull(passwordResets.usedAt),
          gt(passwordResets.expiresAt, new Date()))).returning();
      if (!reset) throw new ApiError(400, "VALIDATION_ERROR", "Invalid or expired password reset token.");
      await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, reset.userId));
      await tx.update(passwordResets).set({ usedAt: new Date() })
        .where(and(eq(passwordResets.userId, reset.userId), isNull(passwordResets.usedAt)));
      await tx.delete(sessions).where(eq(sessions.userId, reset.userId));
      await recordAuditEvent(tx, {
        actorUserId: reset.userId,
        action: "auth.password_reset_completed",
        resourceType: "user",
        resourceId: reset.userId,
        requestId,
        ipAddress: request.headers.get("x-forwarded-for"),
      });
    });

    return apiSuccess({ reset: true }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
