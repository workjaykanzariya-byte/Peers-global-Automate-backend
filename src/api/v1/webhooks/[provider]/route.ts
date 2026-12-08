import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  webhookEvents,
  socialAccounts,
  conversations,
  inboxMessages,
} from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";

const webhookPayloadSchema = z.object({
  eventId: z.string().min(1),
  externalAccountId: z.string().min(1),
  threadId: z.string().min(1),
  contactName: z.string().min(1),
  contactHandle: z.string().min(1),
  messageId: z.string().min(1),
  body: z.string().min(1),
});

function verifyHmacSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader) return false;
  const expected = `sha256=${crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex")}`;
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  const requestId = createRequestId();
  try {
    const { provider } = await context.params;
    const rawBody = await request.text();

    const signingSecret = process.env.WEBHOOK_SIGNING_SECRET;
    if (!signingSecret) {
      throw new ApiError(
        422,
        "NOT_SUPPORTED",
        "WEBHOOK_SIGNING_SECRET is not configured on the server."
      );
    }

    const sig =
      request.headers.get("x-webhook-signature") ||
      request.headers.get("x-hub-signature-256");
    if (!verifyHmacSignature(rawBody, sig, signingSecret)) {
      throw new ApiError(401, "UNAUTHORIZED", "Invalid webhook signature.");
    }

    const parsed = webhookPayloadSchema.parse(JSON.parse(rawBody));
    const db = await getDb();

    // Deduplicate incoming event by (providerKey, externalEventId)
    const existingEvent = await db
      .select({ id: webhookEvents.id })
      .from(webhookEvents)
      .where(
        and(
          eq(webhookEvents.providerKey, provider),
          eq(webhookEvents.externalEventId, parsed.eventId)
        )
      )
      .limit(1);

    if (existingEvent.length > 0) {
      return apiSuccess(
        { deduplicated: true, eventId: parsed.eventId },
        requestId
      );
    }

    const [storedEvent] = await db
      .insert(webhookEvents)
      .values({
        providerKey: provider,
        externalEventId: parsed.eventId,
        payload: parsed as unknown as Record<string, unknown>,
      })
      .returning();

    const accountRows = await db
      .select()
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.providerKey, provider),
          eq(socialAccounts.externalAccountId, parsed.externalAccountId)
        )
      )
      .limit(1);

    if (accountRows.length === 0) {
      return apiSuccess(
        {
          ingested: true,
          routed: false,
          reason: "No matching connected social account.",
        },
        requestId
      );
    }

    const account = accountRows[0];

    const existingConv = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.workspaceId, account.workspaceId),
          eq(conversations.providerKey, provider),
          eq(conversations.externalThreadId, parsed.threadId)
        )
      )
      .limit(1);

    let conversationId: string;
    if (existingConv.length > 0) {
      conversationId = existingConv[0].id;
      await db
        .update(conversations)
        .set({ lastMessageAt: new Date(), status: "open" })
        .where(eq(conversations.id, conversationId));
    } else {
      const [createdConv] = await db
        .insert(conversations)
        .values({
          workspaceId: account.workspaceId,
          socialAccountId: account.id,
          providerKey: provider,
          externalThreadId: parsed.threadId,
          contactName: parsed.contactName,
          contactHandle: parsed.contactHandle,
          status: "open",
        })
        .returning();
      conversationId = createdConv.id;
    }

    await db.insert(inboxMessages).values({
      workspaceId: account.workspaceId,
      conversationId,
      direction: "inbound",
      body: parsed.body,
      senderName: parsed.contactName,
      externalMessageId: parsed.messageId,
    });

    await db
      .update(webhookEvents)
      .set({ processedAt: new Date() })
      .where(eq(webhookEvents.id, storedEvent.id));

    return apiSuccess(
      { ingested: true, routed: true, conversationId },
      requestId,
      201
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
