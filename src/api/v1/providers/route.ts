import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { listProviderCatalog } from "@/lib/providers/registry";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    await requireWorkspaceContext(request, db, "social.read");
    return apiSuccess({ providers: listProviderCatalog() }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
