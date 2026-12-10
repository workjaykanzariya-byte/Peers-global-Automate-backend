import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, gt } from "drizzle-orm";
import { getDb } from "@/db";
import { invitations, roles, sessions } from "@/db/schema";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/session";
import { addWorkspaceMember } from "@/lib/auth/workspace-members";
import { hashToken } from "@/lib/security/crypto";
import { recordAuditEvent } from "@/lib/audit";

const acceptSchema = z.object({ token: z.string().min(1).max(128) });

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const auth = await requireAuth(request, db);
    const { token } = acceptSchema.parse(await request.json());

    const workspaceId = await db.transaction(async (tx) => {
      const [invite] = await tx.select().from(invitations).where(and(
        eq(invitations.tokenHash, hashToken(token)),
        gt(invitations.expiresAt, new Date()),
      )).for("update");
      if (!invite || invite.acceptedAt) {
        throw new ApiError(404, "NOT_FOUND", "This invitation has expired or was already used.");
      }
      if (invite.email !== auth.email.toLowerCase()) {
        throw new ApiError(403, "FORBIDDEN", "Sign in with the email address that received the invitation.");
      }
      const [role] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.key, invite.roleKey));
      if (!role) throw new ApiError(409, "CONFLICT", "The role assigned to this invitation is unavailable.");

      const member = await addWorkspaceMember(tx, invite.workspaceId, auth.userId, role.id);
      await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, invite.id));
      await tx.update(sessions).set({ activeWorkspaceId: invite.workspaceId }).where(eq(sessions.id, auth.sessionId));
      await recordAuditEvent(tx, {
        workspaceId: invite.workspaceId,
        actorUserId: auth.userId,
        action: "workspace.invitation_accepted",
        resourceType: "workspace_member",
        resourceId: member.id,
        requestId,
      });
      return invite.workspaceId;
    });

    return apiSuccess({ workspaceId }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}
