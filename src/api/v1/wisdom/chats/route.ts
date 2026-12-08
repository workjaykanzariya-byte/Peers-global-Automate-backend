import { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { wisdomChats, wisdomMessages } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

const createChatSchema = z.object({
  title: z.string().min(1).max(160),
  initialMessages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1),
        model: z.string().optional(),
      })
    )
    .default([]),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");

    const chats = await db
      .select()
      .from(wisdomChats)
      .where(
        and(
          eq(wisdomChats.workspaceId, ctx.workspaceId),
          eq(wisdomChats.userId, ctx.userId)
        )
      )
      .orderBy(desc(wisdomChats.createdAt))
      .limit(30);

    return apiSuccess({ chats }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const input = createChatSchema.parse(await request.json());

    const [chat] = await db
      .insert(wisdomChats)
      .values({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        title: input.title,
      })
      .returning();

    for (const msg of input.initialMessages) {
      await db.insert(wisdomMessages).values({
        workspaceId: ctx.workspaceId,
        chatId: chat.id,
        role: msg.role,
        content: msg.content,
        model: msg.model ?? null,
      });
    }

    return apiSuccess({ chat }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
