import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { ApiError, apiError, apiSuccess, createRequestId } from "@/lib/api/response";

const demoRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(255),
  company: z.string().trim().min(1).max(160),
  teamSize: z.string().trim().max(60).optional(),
  message: z.string().trim().max(2000).optional(),
});

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string): void {
  const now = Date.now();
  const entry = rateLimitMap.get(ip);
  if (!entry || entry.resetAt <= now) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  if (entry.count >= RATE_LIMIT_MAX) {
    throw new ApiError(429, "RATE_LIMITED", "Too many demo requests. Please try again later.");
  }
  entry.count += 1;
}

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  try {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "unknown";
    checkRateLimit(ip);

    const input = demoRequestSchema.parse(await request.json());
    const db = await getDb();

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS demo_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        email text NOT NULL,
        company text NOT NULL,
        team_size text,
        message text,
        ip_address text,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const inserted = await db.execute(sql`
      INSERT INTO demo_requests (name, email, company, team_size, message, ip_address)
      VALUES (${input.name}, ${input.email}, ${input.company}, ${input.teamSize ?? null}, ${input.message ?? null}, ${ip})
      RETURNING id, created_at
    `);

    const webhookUrl = process.env.DEMO_WEBHOOK_URL;
    if (webhookUrl) {
      fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "demo_request.created",
          requestId,
          ...input,
        }),
      }).catch((err) => {
        console.error("[Demo Request] Webhook notification failed:", err);
      });
    }

    const row = (inserted.rows?.[0] ?? {}) as { id?: string; created_at?: string };
    return apiSuccess(
      {
        id: row.id ?? requestId,
        status: "received",
        createdAt: row.created_at ?? new Date().toISOString(),
      },
      requestId,
      201
    );
  } catch (err) {
    return apiError(err, requestId);
  }
}
