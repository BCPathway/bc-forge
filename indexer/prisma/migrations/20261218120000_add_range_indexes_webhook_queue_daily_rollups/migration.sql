CREATE INDEX IF NOT EXISTS "Mint_ledger_idx" ON "Mint"("ledger");
CREATE INDEX IF NOT EXISTS "Mint_createdAt_id_idx" ON "Mint"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "Transfer_ledger_idx" ON "Transfer"("ledger");
CREATE INDEX IF NOT EXISTS "Transfer_createdAt_id_idx" ON "Transfer"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "Burn_ledger_idx" ON "Burn"("ledger");
CREATE INDEX IF NOT EXISTS "Burn_createdAt_id_idx" ON "Burn"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "VaultDeposit_ledger_idx" ON "VaultDeposit"("ledger");
CREATE INDEX IF NOT EXISTS "VaultDeposit_createdAt_id_idx" ON "VaultDeposit"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "WrapperUpdate_ledger_idx" ON "WrapperUpdate"("ledger");
CREATE INDEX IF NOT EXISTS "WrapperUpdate_createdAt_id_idx" ON "WrapperUpdate"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "VestingClaim_ledger_idx" ON "VestingClaim"("ledger");
CREATE INDEX IF NOT EXISTS "VestingClaim_createdAt_id_idx" ON "VestingClaim"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "SplitDistribution_ledger_idx" ON "SplitDistribution"("ledger");
CREATE INDEX IF NOT EXISTS "SplitDistribution_createdAt_id_idx" ON "SplitDistribution"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "SplitFailure_ledger_idx" ON "SplitFailure"("ledger");
CREATE INDEX IF NOT EXISTS "SplitFailure_createdAt_id_idx" ON "SplitFailure"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "VaultWithdrawal_ledger_idx" ON "VaultWithdrawal"("ledger");
CREATE INDEX IF NOT EXISTS "VaultWithdrawal_createdAt_id_idx" ON "VaultWithdrawal"("createdAt", "id");
CREATE INDEX IF NOT EXISTS "VaultClaim_ledger_idx" ON "VaultClaim"("ledger");
CREATE INDEX IF NOT EXISTS "VaultClaim_createdAt_id_idx" ON "VaultClaim"("createdAt", "id");

CREATE TABLE IF NOT EXISTS "WebhookDelivery" (
  "id" TEXT NOT NULL,
  "webhookId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "lastError" TEXT,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WebhookDelivery_webhookId_fkey" FOREIGN KEY ("webhookId")
    REFERENCES "Webhook"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "WebhookDelivery_status_nextAttemptAt_idx"
  ON "WebhookDelivery"("status", "nextAttemptAt");

CREATE TABLE IF NOT EXISTS "DailySupplySnapshot" (
  "day" TIMESTAMP(3) NOT NULL,
  "supply" TEXT NOT NULL,
  "ledger" INTEGER NOT NULL,
  CONSTRAINT "DailySupplySnapshot_pkey" PRIMARY KEY ("day")
);

CREATE TABLE IF NOT EXISTS "DailyActiveUsers" (
  "day" TIMESTAMP(3) NOT NULL,
  "activeUsers" INTEGER NOT NULL,
  "ledger" INTEGER NOT NULL,
  CONSTRAINT "DailyActiveUsers_pkey" PRIMARY KEY ("day")
);
