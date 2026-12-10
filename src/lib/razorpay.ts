import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { ApiError } from "@/lib/api/response";

export function paymentConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export function checkSignature(body: string, signature: string, secret?: string) {
  if (!secret) throw new ApiError(503, "NOT_SUPPORTED", "Payment verification is unavailable.");
  const expected = createHmac("sha256", secret).update(body).digest();
  if (!/^[a-f0-9]{64}$/i.test(signature) || !timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
    throw new ApiError(401, "UNAUTHORIZED", "Invalid payment signature.");
  }
}

export async function razorpay(path: string, data?: Record<string, unknown>) {
  if (!paymentConfigured()) throw new ApiError(503, "NOT_SUPPORTED", "Online payments are unavailable.");
  const credentials = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1/" + path, {
    method: data ? "POST" : "GET",
    headers: { Authorization: "Basic " + credentials, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new ApiError(502, "INTERNAL_ERROR", "Razorpay could not process this request.");
  return response.json();
}

const capturedPayment = z.object({
  id: z.string().regex(/^pay_[a-zA-Z0-9]+$/),
  order_id: z.string().regex(/^order_[a-zA-Z0-9]+$/),
  amount: z.number().int().positive(),
  currency: z.literal("INR"),
  status: z.literal("captured"),
});

export async function activatePayment(payload: unknown, workspaceId?: string) {
  const payment = capturedPayment.parse(payload);
  const db = await getDb();
  return db.transaction(async (tx) => {
    const { rows: [order] } = await tx.execute(sql`
      SELECT * FROM membership_orders WHERE order_id = ${payment.order_id} FOR UPDATE
    `);
    if (!order || (workspaceId && order.workspace_id !== workspaceId)) {
      throw new ApiError(404, "NOT_FOUND", "Order not found.");
    }
    if (Number(order.amount) !== payment.amount || order.currency !== payment.currency ||
        (order.payment_id && order.payment_id !== payment.id)) {
      throw new ApiError(409, "CONFLICT", "Payment does not match this order.");
    }
    if (order.paid_at) return { activated: true };
    await tx.execute(sql`
      UPDATE membership_orders SET payment_id = ${payment.id}, paid_at = now()
      WHERE order_id = ${payment.order_id}
    `);
    await tx.execute(sql`
      INSERT INTO workspace_subscriptions
        (workspace_id, plan_key, status, max_members, max_social_accounts, paid_until)
      SELECT workspace_id, plan_key, 'active', max_members, max_social_accounts,
        now() + duration_days * interval '1 day'
      FROM membership_orders WHERE order_id = ${payment.order_id}
      ON CONFLICT (workspace_id) DO UPDATE SET
        plan_key = excluded.plan_key, status = 'active', trial_ends_at = NULL,
        max_members = excluded.max_members, max_social_accounts = excluded.max_social_accounts,
        paid_until = GREATEST(now(), workspace_subscriptions.paid_until) + (excluded.paid_until - now()),
        updated_at = now()
    `);
    return { activated: true };
  });
}
