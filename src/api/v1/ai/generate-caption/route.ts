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

    const model = process.env.AI_MODEL || "gemini-3.8-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text: "You are a social media copywriter. Return a concise, ready-to-edit draft caption. Human confirmation is required before publishing.",
            },
          ],
        },
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `Write a ${input.tone} social media caption for ${input.platform} about: ${input.topic}`,
              },
            ],
          },
        ],
        generationConfig: { maxOutputTokens: 250 },
      }),
    });

    if (!res.ok) {
      const providerError = (await res.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      const detail = providerError?.error?.message;
      throw new ApiError(
        502,
        "INTERNAL_ERROR",
        `Gemini returned HTTP ${res.status}${detail ? `: ${detail}` : "."}`
      );
    }

    const aiJson = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const draft = aiJson.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? "")
      .join("")
      .trim();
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
