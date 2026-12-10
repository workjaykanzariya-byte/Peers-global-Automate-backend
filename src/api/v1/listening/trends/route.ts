import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { listeningQueries } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { classifySentiment } from "@/lib/listening/sentiment";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "social.read");

    const queries = await db
      .select()
      .from(listeningQueries)
      .where(eq(listeningQueries.workspaceId, ctx.workspaceId))
      .orderBy(desc(listeningQueries.createdAt))
      .limit(25);

    const topics = queries.map((q) => ({
      id: q.id,
      name: q.name,
      query: q.queryText,
      sentiment: classifySentiment(q.queryText),
      createdAt: q.createdAt,
    }));

    return apiSuccess(
      {
        topics,
        sourceCoverage: ["bluesky_public"],
        dataFreshness: new Date().toISOString(),
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
