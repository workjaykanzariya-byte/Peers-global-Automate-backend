import { and, desc, eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { adCampaignDrafts } from "@/db/schema";
import { apiError, ApiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";
import { draftObjectives } from "@/lib/ads/drafts";

const draftFields = z.object({
  name: z.string().trim().min(1).max(160),
  objective: z.enum(draftObjectives),
  budgetAmount: z.string().trim().regex(/^\d{1,12}(?:\.\d{1,3})?$/).refine((value) => Number(value) > 0).nullable(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable(),
  startDate: z.string().date().nullable(),
  endDate: z.string().date().nullable(),
  notes: z.string().trim().max(3000).default(""),
}).superRefine((value, ctx) => {
  if (Boolean(value.budgetAmount) !== Boolean(value.currency)) {
    ctx.addIssue({ code: "custom", path: ["budgetAmount"], message: "Enter both a budget and currency." });
  }
  if (value.startDate && value.endDate && value.endDate < value.startDate) {
    ctx.addIssue({ code: "custom", path: ["endDate"], message: "End date must be on or after the start date." });
  }
});

const revision = z.object({
  id: z.string().uuid(),
  version: z.number().int().min(1).max(2_147_483_646),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");
    const drafts = await db.select().from(adCampaignDrafts)
      .where(eq(adCampaignDrafts.workspaceId, ctx.workspaceId))
      .orderBy(desc(adCampaignDrafts.updatedAt), desc(adCampaignDrafts.id));
    return apiSuccess({ drafts, canEdit: ctx.permissions.has("content.write") }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const fields = draftFields.parse(await request.json().catch(() => null));
    const draft = await db.transaction(async (tx) => {
      const [created] = await tx.insert(adCampaignDrafts).values({
        ...fields, workspaceId: ctx.workspaceId,
      }).returning();
      await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId, organizationId: ctx.organizationId, actorUserId: ctx.userId,
        action: "ads.draft_created", resourceType: "ad_campaign_draft", resourceId: created.id, requestId,
      });
      return created;
    });
    return apiSuccess({ draft }, requestId, 201);
  } catch (error) {
    return apiError(error, requestId);
  }
}

async function changeDraft(request: NextRequest, action: "update" | "delete") {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.write");
    const body = await request.json().catch(() => null);
    const { id, version } = revision.parse(body);
    const fields = action === "update" ? draftFields.parse(body) : null;

    const draft = await db.transaction(async (tx) => {
      const inWorkspace = and(
        eq(adCampaignDrafts.id, id), eq(adCampaignDrafts.workspaceId, ctx.workspaceId)
      );
      const matches = and(inWorkspace, eq(adCampaignDrafts.version, version));
      const [changed] = fields
        ? await tx.update(adCampaignDrafts).set({
          ...fields, version: sql`${adCampaignDrafts.version} + 1`, updatedAt: new Date(),
        }).where(matches).returning()
        : await tx.delete(adCampaignDrafts).where(matches).returning();

      if (!changed) {
        const [current] = await tx.select({ id: adCampaignDrafts.id }).from(adCampaignDrafts).where(inWorkspace);
        if (!current) throw new ApiError(404, "NOT_FOUND", "Campaign draft not found.");
        throw new ApiError(409, "CONFLICT", "This draft changed. Refresh drafts and reopen it before saving.");
      }
      await recordAuditEvent(tx, {
        workspaceId: ctx.workspaceId, organizationId: ctx.organizationId, actorUserId: ctx.userId,
        action: fields ? "ads.draft_updated" : "ads.draft_deleted",
        resourceType: "ad_campaign_draft", resourceId: id, requestId,
      });
      return changed;
    });
    return apiSuccess(action === "delete" ? { deleted: true } : { draft }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

export function PATCH(request: NextRequest) {
  return changeDraft(request, "update");
}

export function DELETE(request: NextRequest) {
  return changeDraft(request, "delete");
}
