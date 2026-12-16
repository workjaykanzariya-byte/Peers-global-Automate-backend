import { NextRequest } from "next/server";
import { and, eq, ne, sql } from "drizzle-orm";
import { paymentConfigured } from "@/lib/razorpay";
import { getDb } from "@/db";
import {
  workspaceSubscriptions,
  socialAccounts,
  workspaceMembers,
  posts,
} from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { socialAccountLimit } from "@/lib/auth/social-limit";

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
        .where(and(
          eq(socialAccounts.workspaceId, ctx.workspaceId),
          ne(socialAccounts.healthStatus, "pending_selection")
        )),
      db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, ctx.workspaceId)),
      db
        .select({ id: posts.id })
        .from(posts)
        .where(eq(posts.workspaceId, ctx.workspaceId)),
    ]);

    const current = subRows[0];
    const canManage = ctx.permissions.has("workspace.manage");
    const payments = canManage ? (await db.execute(sql`
      SELECT plan_key, amount, currency, payment_id, paid_at, duration_days FROM membership_orders
      WHERE workspace_id = ${ctx.workspaceId} AND paid_at IS NOT NULL ORDER BY paid_at DESC LIMIT 100
    `)).rows : [];
    const subscription = current ?? {
      planKey: "starter",
      status: "active",
      maxSocialAccounts: 5,
      maxMembers: 3,
    };
    if (current?.status === "trialing" && current.trialEndsAt && current.trialEndsAt <= new Date()) {
      subscription.status = "trial_expired";
    } else if (current?.status === "active" && current.paidUntil && current.paidUntil <= new Date()) {
      subscription.status = "expired";
    }

    return apiSuccess(
      {
        subscription: {
          ...subscription,
          maxSocialAccounts: socialAccountLimit(ctx.workspaceId, subscription.maxSocialAccounts),
          maxMembers: null,
        },
        usage: {
          socialAccounts: accts.length,
          members: members.length,
          posts: postRows.length,
        },
        billingProviderConfigured: paymentConfigured(),
        canManage,
        payments,
        workspaceId: ctx.workspaceId,
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
