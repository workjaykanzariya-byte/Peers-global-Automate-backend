CREATE TABLE IF NOT EXISTS membership_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_key text NOT NULL UNIQUE CHECK (btrim(plan_key) <> ''),
  status text NOT NULL DEFAULT 'active' CHECK (btrim(status) <> ''),
  max_members integer NOT NULL DEFAULT 3 CHECK (max_members >= 0),
  max_social_accounts integer NOT NULL DEFAULT 5 CHECK (max_social_accounts >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE membership_plans
  ADD COLUMN IF NOT EXISTS price numeric(12, 2) CHECK (price >= 0),
  ADD COLUMN IF NOT EXISTS currency text CHECK (currency ~ '^[A-Z]{3}$');
