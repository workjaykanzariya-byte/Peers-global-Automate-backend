ALTER TABLE membership_plans
  ADD COLUMN IF NOT EXISTS duration_days integer CHECK (duration_days BETWEEN 1 AND 3650);

ALTER TABLE workspace_subscriptions
  ADD COLUMN IF NOT EXISTS paid_until timestamptz;

CREATE TABLE IF NOT EXISTS membership_orders (
  order_id text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  plan_key text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  currency text NOT NULL,
  duration_days integer NOT NULL,
  max_members integer NOT NULL,
  max_social_accounts integer NOT NULL,
  payment_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);

CREATE INDEX IF NOT EXISTS membership_orders_workspace
  ON membership_orders(workspace_id, created_at);
