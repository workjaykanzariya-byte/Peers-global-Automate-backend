import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const captionSchema = z.object({
  topic: z.string().min(2).max(500),
  tone: z
    .enum(["professional", "casual", "concise", "enthusiastic"])
    .default("professional"),
  platform: z.string().max(64).default("general"),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const input = captionSchema.parse(await request.json());

    const apiKey = process.env.AI_API_KEY;
    if (!apiKey) {
      throw new ApiError(
        422,
        "NOT_SUPPORTED",
        "AI Assistant is not configured. Set AI_API_KEY in server environment variables."
      );
    }

    const endpoint =
      process.env.AI_API_URL || "https://api.openai.com/v1/chat/completions";
    const model = process.env.AI_MODEL || "gpt-4o-mini";

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content:
              "You are a social media copywriter. Return a concise, ready-to-edit draft caption. Human confirmation is required before publishing.",
          },
          {
            role: "user",
            content: `Write a ${input.tone} social media caption for ${input.platform} about: ${input.topic}`,
          },
        ],
        max_tokens: 250,
      }),
    });

    if (!res.ok) {
      throw new ApiError(
        502,
        "INTERNAL_ERROR",
        `AI provider returned HTTP ${res.status}.`
      );
    }

    const aiJson = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const draft = aiJson.choices?.[0]?.message?.content?.trim();
    if (!draft) {
      throw new ApiError(502, "INTERNAL_ERROR", "AI provider returned empty output.");
    }

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "ai.caption_generated",
      resourceType: "ai_request",
      metadata: { model, platform: input.platform, tone: input.tone },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess(
      {
        draft,
        model,
        requiresHumanReview: true,
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
