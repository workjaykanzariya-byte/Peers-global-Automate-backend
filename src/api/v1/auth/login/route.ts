import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users, workspaceMembers } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { verifyPassword } from "@/lib/security/crypto";
import { createSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const body = await request.json();
    const input = loginSchema.parse(body);
    const normalizedEmail = input.email.trim().toLowerCase();

    const db = await getDb();
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (rows.length === 0) {
      throw new ApiError(401, "UNAUTHORIZED", "Invalid email or password.");
    }

    const user = rows[0];
    const valid = await verifyPassword(input.password, user.passwordHash);
    if (!valid) {
      await recordAuditEvent(db, {
        actorUserId: user.id,
        action: "auth.login_failed",
        resourceType: "user",
        resourceId: user.id,
        metadata: { reason: "invalid_password" },
        requestId,
        ipAddress: request.headers.get("x-forwarded-for"),
      });
      throw new ApiError(401, "UNAUTHORIZED", "Invalid email or password.");
    }

    const memberships = await db
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.userId, user.id), eq(workspaceMembers.status, "active")))
      .limit(1);

    const defaultWorkspaceId = memberships[0]?.workspaceId ?? null;
    const { token, expiresAt } = await createSession(
      db,
      user.id,
      defaultWorkspaceId
    );

    await recordAuditEvent(db, {
      workspaceId: defaultWorkspaceId,
      actorUserId: user.id,
      action: "auth.login",
      resourceType: "user",
      resourceId: user.id,
      metadata: { email: user.email },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    const response = apiSuccess(
      {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          emailVerified: user.emailVerified,
        },
        activeWorkspaceId: defaultWorkspaceId,
        accessToken: token,
        expiresAt: expiresAt.toISOString(),
      },
      requestId
    );

    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      expires: expiresAt,
    });

    return response;
  } catch (err) {
    return apiError(err, requestId);
  }
}
