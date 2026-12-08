import { NextRequest } from "next/server";
import { and, desc, eq, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { auditLogs } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "audit.read");

    const limitParam = Number(request.nextUrl.searchParams.get("limit") || "50");
    const limit = Math.min(Math.max(limitParam, 1), 100);
    const cursor = request.nextUrl.searchParams.get("cursor");

    const conditions = [eq(auditLogs.workspaceId, ctx.workspaceId)];
    if (cursor) {
      conditions.push(lt(auditLogs.createdAt, new Date(cursor)));
    }

    const rows = await db
      .select()
      .from(auditLogs)
      .where(and(...conditions))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore
      ? items[items.length - 1].createdAt.toISOString()
      : null;

    return apiSuccess({ items, nextCursor }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
