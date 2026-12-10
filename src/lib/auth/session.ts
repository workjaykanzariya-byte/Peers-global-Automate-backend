import { eq, and, gt } from "drizzle-orm";
import { NextRequest } from "next/server";
import { AppDatabase } from "@/db";
import {
  sessions,
  users,
  workspaces,
  workspaceMembers,
  workspaceSubscriptions,
  memberRoleAssignments,
  roles,
  rolePermissions,
  permissions,
} from "@/db/schema";
import { PermissionKey, RoleKey } from "@/db/rbac-seed";
import { ApiError } from "@/lib/api/response";
import { generateSecureToken, hashToken } from "@/lib/security/crypto";

export const SESSION_COOKIE_NAME = "ps_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthenticatedSession {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  activeWorkspaceId: string | null;
}

export interface WorkspaceContext extends AuthenticatedSession {
  workspaceId: string;
  organizationId: string;
  workspaceName: string;
  workspaceTimezone: string;
  roles: RoleKey[];
  permissions: Set<PermissionKey>;
}

export async function createSession(
  db: AppDatabase,
  userId: string,
  activeWorkspaceId: string | null = null
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSecureToken(32);
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(sessions).values({
    userId,
    tokenHash,
    activeWorkspaceId,
    expiresAt,
  });

  return { token, expiresAt };
}

export async function revokeSessionByToken(
  db: AppDatabase,
  token: string
): Promise<void> {
  const tokenHash = hashToken(token);
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

export function extractSessionToken(request: NextRequest): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }
  const cookie = request.cookies.get(SESSION_COOKIE_NAME);
  return cookie?.value ?? null;
}

export async function requireAuth(
  request: NextRequest,
  db: AppDatabase
): Promise<AuthenticatedSession> {
  const token = extractSessionToken(request);
  if (!token) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
  }

  const tokenHash = hashToken(token);
  const now = new Date();

  const rows = await db
    .select({
      sessionId: sessions.id,
      userId: users.id,
      email: users.email,
      name: users.name,
      activeWorkspaceId: sessions.activeWorkspaceId,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);

  if (rows.length === 0) {
    throw new ApiError(401, "UNAUTHORIZED", "Invalid or expired session.");
  }

  return rows[0];
}

export async function requireWorkspaceContext(
  request: NextRequest,
  db: AppDatabase,
  requiredPermission?: PermissionKey
): Promise<WorkspaceContext> {
  const auth = await requireAuth(request, db);
  const headerWorkspaceId = request.headers.get("x-workspace-id");
  const workspaceId = headerWorkspaceId || auth.activeWorkspaceId;

  if (!workspaceId) {
    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      "Workspace context is required via X-Workspace-Id header or active session."
    );
  }

  const wsRows = await db
    .select({
      workspaceId: workspaces.id,
      organizationId: workspaces.organizationId,
      workspaceName: workspaces.name,
      workspaceTimezone: workspaces.timezone,
      memberId: workspaceMembers.id,
      memberStatus: workspaceMembers.status,
      subscriptionStatus: workspaceSubscriptions.status,
      trialEndsAt: workspaceSubscriptions.trialEndsAt,
      paidUntil: workspaceSubscriptions.paidUntil,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .leftJoin(workspaceSubscriptions, eq(workspaceSubscriptions.workspaceId, workspaces.id))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, auth.userId)
      )
    )
    .limit(1);

  if (wsRows.length === 0 || wsRows[0].memberStatus !== "active") {
    // Do not disclose whether workspaceId exists in another tenant
    throw new ApiError(
      403,
      "FORBIDDEN",
      "You do not have access to the requested workspace."
    );
  }

  const ws = wsRows[0];
  const expired = ws.subscriptionStatus === "trialing" ? ws.trialEndsAt : ws.paidUntil;
  if (expired && expired <= new Date() && !["GET", "HEAD", "DELETE"].includes(request.method) &&
      !request.nextUrl.pathname.startsWith("/api/v1/billing/")) {
    throw new ApiError(403, "FORBIDDEN", "Your membership has ended. Open Billing to renew workspace access.");
  }

  const roleRows = await db
    .select({
      roleKey: roles.key,
      permissionKey: permissions.key,
    })
    .from(memberRoleAssignments)
    .innerJoin(roles, eq(memberRoleAssignments.roleId, roles.id))
    .leftJoin(rolePermissions, eq(roles.id, rolePermissions.roleId))
    .leftJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(
      and(
        eq(memberRoleAssignments.workspaceId, workspaceId),
        eq(memberRoleAssignments.workspaceMemberId, ws.memberId)
      )
    );

  const memberRoles = Array.from(
    new Set(roleRows.map((r) => r.roleKey as RoleKey))
  );
  const memberPerms = new Set<PermissionKey>();
  for (const r of roleRows) {
    if (r.permissionKey) {
      memberPerms.add(r.permissionKey as PermissionKey);
    }
  }

  if (requiredPermission && !memberPerms.has(requiredPermission)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      `Missing required permission: ${requiredPermission}`
    );
  }

  return {
    ...auth,
    workspaceId: ws.workspaceId,
    organizationId: ws.organizationId,
    workspaceName: ws.workspaceName,
    workspaceTimezone: ws.workspaceTimezone,
    roles: memberRoles,
    permissions: memberPerms,
  };
}
