import { NextRequest } from "next/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { wisdomChats, wisdomMessages } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

const appendMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1),
  model: z.string().optional(),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const chatRows = await db
      .select()
      .from(wisdomChats)
      .where(
        and(
          eq(wisdomChats.id, id),
          eq(wisdomChats.workspaceId, ctx.workspaceId),
          eq(wisdomChats.userId, ctx.userId)
        )
      )
      .limit(1);

    if (chatRows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    }

    const messages = await db
      .select()
      .from(wisdomMessages)
      .where(eq(wisdomMessages.chatId, id))
      .orderBy(asc(wisdomMessages.createdAt));

    return apiSuccess({ chat: chatRows[0], messages }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const input = appendMessageSchema.parse(await request.json());

    const chatRows = await db
      .select({ id: wisdomChats.id })
      .from(wisdomChats)
      .where(
        and(
          eq(wisdomChats.id, id),
          eq(wisdomChats.workspaceId, ctx.workspaceId),
          eq(wisdomChats.userId, ctx.userId)
        )
      )
      .limit(1);

    if (chatRows.length === 0) {
      throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    }

    const [msg] = await db
      .insert(wisdomMessages)
      .values({
        workspaceId: ctx.workspaceId,
        chatId: id,
        role: input.role,
        content: input.content,
        model: input.model ?? null,
      })
      .returning();

    return apiSuccess({ message: msg }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
