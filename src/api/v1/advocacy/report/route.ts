import { and, count, desc, eq, max } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { auditLogs, users } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "analytics.read");
    const people = await db.select({
      id: auditLogs.actorUserId,
      name: users.name,
      handoffs: count(),
      lastHandoff: max(auditLogs.createdAt),
    }).from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorUserId))
      .where(and(
        eq(auditLogs.workspaceId, ctx.workspaceId),
        eq(auditLogs.action, "advocacy.item_shared"),
        eq(auditLogs.resourceType, "advocacy_item")
      ))
      .groupBy(auditLogs.actorUserId, users.name)
      .orderBy(desc(count()), users.name);
    return apiSuccess({ people }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
