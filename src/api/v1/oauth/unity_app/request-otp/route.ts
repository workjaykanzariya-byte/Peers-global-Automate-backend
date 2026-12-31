import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";

const RequestOtpSchema = z.object({
  email: z.string().email("Valid email is required."),
  providerKey: z.enum(["unity_app", "unity_app_dev"]).optional(),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    await requireWorkspaceContext(request, db);
    const body = await request.json();
    const parsed = RequestOtpSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(422, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid email.");
    }

    const isDev = parsed.data.providerKey === "unity_app_dev";
    const baseUrl = (
      (isDev ? process.env.UNITY_APP_DEV_URL : process.env.UNITY_APP_URL) ||
      (isDev ? "https://dev.peersunity.com" : "https://peersunity.com")
    ).replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/api/v1/auth/request-otp`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "ngrok-skip-browser-warning": "true",
      },
      body: JSON.stringify({ email: parsed.data.email }),
    });

    const data = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) {
      throw new ApiError(res.status, "VALIDATION_ERROR", data.message || `Failed to send OTP (${res.status}).`);
    }

    return apiSuccess({ sent: true, message: data.message || "OTP sent to your email." }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
