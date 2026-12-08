import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { hashPassword } from "@/lib/security/crypto";
import { createSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(120),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const body = await request.json();
    const input = registerSchema.parse(body);
    const normalizedEmail = input.email.trim().toLowerCase();

    const db = await getDb();
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existing.length > 0) {
      throw new ApiError(
        409,
        "CONFLICT",
        "An account with this email already exists."
      );
    }

    const passwordHash = await hashPassword(input.password);
    const [created] = await db
      .insert(users)
      .values({
        email: normalizedEmail,
        passwordHash,
        name: input.name.trim(),
      })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        emailVerified: users.emailVerified,
        createdAt: users.createdAt,
      });

    const { token, expiresAt } = await createSession(db, created.id, null);

    await recordAuditEvent(db, {
      actorUserId: created.id,
      action: "auth.register",
      resourceType: "user",
      resourceId: created.id,
      metadata: { email: created.email },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    const response = apiSuccess(
      {
        user: created,
        accessToken: token,
        expiresAt: expiresAt.toISOString(),
      },
      requestId,
      201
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
