import { and, count, eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { socialAccounts, workspaceSubscriptions } from "@/db/schema";
import { ApiError } from "@/lib/api/response";

type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export async function lockSocialWorkspace(tx: Transaction, workspaceId: string) {
  await tx.execute(
    (await import("drizzle-orm")).sql`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}), hashtext('social-account-limit'))`
  );
}

export async function checkSocialLimit(tx: Transaction, workspaceId: string, accountId?: string) {
  const [subscription] = await tx.select({ status: workspaceSubscriptions.status,
    maxSocialAccounts: workspaceSubscriptions.maxSocialAccounts,
    trialEndsAt: workspaceSubscriptions.trialEndsAt, paidUntil: workspaceSubscriptions.paidUntil })
    .from(workspaceSubscriptions).where(eq(workspaceSubscriptions.workspaceId, workspaceId));
  const expires = subscription?.status === "trialing" ? subscription.trialEndsAt : subscription?.paidUntil;
  if (expires && expires <= new Date()) {
    throw new ApiError(403, "FORBIDDEN", "Membership ended. Renew it before connecting social accounts.");
  }
  const rows = await tx.select({ total: count() }).from(socialAccounts).where(and(
    eq(socialAccounts.workspaceId, workspaceId),
    ...(accountId ? [(await import("drizzle-orm")).sql`${socialAccounts.id} <> ${accountId}`] : []),
  ));
  const limit = subscription?.maxSocialAccounts ?? 5;
  if (Number(rows[0].total) >= limit) throw new ApiError(409, "CONFLICT",
    `This workspace has reached its social account limit of ${limit}.`);
}
