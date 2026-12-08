import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { organizations, workspaces, workspaceMembers } from "@/db/schema";
import {
  ApiError,
  apiError,
  apiSuccess,
  createRequestId,
} from "@/lib/api/response";
import { requireAuth } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";

const createOrgSchema = z.object({
  name: z.string().min(2).max(120),
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, and hyphens")
    .optional(),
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

    const memberWorkspaces = await db
      .select({ organizationId: workspaces.organizationId })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, auth.userId));

    const orgIds = Array.from(
      new Set(memberWorkspaces.map((m) => m.organizationId))
    );

    if (orgIds.length === 0) {
      return apiSuccess({ organizations: [] }, requestId);
    }

    const orgs = await db
      .select()
      .from(organizations)
      .where(inArray(organizations.id, orgIds));

    return apiSuccess({ organizations: orgs }, requestId);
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
    const input = createOrgSchema.parse(body);

    const slug = input.slug || `${toSlug(input.name)}-${Date.now().toString(36)}`;
    const existing = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, slug))
      .limit(1);

    if (existing.length > 0) {
      throw new ApiError(409, "CONFLICT", "Organization slug already exists.");
    }

    const [org] = await db
      .insert(organizations)
      .values({
        name: input.name.trim(),
        slug,
      })
      .returning();

    await recordAuditEvent(db, {
      organizationId: org.id,
      actorUserId: auth.userId,
      action: "organization.created",
      resourceType: "organization",
      resourceId: org.id,
      metadata: { name: org.name, slug: org.slug },
      requestId,
      ipAddress: request.headers.get("x-forwarded-for"),
    });

    return apiSuccess({ organization: org }, requestId, 201);
  } catch (err) {
    return apiError(err, requestId);
  }
}
