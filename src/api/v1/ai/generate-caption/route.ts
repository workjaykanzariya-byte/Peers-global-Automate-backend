import { generateCaption } from "@/lib/gemini";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import {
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

    const { draft, model } = await generateCaption(input, requestId);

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
