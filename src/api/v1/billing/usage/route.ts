import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  workspaceSubscriptions,
  socialAccounts,
  workspaceMembers,
  posts,
} from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.read");

    const [subRows, accts, members, postRows] = await Promise.all([
      db
        .select()
        .from(workspaceSubscriptions)
        .where(eq(workspaceSubscriptions.workspaceId, ctx.workspaceId))
        .limit(1),
      db
        .select({ id: socialAccounts.id })
        .from(socialAccounts)
        .where(eq(socialAccounts.workspaceId, ctx.workspaceId)),
      db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, ctx.workspaceId)),
      db
        .select({ id: posts.id })
        .from(posts)
        .where(eq(posts.workspaceId, ctx.workspaceId)),
    ]);

    const subscription = subRows[0] ?? {
      planKey: "starter",
      status: "active",
      maxSocialAccounts: 5,
      maxMembers: 3,
    };

    return apiSuccess(
      {
        subscription,
        usage: {
          socialAccounts: accts.length,
          members: members.length,
          posts: postRows.length,
        },
        billingProviderConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
