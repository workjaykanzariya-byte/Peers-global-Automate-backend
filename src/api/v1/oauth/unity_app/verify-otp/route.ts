import { lockSocialWorkspace } from "@/lib/auth/social-limit";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  socialAccounts,
  oauthCredentials,
  accountCapabilities,
} from "@/db/schema";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { encryptSecret } from "@/lib/security/crypto";
import { recordAuditEvent } from "@/lib/audit";

const VerifyOtpSchema = z.object({
  email: z.string().email("Valid email is required."),
  otp: z.string().regex(/^\d{4}$/, "OTP must be 4 digits."),
  providerKey: z.enum(["unity_app", "unity_app_dev"]).optional(),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db);
    const body = await request.json();
    const parsed = VerifyOtpSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(422, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid OTP.");
    }

    const providerKey = parsed.data.providerKey ?? "unity_app";
    const isDev = providerKey === "unity_app_dev";
    const baseUrl = (
      (isDev ? process.env.UNITY_APP_DEV_URL : process.env.UNITY_APP_URL) ||
      (isDev ? "https://dev.peersunity.com" : "https://peersunity.com")
    ).replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/api/v1/auth/verify-otp`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "ngrok-skip-browser-warning": "true",
      },
      body: JSON.stringify({
        email: parsed.data.email,
        otp: parsed.data.otp,
      }),
    });

    const json = (await res.json().catch(() => ({}))) as {
      message?: string;
      token?: string;
      access_token?: string;
      user?: { id?: string; name?: string; email?: string; avatar_url?: string };
      data?: {
        token?: string;
        access_token?: string;
        user?: { id?: string; name?: string; email?: string; avatar_url?: string };
      };
    };

    const accessToken =
      json.token || json.access_token || json.data?.token || json.data?.access_token;
    const user = json.user || json.data?.user;

    if (!res.ok || !accessToken) {
      throw new ApiError(
        res.ok ? 422 : res.status,
        "VALIDATION_ERROR",
        json.message || "OTP verification failed."
      );
    }

    const externalAccountId = String(user?.id || parsed.data.email);
    const displayName = user?.name || parsed.data.email;
    const handle = user?.email || parsed.data.email;

    const accountId = await db.transaction(async (tx) => {
      await lockSocialWorkspace(tx, ctx.workspaceId);
      const existing = await tx
        .select({ id: socialAccounts.id })
        .from(socialAccounts)
        .where(
          and(
            eq(socialAccounts.workspaceId, ctx.workspaceId),
            eq(socialAccounts.providerKey, providerKey),
            eq(socialAccounts.externalAccountId, externalAccountId)
          )
        )
        .limit(1);

      let accountId: string;
      if (existing.length > 0) {
        accountId = existing[0].id;
        await tx
          .update(socialAccounts)
          .set({
            displayName,
            handle,
            avatarUrl: user?.avatar_url ?? null,
            updatedAt: new Date(),
          })
          .where(eq(socialAccounts.id, accountId));
      } else {
        const inserted = await tx
          .insert(socialAccounts)
          .values({
            workspaceId: ctx.workspaceId,
            providerKey,
            externalAccountId,
            displayName,
            handle,
            avatarUrl: user?.avatar_url ?? null,
            accountType: "unity_app_user",
          })
          .returning({ id: socialAccounts.id });
        accountId = inserted[0].id;
      }

      const encryptedAccessToken = encryptSecret(accessToken);
      const existingCred = await tx
        .select({ id: oauthCredentials.id })
        .from(oauthCredentials)
        .where(eq(oauthCredentials.socialAccountId, accountId))
        .limit(1);

      if (existingCred.length > 0) {
        await tx
          .update(oauthCredentials)
          .set({
            encryptedAccessToken,
            updatedAt: new Date(),
          })
          .where(eq(oauthCredentials.id, existingCred[0].id));
      } else {
        await tx.insert(oauthCredentials).values({
          workspaceId: ctx.workspaceId,
          socialAccountId: accountId,
          encryptedAccessToken,
        });
      }

      const existingCap = await tx
        .select({ id: accountCapabilities.id })
        .from(accountCapabilities)
        .where(eq(accountCapabilities.socialAccountId, accountId))
        .limit(1);

      if (existingCap.length === 0) {
        await tx.insert(accountCapabilities).values({
          workspaceId: ctx.workspaceId,
          socialAccountId: accountId,
          canPublish: true,
          canSchedule: true,
          canInbox: false,
          canAnalytics: false,
          canListening: false,
          maxTextLength: 5000,
          supportedMediaTypes: ["image/jpeg", "image/png", "video/mp4"],
          isSandbox: false,
        });
      }

      await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.userId,
        action: "social_account.connected",
        resourceType: "social_account",
        resourceId: accountId,
        requestId,
        metadata: { providerKey, handle },
      });
      return accountId;
    });

    return apiSuccess({ accountId, displayName, handle }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
