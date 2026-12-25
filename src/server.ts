import express from "express";
import { randomBytes } from "node:crypto";
import cors from "cors";
import path from "node:path";
import "dotenv/config";
import { pool } from "./pgPool";
import { mountNextApiRoutes } from "./nextAdapter";

const app = express();
const port = Number(process.env.PORT || 4000);

app.use(cors({ origin: true, credentials: true }));
// Allow the upload route to receive a 200 MB file plus multipart boundaries.
// Keep the lower request-body limit for all other API endpoints.
app.use("/api/v1/media/upload", express.raw({ type: "*/*", limit: "225mb" }));
app.use("/api/v1", express.raw({ type: "*/*", limit: "50mb" }));
app.use("/api/admin", express.json());
app.use(express.static(path.join(process.cwd(), "public"), { extensions: ["html"] }));
mountNextApiRoutes(app, path.join(__dirname, "api"));

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, database: "connected" });
  } catch (err) {
    res.status(500).json({ ok: false, error: (err as Error).message });
  }
});

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@peersautomate.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (process.env.NODE_ENV === "production" ? "" : "admin123");
const adminSessions = new Map<string, number>();

function adminToken(req: express.Request) {
  return req.headers.cookie?.match(/(?:^|;\s*)admin_session=([a-f0-9]{64})(?:;|$)/)?.[1] ?? "";
}

function isAdminAuthenticated(req: express.Request): boolean {
  return (adminSessions.get(adminToken(req)) ?? 0) > Date.now();
}

app.post("/api/admin/login", (req, res) => {
  const { email, password } = req.body || {};
  if (ADMIN_PASSWORD && email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
    const token = randomBytes(32).toString("hex");
    for (const [key, expires] of adminSessions) if (expires <= Date.now()) adminSessions.delete(key);
    adminSessions.set(token, Date.now() + 86400000);
    res.cookie("admin_session", token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 86400000 });
    return res.json({ ok: true, email: ADMIN_EMAIL });
  }
  return res.status(401).json({ error: "Invalid email or password" });
});

