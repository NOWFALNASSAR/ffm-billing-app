-- Fresh Control v24 — purchase budget. Run ONCE in Neon (SQL Editor) before opening v24.
-- Safe for the running app: it only adds new columns.

-- Shop-wide purchase budget. 0 means "no limit" for that period.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS budget_on      boolean       NOT NULL DEFAULT false;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS budget_daily   numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS budget_weekly  numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS budget_monthly numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS budget_pct     numeric(5,2)  NOT NULL DEFAULT 70;

-- Supplier-wise purchase budget. 0 means "no limit" for that period.
ALTER TABLE parties ADD COLUMN IF NOT EXISTS budget_daily   numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS budget_weekly  numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS budget_monthly numeric(14,2) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS entries_purchase_date_idx ON entries (biz_date, party_id) WHERE type = 'purchase';

SELECT 'v24 migration done' AS result;
