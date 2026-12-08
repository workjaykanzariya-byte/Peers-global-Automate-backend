export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Peers Automate API",
    version: "1.1.0",
    description:
      "Multi-tenant social media management SaaS REST API (/api/v1).",
  },
  servers: [{ url: "/api/v1" }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
      },
    },
  },
  paths: {
    "/health": {
      get: { summary: "Service health check", responses: { "200": { description: "Healthy" } } },
    },
    "/auth/register": {
      post: { summary: "Register a new user account", responses: { "201": { description: "Registered" } } },
    },
    "/auth/login": {
      post: { summary: "Sign in with email and password", responses: { "200": { description: "Authenticated" } } },
    },
    "/auth/logout": {
      post: { summary: "Revoke current session", security: [{ bearerAuth: [] }], responses: { "200": { description: "Logged out" } } },
    },
    "/auth/me": {
      get: { summary: "Get current authenticated user and workspaces", security: [{ bearerAuth: [] }], responses: { "200": { description: "Profile" } } },
    },
    "/auth/switch-workspace": {
      post: { summary: "Switch active workspace context", security: [{ bearerAuth: [] }], responses: { "200": { description: "Switched" } } },
    },
    "/auth/forgot-password": {
      post: { summary: "Request password reset token", responses: { "200": { description: "Accepted" } } },
    },
    "/auth/reset-password": {
      post: { summary: "Reset password with token", responses: { "200": { description: "Reset" } } },
    },
    "/auth/mfa": {
      post: { summary: "Enable or disable MFA on user account", security: [{ bearerAuth: [] }], responses: { "200": { description: "Updated" } } },
    },
    "/organizations": {
      get: { summary: "List accessible organizations", security: [{ bearerAuth: [] }], responses: { "200": { description: "List" } } },
      post: { summary: "Create organization", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/workspaces": {
      get: { summary: "List accessible workspaces", security: [{ bearerAuth: [] }], responses: { "200": { description: "List" } } },
      post: { summary: "Create workspace and assign owner role", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/workspaces/{id}/members": {
      get: { summary: "List workspace members and invitations", security: [{ bearerAuth: [] }], responses: { "200": { description: "List" } } },
      post: { summary: "Add or invite a workspace member", security: [{ bearerAuth: [] }], responses: { "201": { description: "Added" } } },
    },
    "/providers": {
      get: { summary: "List social provider catalog and configuration status", security: [{ bearerAuth: [] }], responses: { "200": { description: "Catalog" } } },
    },
    "/social-accounts": {
      get: { summary: "List workspace connected social accounts and capabilities", security: [{ bearerAuth: [] }], responses: { "200": { description: "Accounts" } } },
    },
    "/social-accounts/connect/{provider}": {
      post: { summary: "Begin OAuth flow for provider", security: [{ bearerAuth: [] }], responses: { "200": { description: "Authorization URL" } } },
    },
    "/oauth/{provider}/callback": {
      get: { summary: "Handle OAuth callback and persist encrypted tokens", responses: { "200": { description: "Connected" } } },
    },
    "/social-accounts/{id}": {
      delete: { summary: "Disconnect social account", security: [{ bearerAuth: [] }], responses: { "200": { description: "Disconnected" } } },
    },
    "/media": {
      get: { summary: "List workspace media assets", security: [{ bearerAuth: [] }], responses: { "200": { description: "Assets" } } },
      post: { summary: "Register external media asset", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/media/upload": {
      post: { summary: "Upload binary media file", security: [{ bearerAuth: [] }], responses: { "201": { description: "Uploaded" } } },
    },
    "/media/{id}": {
      delete: { summary: "Delete media asset", security: [{ bearerAuth: [] }], responses: { "200": { description: "Deleted" } } },
    },
    "/posts": {
      get: { summary: "List workspace posts and variants", security: [{ bearerAuth: [] }], responses: { "200": { description: "Posts" } } },
      post: { summary: "Create post with per-account variants", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/posts/{id}": {
      get: { summary: "Get post details", security: [{ bearerAuth: [] }], responses: { "200": { description: "Post" } } },
      patch: { summary: "Update post copy/title", security: [{ bearerAuth: [] }], responses: { "200": { description: "Updated" } } },
      delete: { summary: "Delete post", security: [{ bearerAuth: [] }], responses: { "200": { description: "Deleted" } } },
    },
    "/posts/{id}/validate": {
      post: { summary: "Validate post against target provider rules", security: [{ bearerAuth: [] }], responses: { "200": { description: "Validation result" } } },
    },
    "/posts/{id}/schedule": {
      post: { summary: "Schedule post and enqueue publish jobs", security: [{ bearerAuth: [] }], responses: { "200": { description: "Scheduled" } } },
    },
    "/posts/{id}/publish": {
      post: { summary: "Idempotently publish post targets", security: [{ bearerAuth: [] }], responses: { "200": { description: "Publish result" } } },
    },
    "/posts/{id}/submit-approval": {
      post: { summary: "Submit post for approval", security: [{ bearerAuth: [] }], responses: { "201": { description: "Submitted" } } },
    },
    "/calendar": {
      get: { summary: "List calendar items in workspace timezone", security: [{ bearerAuth: [] }], responses: { "200": { description: "Calendar items" } } },
    },
    "/calendar/items/{id}/schedule": {
      patch: { summary: "Reschedule calendar item", security: [{ bearerAuth: [] }], responses: { "200": { description: "Rescheduled" } } },
    },
    "/calendar/bulk-import": {
      post: { summary: "Bulk schedule posts from CSV rows", security: [{ bearerAuth: [] }], responses: { "201": { description: "Imported" } } },
    },
    "/approvals": {
      get: { summary: "List approval requests and decision history", security: [{ bearerAuth: [] }], responses: { "200": { description: "Approvals" } } },
    },
    "/approvals/{id}/approve": {
      post: { summary: "Approve pending post", security: [{ bearerAuth: [] }], responses: { "200": { description: "Approved" } } },
    },
    "/approvals/{id}/reject": {
      post: { summary: "Reject pending post with reason", security: [{ bearerAuth: [] }], responses: { "200": { description: "Rejected" } } },
    },
    "/inbox/conversations": {
      get: { summary: "List supported inbox conversations", security: [{ bearerAuth: [] }], responses: { "200": { description: "Conversations" } } },
    },
    "/inbox/conversations/{id}": {
      get: { summary: "Get conversation and messages", security: [{ bearerAuth: [] }], responses: { "200": { description: "Thread" } } },
      patch: { summary: "Update conversation status, priority, or assignee", security: [{ bearerAuth: [] }], responses: { "200": { description: "Updated" } } },
    },
    "/inbox/conversations/{id}/reply": {
      post: { summary: "Send capability-gated reply", security: [{ bearerAuth: [] }], responses: { "201": { description: "Sent" } } },
    },
    "/analytics/overview": {
      get: { summary: "Get workspace analytics summary and status breakdowns", security: [{ bearerAuth: [] }], responses: { "200": { description: "Overview" } } },
    },
    "/listening/queries": {
      get: { summary: "List saved listening queries", security: [{ bearerAuth: [] }], responses: { "200": { description: "Queries" } } },
      post: { summary: "Create saved listening query", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/listening/queries/{id}": {
      delete: { summary: "Delete listening query", security: [{ bearerAuth: [] }], responses: { "200": { description: "Deleted" } } },
    },
    "/advocacy": {
      get: { summary: "List employee advocacy stories", security: [{ bearerAuth: [] }], responses: { "200": { description: "Stories" } } },
      post: { summary: "Create advocacy story", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/advocacy/{id}/share": {
      post: { summary: "Record advocacy share", security: [{ bearerAuth: [] }], responses: { "200": { description: "Shared" } } },
    },
    "/ai/generate-caption": {
      post: { summary: "Generate editable AI caption draft", security: [{ bearerAuth: [] }], responses: { "200": { description: "Draft" } } },
    },
    "/wisdom/chats": {
      get: { summary: "List saved Wisdom AI chats", security: [{ bearerAuth: [] }], responses: { "200": { description: "Chats" } } },
      post: { summary: "Create Wisdom AI chat", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/wisdom/chats/{id}": {
      get: { summary: "Get Wisdom chat messages", security: [{ bearerAuth: [] }], responses: { "200": { description: "Messages" } } },
      post: { summary: "Append message to Wisdom chat", security: [{ bearerAuth: [] }], responses: { "201": { description: "Appended" } } },
    },
    "/notifications": {
      get: { summary: "List workspace notifications", security: [{ bearerAuth: [] }], responses: { "200": { description: "Notifications" } } },
      patch: { summary: "Mark notifications read", security: [{ bearerAuth: [] }], responses: { "200": { description: "Updated" } } },
    },
    "/webhooks/endpoints": {
      get: { summary: "List outbound webhook endpoints", security: [{ bearerAuth: [] }], responses: { "200": { description: "Endpoints" } } },
      post: { summary: "Create outbound webhook endpoint", security: [{ bearerAuth: [] }], responses: { "201": { description: "Created" } } },
    },
    "/webhooks/{provider}": {
      post: { summary: "Ingest HMAC-verified inbound provider webhook", responses: { "201": { description: "Ingested" } } },
    },
    "/billing/usage": {
      get: { summary: "Get workspace plan limits and usage", security: [{ bearerAuth: [] }], responses: { "200": { description: "Usage" } } },
    },
    "/billing/checkout": {
      post: { summary: "Initiate Stripe checkout", security: [{ bearerAuth: [] }], responses: { "200": { description: "Ready" } } },
    },
    "/billing/webhook": {
      post: { summary: "Handle signed Stripe billing webhook", responses: { "200": { description: "Updated" } } },
    },
    "/worker/run": {
      post: { summary: "Process due scheduled publish jobs", security: [{ bearerAuth: [] }], responses: { "200": { description: "Processed" } } },
    },
    "/audit-logs": {
      get: { summary: "List workspace audit logs", security: [{ bearerAuth: [] }], responses: { "200": { description: "Audit logs" } } },
    },
  },
} as const;
