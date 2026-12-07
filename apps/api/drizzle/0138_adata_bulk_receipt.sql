-- IMBC-07 / GEN-08: private idempotency receipt; no BIN, provider response or request body.
CREATE TABLE adata_bulk_receipt (
  request_key uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES user_accounts(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  confirmation_hash text NOT NULL CHECK (confirmation_hash ~ '^[a-f0-9]{64}$'),
  queued integer NOT NULL CHECK (queued > 0),
  remaining integer NOT NULL CHECK (remaining >= 0),
  quota_limit integer NOT NULL CHECK (quota_limit >= queued + remaining),
  used integer NOT NULL CHECK (used >= 0),
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);
--> statement-breakpoint
-- Priority is never a paid allowance. Include the pre-existing queue as well as this accepted batch.
CREATE TABLE adata_bulk_priority (
  request_key uuid NOT NULL REFERENCES adata_bulk_receipt(request_key),
  period_start date NOT NULL,
  -- Logical references: taking FK locks on other workers' attempts while holding the admission lock would invert lock order.
  -- The live-state join makes deleted/terminal intents inert. No identity data is stored here.
  attempt_id uuid,
  journal_id uuid,
  requested_at timestamptz,
  CHECK ((attempt_id IS NOT NULL AND requested_at IS NOT NULL AND journal_id IS NULL)
      OR (journal_id IS NOT NULL AND requested_at IS NULL AND attempt_id IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX adata_bulk_attempt_priority ON adata_bulk_priority(period_start,attempt_id,requested_at)
 WHERE attempt_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX adata_bulk_journal_priority ON adata_bulk_priority(period_start,journal_id) WHERE journal_id IS NOT NULL;
