import { NextRequest } from "next/server";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { webhookEndpoints } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const createWebhookSchema = z.object({
  url: z.string().url(),
  events: z.array(z.string().min(1)).min(1),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.read");

    const endpoints = await db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.workspaceId, ctx.workspaceId))
      .orderBy(desc(webhookEndpoints.createdAt));

    return apiSuccess({ endpoints }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    const input = createWebhookSchema.parse(await request.json());

    const [endpoint] = await db
      .insert(webhookEndpoints)
      .values({
        workspaceId: ctx.workspaceId,
        url: input.url,
        events: input.events,
        active: true,
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "webhook.endpoint_created",
      resourceType: "webhook_endpoint",
      resourceId: endpoint.id,
      metadata: { url: endpoint.url, events: endpoint.events },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ endpoint }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
