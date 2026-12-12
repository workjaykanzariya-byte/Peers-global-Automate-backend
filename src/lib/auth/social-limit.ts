import { and, count, eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { socialAccounts, workspaceSubscriptions } from "@/db/schema";
import { ApiError } from "@/lib/api/response";

type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export function socialAccountLimit(workspaceId: string, planLimit = 5): number | null {
  // Exact match only. Never infer a production exemption from local settings.
  if (workspaceId && workspaceId === process.env.UNLIMITED_SOCIAL_WORKSPACE_ID?.trim()) {
    return null;
  }
  if (process.env.NODE_ENV !== "production" && workspaceId &&
      process.env.LOCAL_UNLIMITED_SOCIAL_WORKSPACE === workspaceId) {
    const url = process.env.DATABASE_URL ?? "";
    if (URL.canParse(url) && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) return null;
  }
  return planLimit;
}

export async function lockSocialWorkspace(tx: Transaction, workspaceId: string) {
  await tx.execute(
    (await import("drizzle-orm")).sql`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}), hashtext('social-account-limit'))`
  );
}

export class SocialLimitError extends ApiError {}

export async function checkSocialLimit(tx: Transaction, workspaceId: string, accountId?: string) {
  const [subscription] = await tx.select({ status: workspaceSubscriptions.status,
    maxSocialAccounts: workspaceSubscriptions.maxSocialAccounts,
    trialEndsAt: workspaceSubscriptions.trialEndsAt, paidUntil: workspaceSubscriptions.paidUntil })
    .from(workspaceSubscriptions).where(eq(workspaceSubscriptions.workspaceId, workspaceId));
  const expires = subscription?.status === "trialing" ? subscription.trialEndsAt : subscription?.paidUntil;
  if (expires && expires <= new Date()) {
    throw new ApiError(403, "FORBIDDEN", "Membership ended. Renew it before connecting social accounts.");
  }
  const limit = socialAccountLimit(workspaceId, subscription?.maxSocialAccounts);
  if (limit === null) return;
  const rows = await tx.select({ total: count() }).from(socialAccounts).where(and(
    eq(socialAccounts.workspaceId, workspaceId),
    ...(accountId ? [(await import("drizzle-orm")).sql`${socialAccounts.id} <> ${accountId}`] : []),
  ));
  if (Number(rows[0].total) >= limit) throw new SocialLimitError(409, "CONFLICT",
    `This workspace has reached its social account limit of ${limit}.`);
}
