import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { inboxSavedReplies } from "@/db/schema";
import { apiError, ApiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

const replyFields = z.object({
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(2000),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "inbox.read");
    const replies = await db.select({
      id: inboxSavedReplies.id, title: inboxSavedReplies.title, body: inboxSavedReplies.body,
    }).from(inboxSavedReplies).where(eq(inboxSavedReplies.workspaceId, ctx.workspaceId))
      .orderBy(inboxSavedReplies.title, inboxSavedReplies.id);
    return apiSuccess({ replies, canEdit: ctx.permissions.has("inbox.reply") }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

async function writeReply(request: NextRequest, action: "create" | "update" | "delete") {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "inbox.reply");
    const input = await request.json().catch(() => null);

    if (action === "create") {
      const [reply] = await db.insert(inboxSavedReplies).values({
        ...replyFields.parse(input), workspaceId: ctx.workspaceId,
      }).returning();
      return apiSuccess({ reply }, requestId, 201);
    }

    const { id } = z.object({ id: z.string().uuid() }).parse(input);
    const match = and(eq(inboxSavedReplies.id, id), eq(inboxSavedReplies.workspaceId, ctx.workspaceId));
    const [reply] = action === "update"
      ? await db.update(inboxSavedReplies).set(replyFields.parse(input)).where(match).returning()
      : await db.delete(inboxSavedReplies).where(match).returning({ id: inboxSavedReplies.id });
    if (!reply) throw new ApiError(404, "NOT_FOUND", "Saved reply not found.");
    return apiSuccess(action === "delete" ? { deleted: true } : { reply }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

export function POST(request: NextRequest) { return writeReply(request, "create"); }
export function PATCH(request: NextRequest) { return writeReply(request, "update"); }
export function DELETE(request: NextRequest) { return writeReply(request, "delete"); }
