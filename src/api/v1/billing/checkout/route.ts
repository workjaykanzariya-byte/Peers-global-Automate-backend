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

const checkoutSchema = z.object({
  planKey: z.enum(["starter", "team", "enterprise"]),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    await requireWorkspaceContext(request, db, "workspace.manage");
    const input = checkoutSchema.parse(await request.json());

    if (!process.env.STRIPE_SECRET_KEY) {
      throw new ApiError(
        422,
        "NOT_SUPPORTED",
        "Stripe checkout is not configured. Set STRIPE_SECRET_KEY in environment variables."
      );
    }

    return apiSuccess(
      {
        planKey: input.planKey,
        status: "checkout_ready",
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
