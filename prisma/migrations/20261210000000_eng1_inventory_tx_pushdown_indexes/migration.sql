-- ENG-1: Composite indexes for database-level filtering, sorting, and cursor pagination
-- on inventory_transactions without touching stock_balances NULLS NOT DISTINCT constraint.

CREATE INDEX IF NOT EXISTS "inventory_transactions_partId_transactionDate_idx"
  ON "inventory_transactions" ("partId", "transactionDate" DESC);

CREATE INDEX IF NOT EXISTS "inventory_transactions_postingStatus_transactionDate_idx"
  ON "inventory_transactions" ("postingStatus", "transactionDate" DESC);
