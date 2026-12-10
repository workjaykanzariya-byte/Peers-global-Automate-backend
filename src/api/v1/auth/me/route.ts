import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  workspaces,
  workspaceMembers,
  organizations,
  memberRoleAssignments,
  roles,
} from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/session";

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const auth = await requireAuth(request, db);

    const memberRows = await db
      .select({
        workspaceId: workspaces.id,
        workspaceName: workspaces.name,
        workspaceSlug: workspaces.slug,
        timezone: workspaces.timezone,
        organizationId: organizations.id,
        organizationName: organizations.name,
        memberId: workspaceMembers.id,
        status: workspaceMembers.status,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .innerJoin(
        organizations,
        eq(workspaces.organizationId, organizations.id)
      )
      .where(and(eq(workspaceMembers.userId, auth.userId), eq(workspaceMembers.status, "active")));

    const workspaceList = await Promise.all(
      memberRows.map(async (m) => {
        const assignedRoles = await db
          .select({ key: roles.key, name: roles.name })
          .from(memberRoleAssignments)
          .innerJoin(roles, eq(memberRoleAssignments.roleId, roles.id))
          .where(eq(memberRoleAssignments.workspaceMemberId, m.memberId));

        return {
          id: m.workspaceId,
          name: m.workspaceName,
          slug: m.workspaceSlug,
          timezone: m.timezone,
          organizationId: m.organizationId,
          organizationName: m.organizationName,
          status: m.status,
          roles: assignedRoles,
        };
      })
    );

    return apiSuccess(
      {
        user: {
          id: auth.userId,
          email: auth.email,
          name: auth.name,
        },
        activeWorkspaceId: workspaceList.find((workspace) => workspace.id === auth.activeWorkspaceId)?.id ?? workspaceList[0]?.id ?? null,
        workspaces: workspaceList,
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
