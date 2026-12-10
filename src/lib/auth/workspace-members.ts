import { and, count, eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { memberRoleAssignments, workspaceMembers, workspaces, workspaceSubscriptions } from "@/db/schema";
import { ApiError } from "@/lib/api/response";

type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export async function addWorkspaceMember(
  tx: Transaction,
  workspaceId: string,
  userId: string,
  roleId: string
) {
  const [workspace] = await tx.select({ id: workspaces.id })
    .from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
  if (!workspace) throw new ApiError(404, "NOT_FOUND", "Workspace not found.");

  const [existing] = await tx.select({ id: workspaceMembers.id, status: workspaceMembers.status })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  if (existing && existing.status !== "active") {
    throw new ApiError(403, "FORBIDDEN", "This workspace membership is inactive.");
  }
  if (existing) return { id: existing.id, added: false };

  const [subscription] = await tx.select({ maxMembers: workspaceSubscriptions.maxMembers })
    .from(workspaceSubscriptions).where(eq(workspaceSubscriptions.workspaceId, workspaceId));
  const [usage] = await tx.select({ members: count() })
    .from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));

  const limit = subscription?.maxMembers ?? 3;
  if (usage.members >= limit) {
    throw new ApiError(409, "CONFLICT", `This workspace has reached its member limit of ${limit}.`);
  }

  const [member] = await tx.insert(workspaceMembers).values({ workspaceId, userId }).returning();
  await tx.insert(memberRoleAssignments).values({
    workspaceId,
    workspaceMemberId: member.id,
    roleId,
  });
  return { id: member.id, added: true };
}
