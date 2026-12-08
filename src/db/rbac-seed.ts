export const ROLE_DEFINITIONS = [
  {
    key: "owner",
    name: "Owner",
    description: "Full administrative, billing, security, and workspace control.",
  },
  {
    key: "admin",
    name: "Admin",
    description: "Manage workspace members, roles, social accounts, and settings.",
  },
  {
    key: "manager",
    name: "Manager",
    description: "Manage content, approvals, inbox, analytics, and team workflows.",
  },
  {
    key: "publisher",
    name: "Publisher",
    description: "Create, edit, schedule, and publish approved content.",
  },
  {
    key: "approver",
    name: "Approver",
    description: "Review, approve, or reject pending content submissions.",
  },
  {
    key: "inbox_agent",
    name: "Inbox Agent",
    description: "Respond to, assign, tag, and resolve supported inbox conversations.",
  },
  {
    key: "analyst",
    name: "Analyst",
    description: "View analytics dashboards, listening streams, and export reports.",
  },
  {
    key: "read_only",
    name: "Read-only",
    description: "View workspace content and dashboards without write access.",
  },
] as const;

export type RoleKey = (typeof ROLE_DEFINITIONS)[number]["key"];

export const PERMISSION_DEFINITIONS = [
  { key: "workspace.read", description: "Read workspace details and members" },
  { key: "workspace.manage", description: "Update workspace settings and members" },
  { key: "roles.manage", description: "Assign and update member roles" },
  { key: "social.read", description: "View connected social accounts" },
  { key: "social.manage", description: "Connect, disconnect, and configure social accounts" },
  { key: "content.read", description: "View posts, calendar, and media library" },
  { key: "content.write", description: "Create and edit drafts and media" },
  { key: "content.publish", description: "Schedule and publish posts" },
  { key: "approvals.decide", description: "Approve or reject pending posts" },
  { key: "inbox.read", description: "View supported inbox conversations" },
  { key: "inbox.reply", description: "Reply to and manage inbox conversations" },
  { key: "analytics.read", description: "View analytics and listening" },
  { key: "analytics.export", description: "Export analytics reports" },
  { key: "audit.read", description: "View workspace audit logs" },
] as const;

export type PermissionKey = (typeof PERMISSION_DEFINITIONS)[number]["key"];

export const ROLE_PERMISSION_MAP: Record<RoleKey, PermissionKey[]> = {
  owner: PERMISSION_DEFINITIONS.map((p) => p.key),
  admin: [
    "workspace.read",
    "workspace.manage",
    "roles.manage",
    "social.read",
    "social.manage",
    "content.read",
    "content.write",
    "content.publish",
    "approvals.decide",
    "inbox.read",
    "inbox.reply",
    "analytics.read",
    "analytics.export",
    "audit.read",
  ],
  manager: [
    "workspace.read",
    "social.read",
    "content.read",
    "content.write",
    "content.publish",
    "approvals.decide",
    "inbox.read",
    "inbox.reply",
    "analytics.read",
    "analytics.export",
  ],
  publisher: [
    "workspace.read",
    "social.read",
    "content.read",
    "content.write",
    "content.publish",
    "analytics.read",
  ],
  approver: [
    "workspace.read",
    "social.read",
    "content.read",
    "approvals.decide",
    "analytics.read",
  ],
  inbox_agent: ["workspace.read", "social.read", "inbox.read", "inbox.reply"],
  analyst: ["workspace.read", "social.read", "content.read", "analytics.read", "analytics.export"],
  read_only: ["workspace.read", "social.read", "content.read", "inbox.read", "analytics.read"],
};
