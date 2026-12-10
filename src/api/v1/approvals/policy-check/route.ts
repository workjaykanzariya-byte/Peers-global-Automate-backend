import { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { apiError, apiSuccess, createRequestId } from "@/lib/api/response";
import { requireWorkspaceContext } from "@/lib/auth/session";

const policyCheckSchema = z.object({
  text: z.string().min(1),
  providerKey: z.string().optional(),
  blockedTerms: z.array(z.string()).optional(),
  maxLinks: z.number().int().min(0).max(20).optional(),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const db = await getDb();
    await requireWorkspaceContext(request, db, "content.read");
    const input = policyCheckSchema.parse(await request.json());

    const violations: Array<{ rule: string; message: string }> = [];
    const lower = input.text.toLowerCase();

    for (const term of input.blockedTerms ?? []) {
      const normalized = term.trim().toLowerCase();
      if (normalized && lower.includes(normalized)) {
        violations.push({
          rule: "blocked_term",
          message: `Content contains blocked term: "${term}".`,
        });
      }
    }

    const links = input.text.match(/https?:\/\/\S+/gi) ?? [];
    if (input.maxLinks !== undefined && links.length > input.maxLinks) {
      violations.push({
        rule: "max_links",
        message: `Content has ${links.length} links, exceeding the limit of ${input.maxLinks}.`,
      });
    }

    if (input.providerKey === "x" && input.text.length > 280) {
      violations.push({
        rule: "max_length",
        message: "X posts cannot exceed 280 characters.",
      });
    }

    return apiSuccess(
      {
        passed: violations.length === 0,
        violations,
      },
      requestId
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
