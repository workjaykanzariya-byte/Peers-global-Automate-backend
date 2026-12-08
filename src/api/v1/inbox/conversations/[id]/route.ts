import { NextRequest } from "next/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { conversations, inboxMessages } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const patchConvSchema = z.object({
  status: z.enum(["open", "resolved"]).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  assigneeUserId: z.string().uuid().nullable().optional(),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "inbox.read");

    const convRows = await db
      .select()
      .from(conversations)
      .where(
        and(eq(conversations.id, id), eq(conversations.workspaceId, ctx.workspaceId))
      )
      .limit(1);

    if (convRows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    }

    const messages = await db
      .select()
      .from(inboxMessages)
      .where(eq(inboxMessages.conversationId, id))
      .orderBy(asc(inboxMessages.createdAt));

    return apiSuccess({ conversation: convRows[0], messages }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "inbox.reply");

    const body = await request.json();
    const input = patchConvSchema.parse(body);

    const updated = await db
      .update(conversations)
      .set(input)
      .where(
        and(eq(conversations.id, id), eq(conversations.workspaceId, ctx.workspaceId))
      )
      .returning();

    if (updated.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "inbox.conversation_updated",
      resourceType: "conversation",
      resourceId: id,
      metadata: input,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ conversation: updated[0] }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
