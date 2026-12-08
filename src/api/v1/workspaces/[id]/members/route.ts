import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  users,
  workspaceMembers,
  memberRoleAssignments,
  roles,
  invitations,
} from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { generateSecureToken, hashToken } from "@/lib/security/crypto";
import { recordAuditEvent } from "@/lib/audit";
import { ROLE_DEFINITIONS } from "@/db/rbac-seed";

const validRoleKeys = ROLE_DEFINITIONS.map((r) => r.key) as [
  string,
  ...string[],
];

const addMemberSchema = z.object({
  email: z.string().email(),
  roleKey: z.enum(validRoleKeys),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: targetWorkspaceId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.read");

    if (ctx.workspaceId !== targetWorkspaceId) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Requested workspace does not match authorized tenant context."
      );
    }

    const members = await db
      .select({
        memberId: workspaceMembers.id,
        userId: users.id,
        email: users.email,
        name: users.name,
        status: workspaceMembers.status,
        createdAt: workspaceMembers.createdAt,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, ctx.workspaceId));

    const enriched = await Promise.all(
      members.map(async (m) => {
        const assigned = await db
          .select({ key: roles.key, name: roles.name })
          .from(memberRoleAssignments)
          .innerJoin(roles, eq(memberRoleAssignments.roleId, roles.id))
          .where(eq(memberRoleAssignments.workspaceMemberId, m.memberId));
        return { ...m, roles: assigned };
      })
    );

    const pendingInvites = await db
      .select({
        id: invitations.id,
        email: invitations.email,
        roleKey: invitations.roleKey,
        expiresAt: invitations.expiresAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(eq(invitations.workspaceId, ctx.workspaceId));

    return apiSuccess(
      { members: enriched, invitations: pendingInvites },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: targetWorkspaceId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");

    if (ctx.workspaceId !== targetWorkspaceId) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Requested workspace does not match authorized tenant context."
      );
    }

    const body = await request.json();
    const input = addMemberSchema.parse(body);
    const email = input.email.trim().toLowerCase();

    const roleRow = await db
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(eq(roles.key, input.roleKey))
      .limit(1);

    if (roleRow.length === 0) {
      throw new ApiError(422, "VALIDATION_ERROR", "Invalid role key.");
    }

    const existingUser = await db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existingUser.length > 0) {
      const user = existingUser[0];
      const existingMember = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, ctx.workspaceId),
            eq(workspaceMembers.userId, user.id)
          )
        )
        .limit(1);

      if (existingMember.length > 0) {
        throw new ApiError(
          409,
          "CONFLICT",
          "User is already a member of this workspace."
        );
      }

      const [member] = await db
        .insert(workspaceMembers)
        .values({
          workspaceId: ctx.workspaceId,
          userId: user.id,
          status: "active",
        })
        .returning();

      await db.insert(memberRoleAssignments).values({
        workspaceId: ctx.workspaceId,
        workspaceMemberId: member.id,
        roleId: roleRow[0].id,
      });

      await recordAuditEvent(db, {
        workspaceId: ctx.workspaceId,
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "workspace.member_added",
        resourceType: "workspace_member",
        resourceId: member.id,
        metadata: { email, roleKey: input.roleKey },
        requestId,
        ipAddress: request.headers.get("x-forwarded-for"),
      });

      return apiSuccess(
        { status: "added", memberId: member.id, userId: user.id, roleKey: input.roleKey },
        requestId,
        201
      );
    }

    const rawToken = generateSecureToken(24);
    const [invite] = await db
      .insert(invitations)
      .values({
        workspaceId: ctx.workspaceId,
        email,
        roleKey: input.roleKey,
        tokenHash: hashToken(rawToken),
        invitedByUserId: ctx.userId,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      })
      .returning({
        id: invitations.id,
        email: invitations.email,
        roleKey: invitations.roleKey,
        expiresAt: invitations.expiresAt,
      });

    await recordAuditEvent(db, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: "workspace.member_invited",
      resourceType: "invitation",
      resourceId: invite.id,
      metadata: { email, roleKey: input.roleKey },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ status: "invited", invitation: invite }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
