import { NextResponse } from "next/server";
import { createRequestId, apiSuccess } from "@/lib/api/response";

export async function GET(): Promise<NextResponse> {
  const requestId = createRequestId();
  return apiSuccess({ status: "ok", service: "pulsesocial-os" }, requestId);
}
