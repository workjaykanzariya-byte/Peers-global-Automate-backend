import { NextRequest } from "next/server";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { advocacyItems } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const createAdvocacySchema = z.object({
  title: z.string().min(2).max(160),
  suggestedCopy: z.string().min(2).max(3000),
  topic: z.string().min(1).max(80).default("company_news"),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const items = await db
      .select()
      .from(advocacyItems)
      .where(eq(advocacyItems.workspaceId, ctx.workspaceId))
      .orderBy(desc(advocacyItems.createdAt));

    return apiSuccess({ items, canCreate: ctx.permissions.has("content.write") }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const input = createAdvocacySchema.parse(await request.json());

    const [item] = await db
      .insert(advocacyItems)
      .values({
        workspaceId: ctx.workspaceId,
        title: input.title,
        suggestedCopy: input.suggestedCopy,
        topic: input.topic,
        createdByUserId: ctx.userId,
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "advocacy.item_created",
      resourceType: "advocacy_item",
      resourceId: item.id,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ item }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
