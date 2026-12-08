import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { bioPages } from "@/db/schema";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

const safeLink = z.string().trim().max(2048).url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}, "Enter an HTTPS link without embedded credentials.");

const pageSchema = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500),
  links: z.array(z.object({
    label: z.string().trim().min(1).max(80),
    url: safeLink,
  })).max(20),
  published: z.boolean(),
});

export async function GET(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "content.read");
    const [page] = await db.select().from(bioPages).where(eq(bioPages.workspaceId, ctx.workspaceId));
    return apiSuccess({ page: page ?? null, canEdit: ctx.permissions.has("workspace.manage") }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}

export async function PUT(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    const ctx = await requireWorkspaceContext(request, db, "workspace.manage");
    const changes = pageSchema.parse(await request.json().catch(() => null));
    const [page] = await db.insert(bioPages).values({ workspaceId: ctx.workspaceId, ...changes })
      .onConflictDoUpdate({ target: bioPages.workspaceId, set: changes }).returning();
    return apiSuccess({ page }, requestId);
  } catch (error) {
    return apiError(error, requestId);
  }
}
