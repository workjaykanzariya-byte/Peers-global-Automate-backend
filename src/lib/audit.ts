import { AppDatabase } from "@/db";
import { auditLogs } from "@/db/schema";
import { redactSecrets } from "@/lib/security/crypto";

export interface AuditEventInput {
  workspaceId?: string | null;
  organizationId?: string | null;
  actorUserId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  requestId: string;
  ipAddress?: string | null;
}

export async function recordAuditEvent(
  db: Pick<AppDatabase, "insert">,
  input: AuditEventInput
): Promise<void> {
  const sanitizedMetadata = redactSecrets(input.metadata ?? {});
  await db.insert(auditLogs).values({
    workspaceId: input.workspaceId ?? null,
    organizationId: input.organizationId ?? null,
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? null,
    metadata: sanitizedMetadata,
    requestId: input.requestId,
    ipAddress: input.ipAddress ?? null,
  });
}
