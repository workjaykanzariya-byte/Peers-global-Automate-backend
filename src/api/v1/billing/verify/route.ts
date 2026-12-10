import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { activatePayment, checkSignature, razorpay } from "@/lib/razorpay";

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const ctx = await requireWorkspaceContext(request, await getDb(), "workspace.manage");
    const input = z.object({
      razorpay_order_id: z.string().regex(/^order_[a-zA-Z0-9]+$/),
      razorpay_payment_id: z.string().regex(/^pay_[a-zA-Z0-9]+$/),
      razorpay_signature: z.string(),
    }).parse(await request.json());
    const id = input.razorpay_payment_id;
    checkSignature(input.razorpay_order_id + "|" + id, input.razorpay_signature, process.env.RAZORPAY_KEY_SECRET);
    const payment = await razorpay("payments/" + id);
    if (payment.id !== id || payment.order_id !== input.razorpay_order_id || payment.status !== "captured") {
      throw new ApiError(409, "CONFLICT", "Waiting for payment confirmation. Check Billing before retrying.");
    }
    return apiSuccess(await activatePayment(payment, ctx.workspaceId), requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
