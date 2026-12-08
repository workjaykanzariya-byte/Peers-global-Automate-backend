import { NextRequest } from "next/server";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { listeningQueries } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const createQuerySchema = z.object({
  name: z.string().min(1).max(120),
  queryText: z.string().min(1).max(300),
  sourceKey: z.string().min(1).max(64).default("authorized_public_feeds"),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "analytics.read");

    const queries = await db
      .select()
      .from(listeningQueries)
      .where(eq(listeningQueries.workspaceId, ctx.workspaceId))
      .orderBy(desc(listeningQueries.createdAt));

    return apiSuccess({ queries }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const input = createQuerySchema.parse(await request.json());

    const [query] = await db
      .insert(listeningQueries)
      .values({
        workspaceId: ctx.workspaceId,
        name: input.name,
        queryText: input.queryText,
        sourceKey: input.sourceKey,
        createdByUserId: ctx.userId,
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "listening.query_created",
      resourceType: "listening_query",
      resourceId: query.id,
      metadata: { name: query.name, sourceKey: query.sourceKey },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ query }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
