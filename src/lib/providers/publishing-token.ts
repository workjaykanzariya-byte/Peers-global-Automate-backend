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
  const supportsRefresh = adapter instanceof PinterestAdapter || adapter instanceof YouTubeAdapter || adapter.providerKey === "instagram";
  if (!supportsRefresh || !row.expiresAt || row.expiresAt.getTime() > Date.now() + 60000) {
    return decryptSecret(row.encryptedAccessToken);
  }

  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(oauthCredentials).where(condition).for("update");
    if (!current) return undefined;
    if (!current.expiresAt || current.expiresAt.getTime() > Date.now() + 60000) {
      return decryptSecret(current.encryptedAccessToken);
    }
    const [socialAccount] = await tx.select({ authMethod: socialAccounts.authMethod }).from(socialAccounts).where(eq(socialAccounts.id, accountId));
    if (!current.encryptedRefreshToken && !(adapter.providerKey === "instagram" && (socialAccount?.authMethod === "instagram_login" || socialAccount?.authMethod === "facebook_login"))) return undefined;
    const refreshCredential = current.encryptedRefreshToken ? decryptSecret(current.encryptedRefreshToken) : decryptSecret(current.encryptedAccessToken);
    const next = adapter.providerKey === "instagram"
      ? await (adapter as SocialProviderAdapter & { refreshToken(token: string, method?: string): Promise<import("./types").CredentialResult> }).refreshToken(refreshCredential, socialAccount?.authMethod ?? undefined)
      : await (adapter as PinterestAdapter | YouTubeAdapter).refreshToken(refreshCredential);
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
