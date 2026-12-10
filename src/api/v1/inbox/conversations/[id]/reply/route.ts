import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { conversations, inboxMessages, oauthCredentials } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { decryptSecret } from "@/lib/security/crypto";
import { getProviderAdapter } from "@/lib/providers/registry";
import { recordAuditEvent } from "@/lib/audit";

const replySchema = z.object({
  body: z.string().min(1).max(2000),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "inbox.reply");
    const input = replySchema.parse(await request.json());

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
    const conv = convRows[0];

    const adapter = getProviderAdapter(conv.providerKey);
    if (!adapter || !adapter.sendReply) {
      throw new ApiError(
        422,
        "NOT_SUPPORTED",
        `Provider '${conv.providerKey}' does not have an approved messaging/reply capability.`
      );
    }

    let accessToken: string | undefined;
    if (conv.socialAccountId) {
      const credRows = await db
        .select({ encryptedAccessToken: oauthCredentials.encryptedAccessToken })
        .from(oauthCredentials)
        .where(eq(oauthCredentials.socialAccountId, conv.socialAccountId))
        .limit(1);
      if (credRows.length > 0) {
        accessToken = decryptSecret(credRows[0].encryptedAccessToken);
      }
    }

    const idempotencyKey =
      request.headers.get("idempotency-key") || `reply_${id}_${requestId}`;
    const result = await adapter.sendReply(
      conv.externalThreadId,
      input.body,
      idempotencyKey,
      accessToken
    );

    if (result.status !== "SENT") {
      throw new ApiError(
        422,
        result.status === "NOT_SUPPORTED" ? "NOT_SUPPORTED" : "VALIDATION_ERROR",
        result.errorMessage || "Reply could not be sent by provider."
      );
    }

    const [msg] = await db
      .insert(inboxMessages)
      .values({
        workspaceId: ctx.workspaceId,
        conversationId: id,
        direction: "outbound",
        body: input.body,
        senderName: ctx.name,
        externalMessageId: result.externalMessageId ?? null,
      })
      .returning();

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "inbox.reply_sent",
      resourceType: "conversation",
      resourceId: id,
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ message: msg }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
