import { sendPasswordReset } from "@/lib/invitation-email";
import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users, passwordResets } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { generateSecureToken, hashToken } from "@/lib/security/crypto";
import { recordAuditEvent } from "@/lib/audit";

const forgotSchema = z.object({
  email: z.string().email(),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const body = await request.json();
    const input = forgotSchema.parse(body);
    const email = input.email.trim().toLowerCase();

    const db = await getDb();
    const userRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    // Always return 200 to avoid account enumeration
    if (userRows.length > 0) {
      const rawToken = generateSecureToken(32);
      await db.insert(passwordResets).values({
        userId: userRows[0].id,
        tokenHash: hashToken(rawToken),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      });

      const delivery = await sendPasswordReset(email, rawToken, requestId);
      if (delivery !== "sent") {
        console.warn("[Password reset email] Delivery was not completed:", {
          requestId,
          delivery,
        });
      }
      await recordAuditEvent(db, {
        actorUserId: userRows[0].id,
        action: "auth.password_reset_requested",
        resourceType: "user",
        resourceId: userRows[0].id,
        requestId,
        ipAddress: request.headers.get("x-forwarded-for"),
      });
    }

    return apiSuccess(
      {
        message:
          "If an account exists for that email, a password reset link has been issued.",
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
