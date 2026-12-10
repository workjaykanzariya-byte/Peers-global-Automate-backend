import { NextRequest } from "next/server";
import { and, eq, gte } from "drizzle-orm";
import { getDb } from "@/db";
import { posts } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "analytics.read");

    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const published = await db
      .select({
        updatedAt: posts.updatedAt,
        createdAt: posts.createdAt,
      })
      .from(posts)
      .where(
        and(
          eq(posts.workspaceId, ctx.workspaceId),
          eq(posts.status, "published"),
          gte(posts.createdAt, since)
        )
      );

    const hourCounts = new Map<number, number>();
    for (const row of published) {
      const dt = row.updatedAt ?? row.createdAt;
      if (!dt) continue;
      const hour = dt.getUTCHours();
      hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
    }

    const recommendations = Array.from(hourCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([hourUtc, postCount]) => ({
        hourUtc,
        postCount,
        confidence: published.length >= 10 ? "high" : "low",
      }));

    return apiSuccess(
      {
        recommendations,
        sampleSize: published.length,
        windowDays: 30,
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
