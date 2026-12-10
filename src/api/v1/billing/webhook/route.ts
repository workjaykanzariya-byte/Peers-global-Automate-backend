import crypto from "node:crypto";
import { activatePayment, checkSignature } from "@/lib/razorpay";
import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { workspaceSubscriptions } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";

const billingWebhookSchema = z.object({
  workspaceId: z.string().uuid(),
  planKey: z.enum(["starter", "team", "enterprise"]),
  status: z.enum(["active", "past_due", "canceled"]),
});

const PLAN_LIMITS: Record<
  "starter" | "team" | "enterprise",
  { maxSocialAccounts: number; maxMembers: number }
> = {
  starter: { maxSocialAccounts: 5, maxMembers: 3 },
  team: { maxSocialAccounts: 25, maxMembers: 15 },
  enterprise: { maxSocialAccounts: 100, maxMembers: 100 },
};

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const signature = request.headers.get("x-razorpay-signature");
    if (signature) {
      const raw = await request.text();
      checkSignature(raw, signature, process.env.RAZORPAY_WEBHOOK_SECRET);
      const event = JSON.parse(raw);
      if (event.event !== "payment.captured" && event.event !== "order.paid") {
        return apiSuccess({ ignored: true }, requestId);
      }
      return apiSuccess(await activatePayment(event.payload?.payment?.entity), requestId);
    }
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) {
      throw new ApiError(
        422,
        "NOT_SUPPORTED",
        "STRIPE_WEBHOOK_SECRET is not configured."
      );
    }

    const rawBody = await request.text();
    const sig = request.headers.get("stripe-signature");
    const expected = crypto
      .createHmac("sha256", secret)
      .update(rawBody)
      .digest("hex");

    if (!sig || sig !== expected) {
      throw new ApiError(401, "UNAUTHORIZED", "Invalid billing webhook signature.");
    }

    const payload = billingWebhookSchema.parse(JSON.parse(rawBody));
    const limits = PLAN_LIMITS[payload.planKey];
    const db = await getDb();

    await db
      .insert(workspaceSubscriptions)
      .values({
        workspaceId: payload.workspaceId,
        planKey: payload.planKey,
        status: payload.status,
        maxSocialAccounts: limits.maxSocialAccounts,
        maxMembers: limits.maxMembers,
      })
      .onConflictDoUpdate({
        target: workspaceSubscriptions.workspaceId,
        set: {
          planKey: payload.planKey,
          status: payload.status,
          maxSocialAccounts: limits.maxSocialAccounts,
          maxMembers: limits.maxMembers,
          updatedAt: new Date(),
        },
      });

    return apiSuccess({ updated: true, planKey: payload.planKey }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
