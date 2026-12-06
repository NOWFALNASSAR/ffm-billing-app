-- Fresh Control v25 — budget by % share, expense ledgers. Run ONCE in Neon before v25 goes live.
ALTER TABLE parties ADD COLUMN IF NOT EXISTS budget_share numeric(5,2) NOT NULL DEFAULT 0;
ALTER TABLE parties DROP CONSTRAINT IF EXISTS parties_kind_check;
ALTER TABLE parties ADD CONSTRAINT parties_kind_check CHECK (kind IN ('supplier','customer','expense'));
SELECT 'v25 migration done' AS result;