app.post("/api/admin/logout", (req, res) => {
  adminSessions.delete(adminToken(req));
  res.setHeader("Set-Cookie", "admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  res.json({ ok: true });
});

app.get("/api/admin/me", (req, res) => {
  if (!isAdminAuthenticated(req)) {
    return res.status(401).json({ authenticated: false });
  }
  res.json({ authenticated: true, email: ADMIN_EMAIL });
});

app.use("/api/admin", (req, res, next) => {
  if (!isAdminAuthenticated(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
});

app.get("/api/admin/overview", async (_req, res) => {
  try {
    const [users, workspaces, accounts, posts, jobs, logs] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS count FROM users"),
      pool.query("SELECT COUNT(*)::int AS count FROM workspaces"),
      pool.query("SELECT COUNT(*)::int AS count FROM social_accounts"),
      pool.query("SELECT COUNT(*)::int AS count FROM posts"),
      pool.query("SELECT COUNT(*)::int AS count FROM publish_jobs"),
      pool.query("SELECT COUNT(*)::int AS count FROM audit_logs"),
    ]);

    res.json({
      users: users.rows[0].count,
      workspaces: workspaces.rows[0].count,
      socialAccounts: accounts.rows[0].count,
      posts: posts.rows[0].count,
      publishJobs: jobs.rows[0].count,
      auditLogs: logs.rows[0].count,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/users", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id, u.name, u.email, u.email_verified, u.mfa_enabled, u.created_at,
             COUNT(wm.id)::int AS workspace_count
      FROM users u
      LEFT JOIN workspace_members wm ON wm.user_id = u.id
      GROUP BY u.id
      ORDER BY u.created_at DESC
    `);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/users/:id/social-accounts", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT DISTINCT sa.id, sa.provider_key, sa.display_name, sa.handle, sa.account_type, sa.created_at,
             w.name AS workspace_name
      FROM social_accounts sa
      INNER JOIN workspaces w ON w.id = sa.workspace_id
      INNER JOIN workspace_members wm ON wm.workspace_id = w.id
      WHERE wm.user_id = $1
      ORDER BY sa.created_at DESC
    `, [req.params.id]);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.delete("/api/admin/users/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM users WHERE id = $1", [req.params.id]);
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/workspaces", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT w.id, w.name, w.slug, w.timezone, w.created_at,
             o.name AS organization_name,
             COUNT(wm.id)::int AS member_count
      FROM workspaces w
      LEFT JOIN organizations o ON o.id = w.organization_id
      LEFT JOIN workspace_members wm ON wm.workspace_id = w.id
      GROUP BY w.id, o.name
      ORDER BY w.created_at DESC
    `);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const workspaceMembershipsPath = "/api/admin/workspaces/:workspaceId/memberships";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

app.get(workspaceMembershipsPath, async (req, res) => {
  const { workspaceId } = req.params;
  if (!uuidPattern.test(workspaceId)) return res.status(400).json({ error: "Invalid workspace ID." });

  try {
    const result = await pool.query(`
      SELECT w.name AS workspace_name, wm.id, wm.user_id, wm.status, wm.created_at,
             u.name AS user_name, u.email AS user_email
      FROM workspaces w
      LEFT JOIN workspace_members wm ON wm.workspace_id = w.id
      LEFT JOIN users u ON u.id = wm.user_id
      WHERE w.id = $1
      ORDER BY u.name, u.email, wm.id
    `, [workspaceId]);
    if (!result.rowCount) return res.status(404).json({ error: "Workspace not found." });
    res.json({ workspaceName: result.rows[0].workspace_name, items: result.rows.filter(row => row.id) });
  } catch (err) {
    console.error("Failed to list workspace memberships", err);
    res.status(500).json({ error: "Could not load memberships." });
  }
});

app.post(workspaceMembershipsPath, async (req, res) => {
  const { workspaceId } = req.params;
  const { userId, status = "active" } = req.body || {};
  if (!uuidPattern.test(workspaceId) || typeof userId !== "string" || !uuidPattern.test(userId)) {
    return res.status(400).json({ error: "Select a valid workspace and user." });
  }
  if (typeof status !== "string" || !status.trim() || status.includes("\0")) {
    return res.status(400).json({ error: "Enter a valid membership status." });
  }

  try {
    const result = await pool.query(`
      INSERT INTO workspace_members (workspace_id, user_id, status)
      VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
      RETURNING id, user_id, status
    `, [workspaceId, userId, status.trim()]);
    if (!result.rowCount) return res.status(409).json({ error: "This user is already a member of the workspace." });
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === "23503") {
      return res.status(404).json({ error: "Workspace or user not found." });
    }
    console.error("Failed to create workspace membership", err);
    res.status(500).json({ error: "Could not add the membership." });
  }
});

app.patch(`${workspaceMembershipsPath}/:membershipId`, async (req, res) => {
  const { workspaceId, membershipId } = req.params;
  const { status } = req.body || {};
  if (!uuidPattern.test(workspaceId) || !uuidPattern.test(membershipId)) {
    return res.status(400).json({ error: "Invalid workspace or membership ID." });
  }
  if (typeof status !== "string" || !status.trim() || status.includes("\0")) {
    return res.status(400).json({ error: "Enter a valid membership status." });
  }

  try {
    const result = await pool.query(`
      UPDATE workspace_members SET status = $3
      WHERE workspace_id = $1 AND id = $2
      RETURNING id, user_id, status
    `, [workspaceId, membershipId, status.trim()]);
    if (!result.rowCount) return res.status(404).json({ error: "Membership not found in this workspace." });
    res.json(result.rows[0]);
  } catch (err) {
    console.error("Failed to update workspace membership", err);
    res.status(500).json({ error: "Could not update the membership." });
  }
});

app.get("/api/admin/social-accounts", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT sa.id, sa.provider_key, sa.display_name, sa.handle, sa.account_type, sa.created_at,
             w.name AS workspace_name
      FROM social_accounts sa
      LEFT JOIN workspaces w ON w.id = sa.workspace_id
      ORDER BY sa.created_at DESC
    `);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/social-accounts/:id/posts", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT p.id, p.status AS post_status, p.shared_copy, p.scheduled_at, p.created_at,
             pj.status AS job_status, pj.attempts, pj.last_error, pj.completed_at
      FROM publish_jobs pj
      INNER JOIN posts p ON p.id = pj.post_id
      WHERE pj.social_account_id = $1
      ORDER BY COALESCE(pj.completed_at, p.created_at) DESC
      LIMIT 200
    `, [req.params.id]);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/posts", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT p.id, p.status, p.shared_copy, p.scheduled_at, p.created_at,
             w.name AS workspace_name
      FROM posts p
      LEFT JOIN workspaces w ON w.id = p.workspace_id
      ORDER BY p.created_at DESC
      LIMIT 200
    `);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.delete("/api/admin/posts/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM posts WHERE id = $1", [req.params.id]);
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/publish-jobs", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT pj.id, pj.status, pj.attempts, pj.last_error, pj.run_at, pj.completed_at, pj.created_at,
             sa.provider_key, sa.display_name AS account_name
      FROM publish_jobs pj
      LEFT JOIN social_accounts sa ON sa.id = pj.social_account_id
      ORDER BY pj.created_at DESC
      LIMIT 200
    `);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/audit-logs", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT al.id, al.action, al.resource_type, al.resource_id, al.request_id, al.created_at,
             u.email AS actor_email
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_user_id
      ORDER BY al.created_at DESC
      LIMIT 200
    `);
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/memberships", async (_req, res) => {
  try {
    const [members, subscriptions, invitations] = await Promise.all([
      pool.query(`
        SELECT wm.id, wm.created_at, u.name AS user_name, u.email AS user_email,
               w.name AS workspace_name, r.name AS role_name
        FROM workspace_members wm
        LEFT JOIN users u ON u.id = wm.user_id
        LEFT JOIN workspaces w ON w.id = wm.workspace_id
        LEFT JOIN member_role_assignments mra ON mra.workspace_member_id = wm.id
        LEFT JOIN roles r ON r.id = mra.role_id
        ORDER BY wm.created_at DESC
      `),
      pool.query(`
        SELECT ws.id, ws.workspace_id, ws.plan_key, ws.status, ws.max_members AS seat_limit, ws.updated_at,
               w.name AS workspace_name
        FROM workspace_subscriptions ws
        LEFT JOIN workspaces w ON w.id = ws.workspace_id
        ORDER BY ws.updated_at DESC
      `),
      pool.query(`
        SELECT i.id, i.email, i.status, i.expires_at, i.created_at,
               w.name AS workspace_name
        FROM invitations i
        LEFT JOIN workspaces w ON w.id = i.workspace_id
        ORDER BY i.created_at DESC
      `),
    ]);
    res.json({
      members: members.rows,
      subscriptions: subscriptions.rows,
      invitations: invitations.rows,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get("/api/admin/subscriptions", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT ws.*, w.name AS workspace_name
      FROM workspace_subscriptions ws JOIN workspaces w ON w.id = ws.workspace_id
      ORDER BY ws.updated_at DESC, ws.id
    `);
    res.json({ items: result.rows });
  } catch (err) {
    console.error("Failed to list subscriptions", err);
    res.status(500).json({ error: "Could not load subscriptions." });
  }
});

function subscriptionFields(body: Record<string, unknown>) {
  const plan = body.plan_key ?? null;
  const status = body.status ?? null;
  const members = body.max_members ?? body.seat_limit ?? null;
  const accounts = body.max_social_accounts ?? null;
  const validText = (value: unknown) => value === null ||
    (typeof value === "string" && value.trim() !== "" && !value.includes("\0"));
  const validLimit = (value: unknown) => value === null ||
    (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647);
  if (!validText(plan) || !validText(status) || !validLimit(members) || !validLimit(accounts)) return null;
  return [typeof plan === "string" ? plan.trim() : null,
    typeof status === "string" ? status.trim() : null, members, accounts];
}

app.get("/api/v1/billing/plans", async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT id, plan_key, price, currency, NULL::integer AS max_members,
        NULL::integer AS max_social_accounts, duration_days
      FROM membership_plans
      WHERE lower(status) = 'active'
      ORDER BY plan_key
    `);
    res.set("Cache-Control", "no-store").json({ plans: rows });
  } catch (err) {
    console.error("Failed to load public membership plans", err);
    res.status(500).json({ error: "Could not load membership plans." });
  }
});

app.get("/api/admin/membership-plans", async (_req, res) => {
  try {
    const [plans, workspaces, members] = await Promise.all([
      pool.query("SELECT * FROM membership_plans ORDER BY plan_key"),
      pool.query(`
        SELECT w.id, w.name, s.plan_key, s.status
        FROM workspaces w LEFT JOIN workspace_subscriptions s ON s.workspace_id = w.id
        ORDER BY w.name, w.id
      `),
      pool.query(`
        SELECT m.workspace_id, u.name, u.email, m.status
        FROM workspace_members m JOIN users u ON u.id = m.user_id
        ORDER BY u.name, u.email, m.id
      `),
    ]);
    res.json({ plans: plans.rows, workspaces: workspaces.rows, members: members.rows });
  } catch (err) {
    console.error("Failed to load membership plans", err);
    res.status(500).json({ error: "Could not load membership plans." });
  }
});

function membershipPrice(body: Record<string, unknown>) {
  const duration = body.duration_days;
  if (duration !== undefined && (typeof duration !== "number" || !Number.isInteger(duration) || duration < 1 || duration > 3650)) return null;
  const { price, currency } = body;
  if (price === undefined && currency === undefined) return { price: null, currency: null };
  if (typeof price !== "string" || !/^\d{1,10}(\.\d{1,2})?$/.test(price.trim()) ||
      typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency.trim().toUpperCase())) return null;
  return { price: price.trim(), currency: currency.trim().toUpperCase() };
}

app.post("/api/admin/membership-plans", async (req, res) => {
  const fields = subscriptionFields(req.body || {});
  const pricing = membershipPrice(req.body || {});
  if (!fields?.[0]) return res.status(400).json({ error: "Enter a plan name and valid settings." });
  if (!pricing) return res.status(400).json({ error: "Enter a valid price and three-letter currency code." });
  try {
    const result = await pool.query(`
      INSERT INTO membership_plans (plan_key, status, max_members, max_social_accounts, price, currency, duration_days)
      VALUES ($1, COALESCE($2, 'active'), COALESCE($3, 3), COALESCE($4, 5), $5, $6, $7)
      ON CONFLICT (plan_key) DO NOTHING RETURNING *
    `, [...fields, pricing.price, pricing.currency, req.body.duration_days]);
    if (!result.rowCount) return res.status(409).json({ error: "This plan name already exists." });
    res.status(201).json({ plan: result.rows[0] });
  } catch (err) {
    console.error("Failed to create membership plan", err);
    res.status(500).json({ error: "Could not create the membership plan." });
  }
});

app.patch("/api/admin/membership-plans/:id", async (req, res) => {
  const fields = subscriptionFields(req.body || {});
  const pricing = membershipPrice(req.body || {});
  if (!uuidPattern.test(req.params.id) || !fields?.[0]) {
    return res.status(400).json({ error: "Enter a valid plan name and settings." });
  }
  if (!pricing) return res.status(400).json({ error: "Enter a valid price and three-letter currency code." });
  try {
    const result = await pool.query(`
      UPDATE membership_plans SET plan_key = $2, status = COALESCE($3, status),
        max_members = COALESCE($4, max_members), max_social_accounts = COALESCE($5, max_social_accounts),
        price = COALESCE($6, price), currency = COALESCE($7, currency), duration_days = COALESCE($8, duration_days), updated_at = now()
      WHERE id = $1 RETURNING *
    `, [req.params.id, ...fields, pricing.price, pricing.currency, req.body.duration_days]);
    if (!result.rowCount) return res.status(404).json({ error: "Membership plan not found." });
    res.json({ plan: result.rows[0] });
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return res.status(409).json({ error: "This plan name already exists." });
    console.error("Failed to update membership plan", err);
    res.status(500).json({ error: "Could not update the membership plan." });
  }
});

app.post("/api/admin/subscriptions", async (req, res) => {
  const workspaceId = req.body?.workspace_id;
  const fields = subscriptionFields(req.body || {});
  if (typeof workspaceId !== "string" || !uuidPattern.test(workspaceId) || !fields?.[0]) {
    return res.status(400).json({ error: "Enter a workspace, plan, and valid subscription settings." });
  }
  try {
    const result = await pool.query(`
      INSERT INTO workspace_subscriptions (workspace_id, plan_key, status, max_members, max_social_accounts)
      VALUES ($1, $2, COALESCE($3, 'active'), COALESCE($4, 3), COALESCE($5, 5))
      ON CONFLICT (workspace_id) DO NOTHING RETURNING *
    `, [workspaceId, ...fields]);
    if (!result.rowCount) return res.status(409).json({ error: "This workspace already has a subscription." });
    res.status(201).json({ subscription: result.rows[0] });
  } catch (err) {
    if ((err as { code?: string }).code === "23503") return res.status(404).json({ error: "Workspace not found." });
    console.error("Failed to create subscription", err);
    res.status(500).json({ error: "Could not create the subscription." });
  }
});

app.patch("/api/admin/subscriptions/:workspaceId", async (req, res) => {
  const fields = subscriptionFields(req.body || {});
  if (!uuidPattern.test(req.params.workspaceId) || !fields || fields.every(value => value === null)) {
    return res.status(400).json({ error: "Enter valid subscription settings." });
  }
  try {
    const result = await pool.query(
      `UPDATE workspace_subscriptions
       SET plan_key = COALESCE($2, plan_key),
           status = COALESCE($3, status),
           max_members = COALESCE($4, max_members),
           max_social_accounts = COALESCE($5, max_social_accounts),
           updated_at = NOW()
       WHERE workspace_id = $1
       RETURNING *`,
      [req.params.workspaceId, ...fields]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Subscription not found." });
    res.json({ subscription: result.rows[0] });
  } catch (err) {
    console.error("Failed to update subscription", err);
    res.status(500).json({ error: "Could not update the subscription." });
  }
});

app.listen(port, () => {
  console.log(`Peers Automate Admin Backend running at http://localhost:${port}`);
  // The scheduler token is generated per process and never persisted or logged.
  // Only this backend process can invoke the worker without a user session.
  process.env.SCHEDULER_INTERNAL_TOKEN ||= randomBytes(32).toString("hex");
  let schedulerRunning = false;
  const processDueScheduledPosts = async () => {
    if (schedulerRunning) return;
    schedulerRunning = true;
    try {
      const dueWorkspaces = await pool.query<{ workspace_id: string }>(`
        SELECT DISTINCT workspace_id
        FROM publish_jobs
        WHERE status = 'PENDING' AND run_at <= NOW()
        ORDER BY workspace_id
        LIMIT 100
      `);
      for (const row of dueWorkspaces.rows) {
        const response = await fetch(`http://127.0.0.1:${port}/api/v1/worker/run`, {
          method: "POST",
          headers: {
            "x-internal-scheduler-token": process.env.SCHEDULER_INTERNAL_TOKEN!,
            "x-workspace-id": row.workspace_id,
          },
        });
        if (!response.ok) {
          console.error(`[Publish Scheduler] Worker returned HTTP ${response.status} for a due workspace.`);
        }
      }
    } catch (error) {
      console.error("[Publish Scheduler] Could not process due scheduled posts:", error);
    } finally {
      schedulerRunning = false;
    }
  };
  const schedulerTimer = setInterval(() => void processDueScheduledPosts(), 15_000);
  schedulerTimer.unref();
  void processDueScheduledPosts();
});
