import { NextRequest } from "next/server";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { invitations, users } from "@/db/schema";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { hashToken } from "@/lib/security/crypto";

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const { token } = z.object({ token: z.string().min(1).max(128) }).parse(await request.json());
    const db = await getDb();
    const [invite] = await db.select({ accountId: users.id })
      .from(invitations)
      .leftJoin(users, eq(invitations.email, users.email))
      .where(and(
        eq(invitations.tokenHash, hashToken(token)),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, new Date()),
      ));
    if (!invite) throw new ApiError(404, "NOT_FOUND", "This invitation has expired or was already used.");
    return apiSuccess({ mode: invite.accountId ? "login" : "register" }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
