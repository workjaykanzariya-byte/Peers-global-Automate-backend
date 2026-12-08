import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  organizations,
  workspaces,
  workspaceMembers,
  memberRoleAssignments,
  roles,
  sessions,
} from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const createWorkspaceSchema = z.object({
  organizationId: z.string().uuid().optional(),
  organizationName: z.string().min(2).max(120).optional(),
  name: z.string().min(2).max(120),
  timezone: z.string().min(1).max(64).default("UTC"),
});

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const auth = await requireAuth(request, db);

    const rows = await db
      .select({
        id: workspaces.id,
        organizationId: workspaces.organizationId,
        name: workspaces.name,
        slug: workspaces.slug,
        timezone: workspaces.timezone,
        createdAt: workspaces.createdAt,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, auth.userId));

    return apiSuccess({ workspaces: rows }, requestId);
  } catch (err) {
    return apiError(err, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const auth = await requireAuth(request, db);
    const body = await request.json();
    const input = createWorkspaceSchema.parse(body);

    let organizationId = input.organizationId;
    if (!organizationId) {
      const orgName = input.organizationName?.trim() || `${input.name.trim()} Org`;
      const [org] = await db
        .insert(organizations)
        .values({
          name: orgName,
          slug: `${toSlug(orgName)}-${Date.now().toString(36)}`,
        })
        .returning();
      organizationId = org.id;
    }

    const wsSlug = `${toSlug(input.name)}-${Date.now().toString(36)}`;
    const [workspace] = await db
      .insert(workspaces)
      .values({
        organizationId,
        name: input.name.trim(),
        slug: wsSlug,
        timezone: input.timezone,
      })
      .returning();

    const [member] = await db
      .insert(workspaceMembers)
      .values({
        workspaceId: workspace.id,
        userId: auth.userId,
        status: "active",
      })
      .returning();

    const ownerRole = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, "owner"))
      .limit(1);

    if (ownerRole.length === 0) {
      throw new ApiError(500, "INTERNAL_ERROR", "RBAC roles not initialized.");
    }

    await db.insert(memberRoleAssignments).values({
      workspaceId: workspace.id,
      workspaceMemberId: member.id,
      roleId: ownerRole[0].id,
    });

    await db
      .update(sessions)
      .set({ activeWorkspaceId: workspace.id })
      .where(eq(sessions.id, auth.sessionId));

    await recordAuditEvent(db, {
      workspaceId: workspace.id,
      organizationId,
      actorUserId: auth.userId,
      action: "workspace.created",
      resourceType: "workspace",
      resourceId: workspace.id,
      metadata: { name: workspace.name, timezone: workspace.timezone },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ workspace }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
