import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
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
import { sendInvitationEmail } from "@/lib/invitation-email";
import { generateSecureToken, hashToken } from "@/lib/security/crypto";
import { recordAuditEvent } from "@/lib/audit";
import { ROLE_DEFINITIONS } from "@/db/rbac-seed";

const validRoleKeys = ROLE_DEFINITIONS.map((r) => r.key) as [
  string,
  ...string[],
];

const changeRoleSchema = z.object({ memberId: z.uuid(), roleKey: z.enum(validRoleKeys) });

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
      .where(and(
        eq(invitations.workspaceId, ctx.workspaceId),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, new Date()),
      ));

    return apiSuccess(
      { members: enriched, invitations: ctx.permissions.has("workspace.manage") ? pendingInvites : [] },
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
    if (input.roleKey === "owner" && !ctx.roles.includes("owner")) {
      throw new ApiError(403, "FORBIDDEN", "Only a workspace owner can assign the Owner role.");
    }

    const roleRow = await db
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(eq(roles.key, input.roleKey))
      .limit(1);

    if (roleRow.length === 0) {
      throw new ApiError(422, "VALIDATION_ERROR", "Invalid role key.");
    }

    const rawToken = generateSecureToken(24);
    const invitation = await db.transaction(async (tx) => {
      // Serialize resends so only the latest invitation for this address remains usable.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.workspaceId}), hashtext(${email}))`);
      const [existing] = await tx.select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspaceId), eq(users.email, email)));
      if (existing) throw new ApiError(409, "CONFLICT", "This user already belongs to the workspace.");

      await tx.update(invitations).set({ expiresAt: new Date() }).where(and(
        eq(invitations.workspaceId, ctx.workspaceId),
        eq(invitations.email, email),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, new Date()),
      ));

      const [invite] = await tx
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

      await recordAuditEvent(tx, {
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
      return invite;
    });

    const delivery = await sendInvitationEmail(email, rawToken, invitation.id);
    return apiSuccess({ status: "invited", invitation, delivery, inviteToken: rawToken }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: workspaceId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "roles.manage");
    if (ctx.workspaceId !== workspaceId) {
      throw new ApiError(403, "FORBIDDEN", "Requested workspace does not match authorized tenant context.");
    }
    const { memberId, roleKey } = changeRoleSchema.parse(await request.json());
    if (roleKey === "owner" && !ctx.roles.includes("owner")) {
      throw new ApiError(403, "FORBIDDEN", "Only a workspace owner can assign the Owner role.");
    }

    await db.transaction(async (tx) => {
      const [member] = await tx.select({ id: workspaceMembers.id }).from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.id, memberId)))
        .for("update");
      if (!member) throw new ApiError(404, "NOT_FOUND", "Workspace member not found.");

      const [owner] = await tx.select({ id: roles.id }).from(memberRoleAssignments)
        .innerJoin(roles, eq(roles.id, memberRoleAssignments.roleId))
        .where(and(eq(memberRoleAssignments.workspaceMemberId, memberId), eq(roles.key, "owner")));
      if (owner) throw new ApiError(409, "CONFLICT", "The workspace owner's role cannot be changed here.");

      const [role] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.key, roleKey));
      if (!role) throw new ApiError(422, "VALIDATION_ERROR", "Invalid role key.");
      await tx.delete(memberRoleAssignments).where(eq(memberRoleAssignments.workspaceMemberId, memberId));
      await tx.insert(memberRoleAssignments).values({ workspaceId, workspaceMemberId: memberId, roleId: role.id });
      await recordAuditEvent(tx, {
        workspaceId,
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "workspace.member_role_updated",
        resourceType: "workspace_member",
        resourceId: memberId,
        metadata: { roleKey },
        requestId,
      });
    });
    return apiSuccess({ memberId, roleKey }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = createRequestId();
  try {
    const { id: workspaceId } = await context.params;
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    if (ctx.workspaceId !== workspaceId) {
      throw new ApiError(403, "FORBIDDEN", "Requested workspace does not match authorized tenant context.");
    }
    const input = z.object({
      memberId: z.string().uuid().optional(),
      invitationId: z.string().uuid().optional(),
    }).refine((value) => Boolean(value.memberId) !== Boolean(value.invitationId)).parse(await request.json());

    if (input.memberId) {
      const [target] = await db.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, workspaceId)));
      if (!target) throw new ApiError(404, "NOT_FOUND", "Workspace member not found.");
      if (target.userId === ctx.userId) throw new ApiError(409, "CONFLICT", "You cannot remove yourself from this workspace.");
      const [owner] = await db.select({ id: memberRoleAssignments.id })
        .from(memberRoleAssignments)
        .innerJoin(roles, eq(roles.id, memberRoleAssignments.roleId))
        .where(and(eq(memberRoleAssignments.workspaceMemberId, input.memberId), eq(roles.key, "owner")));
      if (owner) throw new ApiError(409, "CONFLICT", "The workspace owner cannot be removed.");
      const [member] = await db.delete(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, workspaceId)))
        .returning({ id: workspaceMembers.id, userId: workspaceMembers.userId });
      if (!member) throw new ApiError(404, "NOT_FOUND", "Workspace member not found.");
      await recordAuditEvent(db, {
        workspaceId, organizationId: ctx.organizationId, actorUserId: ctx.userId,
        action: "workspace.member_removed", resourceType: "workspace_member",
        resourceId: member.id, requestId,
      });
      return apiSuccess({ removed: true }, requestId);
    }

    const [invite] = await db.delete(invitations)
      .where(and(eq(invitations.id, input.invitationId!), eq(invitations.workspaceId, workspaceId), isNull(invitations.acceptedAt)))
      .returning({ id: invitations.id, email: invitations.email });
    if (!invite) throw new ApiError(404, "NOT_FOUND", "Pending invitation not found.");
    await recordAuditEvent(db, {
      workspaceId, organizationId: ctx.organizationId, actorUserId: ctx.userId,
      action: "workspace.invitation_cancelled", resourceType: "invitation",
      resourceId: invite.id, metadata: { email: invite.email }, requestId,
    });
    return apiSuccess({ cancelled: true }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
