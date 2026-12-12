import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { razorpay } from "@/lib/razorpay";
import { socialAccountLimit } from "@/lib/auth/social-limit";

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    const { planId } = z.object({ planId: z.uuid() }).parse(await request.json());
    const { rows: [plan] } = await db.execute(sql`
      SELECT p.*, (p.price * 100)::bigint AS amount,
        (SELECT count(*) FROM workspace_members WHERE workspace_id = ${ctx.workspaceId}) AS members,
        (SELECT count(*) FROM social_accounts WHERE workspace_id = ${ctx.workspaceId}) AS accounts
      FROM membership_plans p
      WHERE p.id = ${planId} AND lower(p.status) = 'active'
    `);
    if (!plan || plan.currency !== "INR" || Number(plan.amount) < 100 || !plan.duration_days) {
      throw new ApiError(422, "VALIDATION_ERROR", "Choose an active INR plan with a price and duration.");
    }
    const accountLimit = socialAccountLimit(ctx.workspaceId, Number(plan.max_social_accounts));
    if (Number(plan.members) > Number(plan.max_members) ||
        (accountLimit !== null && Number(plan.accounts) > accountLimit)) {
      throw new ApiError(409, "CONFLICT", "This plan is too small for your current workspace usage.");
    }
    const amount = Number(plan.amount);
    const order = await razorpay("orders", { amount, currency: "INR", receipt: randomUUID() });
    if (!/^order_[a-zA-Z0-9]+$/.test(order.id) || order.amount !== amount || order.currency !== "INR") {
      throw new ApiError(502, "INTERNAL_ERROR", "Razorpay returned an invalid order.");
    }
    await db.execute(sql`
      INSERT INTO membership_orders
        (order_id, workspace_id, plan_key, amount, currency, duration_days, max_members, max_social_accounts)
      VALUES (${order.id}, ${ctx.workspaceId}, ${plan.plan_key}, ${amount}, 'INR',
        ${plan.duration_days}, ${plan.max_members}, ${plan.max_social_accounts})
    `);
    return apiSuccess({
      orderId: order.id, key: process.env.RAZORPAY_KEY_ID, amount,
      currency: "INR", plan: plan.plan_key, email: ctx.email,
    }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
