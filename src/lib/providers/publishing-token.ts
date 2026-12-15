import { eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { accountCapabilities, oauthCredentials, socialAccounts } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import { PinterestAdapter, pinterestSandbox } from "./pinterest";
import { YouTubeAdapter } from "./youtube";
import type { SocialProviderAdapter } from "./types";

export async function publishingToken(db: AppDatabase, accountId: string, adapter: SocialProviderAdapter) {
  if (adapter instanceof PinterestAdapter) {
    const [cap] = await db.select({ sandbox: accountCapabilities.isSandbox })
      .from(accountCapabilities).where(eq(accountCapabilities.socialAccountId, accountId));
    if (cap?.sandbox !== pinterestSandbox) return undefined;
  }
  const condition = eq(oauthCredentials.socialAccountId, accountId);
  const [row] = await db.select().from(oauthCredentials).where(condition);
  if (!row) return undefined;
  const supportsRefresh = adapter instanceof PinterestAdapter || adapter instanceof YouTubeAdapter;
  if (!supportsRefresh || !row.expiresAt || row.expiresAt.getTime() > Date.now() + 60000) {
    return decryptSecret(row.encryptedAccessToken);
  }

  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(oauthCredentials).where(condition).for("update");
    if (!current) return undefined;
    if (!current.expiresAt || current.expiresAt.getTime() > Date.now() + 60000) {
      return decryptSecret(current.encryptedAccessToken);
    }
    if (!current.encryptedRefreshToken) return undefined;
    const next = await adapter.refreshToken(decryptSecret(current.encryptedRefreshToken));
    await tx.update(oauthCredentials).set({
      encryptedAccessToken: encryptSecret(next.accessToken),
      encryptedRefreshToken: next.refreshToken ? encryptSecret(next.refreshToken) : current.encryptedRefreshToken,
      expiresAt: next.expiresAt ?? null,
      updatedAt: new Date(),
    }).where(condition);
    await tx.update(socialAccounts).set({ tokenExpiresAt: next.expiresAt ?? null })
      .where(eq(socialAccounts.id, accountId));
    return next.accessToken;
  });
}
