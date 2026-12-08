import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { conversations } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "inbox.read");

    const items = await db
      .select()
      .from(conversations)
      .where(eq(conversations.workspaceId, ctx.workspaceId))
      .orderBy(desc(conversations.lastMessageAt));

    return apiSuccess({ conversations: items }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
