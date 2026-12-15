import type { AppDatabase } from "@/db";

type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export function socialAccountLimit(_workspaceId: string, _planLimit = 5): number | null {
  // Social-account quotas are disabled for every workspace. Membership access
  // and role checks remain enforced separately by the workspace session.
  return null;
}

export async function lockSocialWorkspace(tx: Transaction, workspaceId: string) {
  await tx.execute(
    (await import("drizzle-orm")).sql`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}), hashtext('social-account-limit'))`
  );
}
