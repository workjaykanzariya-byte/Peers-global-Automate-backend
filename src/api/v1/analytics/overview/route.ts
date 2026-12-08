import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  socialAccounts,
  posts,
  publishJobs,
  mediaAssets,
  approvalRequests,
  conversations,
} from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "analytics.read");

    const [accts, postRows, jobs, media, approvals, convs] = await Promise.all([
      db
        .select({ id: socialAccounts.id, providerKey: socialAccounts.providerKey })
        .from(socialAccounts)
        .where(eq(socialAccounts.workspaceId, ctx.workspaceId)),
      db
        .select({ id: posts.id, status: posts.status })
        .from(posts)
        .where(eq(posts.workspaceId, ctx.workspaceId)),
      db
        .select({ id: publishJobs.id, status: publishJobs.status })
        .from(publishJobs)
        .where(eq(publishJobs.workspaceId, ctx.workspaceId)),
      db
        .select({ id: mediaAssets.id })
        .from(mediaAssets)
        .where(eq(mediaAssets.workspaceId, ctx.workspaceId)),
      db
        .select({ id: approvalRequests.id, status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.workspaceId, ctx.workspaceId)),
      db
        .select({ id: conversations.id, status: conversations.status })
        .from(conversations)
        .where(eq(conversations.workspaceId, ctx.workspaceId)),
    ]);

    const postsByStatus = postRows.reduce<Record<string, number>>((acc, p) => {
      acc[p.status] = (acc[p.status] ?? 0) + 1;
      return acc;
    }, {});

    const jobsByStatus = jobs.reduce<Record<string, number>>((acc, j) => {
      acc[j.status] = (acc[j.status] ?? 0) + 1;
      return acc;
    }, {});

    return apiSuccess(
      {
        source: "pulsesocial_workspace_db",
        timezone: ctx.workspaceTimezone,
        generatedAt: new Date().toISOString(),
        canExport: ctx.permissions.has("analytics.export"),
        summary: {
          connectedAccounts: accts.length,
          totalPosts: postRows.length,
          scheduledPosts: postsByStatus.SCHEDULED ?? 0,
          publishedPosts: postsByStatus.PUBLISHED ?? 0,
          failedPublishJobs: jobsByStatus.FAILED ?? 0,
          pendingApprovals: approvals.filter((a) => a.status === "PENDING")
            .length,
          openInboxConversations: convs.filter((c) => c.status === "open")
            .length,
          mediaAssets: media.length,
        },
        postsByStatus,
        jobsByStatus,
        knownGaps: [
          "External network impressions, reach, and engagement metrics require approved provider insights scopes and an active analytics sync job.",
        ],
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
