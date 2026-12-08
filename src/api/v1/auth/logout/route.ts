import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import {
  extractSessionToken,
  requireAuth,
  revokeSessionByToken,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const auth = await requireAuth(request, db);
    const token = extractSessionToken(request);

    if (token) {
      await revokeSessionByToken(db, token);
    }

    await recordAuditEvent(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: "auth.logout",
      resourceType: "session",
      resourceId: auth.sessionId,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    const response = apiSuccess({ loggedOut: true }, requestId);
    response.cookies.delete(SESSION_COOKIE_NAME);
    return response;
  } catch (err) {
    return apiError(err, requestId);
  }
}
