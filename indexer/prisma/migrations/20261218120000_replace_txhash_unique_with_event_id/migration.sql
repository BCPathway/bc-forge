-- Replace per-transaction txHash unique constraints with per-event eventId
-- unique constraints so multi-event transactions (e.g. batch_mint, split
-- payouts) persist all emitted events (#1567).

ALTER TABLE "Mint" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "Mint" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "Mint" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "Mint_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Mint_eventId_key" ON "Mint"("eventId");
CREATE INDEX IF NOT EXISTS "Mint_txHash_idx" ON "Mint"("txHash");

ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "Transfer" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "Transfer" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "Transfer_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Transfer_eventId_key" ON "Transfer"("eventId");
CREATE INDEX IF NOT EXISTS "Transfer_txHash_idx" ON "Transfer"("txHash");

ALTER TABLE "Burn" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "Burn" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "Burn" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "Burn_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Burn_eventId_key" ON "Burn"("eventId");
CREATE INDEX IF NOT EXISTS "Burn_txHash_idx" ON "Burn"("txHash");

ALTER TABLE "VaultDeposit" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "VaultDeposit" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "VaultDeposit" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "VaultDeposit_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "VaultDeposit_eventId_key" ON "VaultDeposit"("eventId");
CREATE INDEX IF NOT EXISTS "VaultDeposit_txHash_idx" ON "VaultDeposit"("txHash");

ALTER TABLE "WrapperUpdate" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "WrapperUpdate" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "WrapperUpdate" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "WrapperUpdate_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "WrapperUpdate_eventId_key" ON "WrapperUpdate"("eventId");
CREATE INDEX IF NOT EXISTS "WrapperUpdate_txHash_idx" ON "WrapperUpdate"("txHash");

ALTER TABLE "VestingClaim" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "VestingClaim" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "VestingClaim" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "VestingClaim_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "VestingClaim_eventId_key" ON "VestingClaim"("eventId");
CREATE INDEX IF NOT EXISTS "VestingClaim_txHash_idx" ON "VestingClaim"("txHash");

ALTER TABLE "SplitDistribution" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "SplitDistribution" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "SplitDistribution" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "SplitDistribution_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "SplitDistribution_eventId_key" ON "SplitDistribution"("eventId");
CREATE INDEX IF NOT EXISTS "SplitDistribution_txHash_idx" ON "SplitDistribution"("txHash");

ALTER TABLE "SplitFailure" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "SplitFailure" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "SplitFailure" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "SplitFailure_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "SplitFailure_eventId_key" ON "SplitFailure"("eventId");
CREATE INDEX IF NOT EXISTS "SplitFailure_txHash_idx" ON "SplitFailure"("txHash");

ALTER TABLE "VaultWithdrawal" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "VaultWithdrawal" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "VaultWithdrawal" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "VaultWithdrawal_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "VaultWithdrawal_eventId_key" ON "VaultWithdrawal"("eventId");
CREATE INDEX IF NOT EXISTS "VaultWithdrawal_txHash_idx" ON "VaultWithdrawal"("txHash");

ALTER TABLE "VaultClaim" ADD COLUMN IF NOT EXISTS "eventId" TEXT;
UPDATE "VaultClaim" SET "eventId" = "txHash" || ':' || "id" WHERE "eventId" IS NULL;
ALTER TABLE "VaultClaim" ALTER COLUMN "eventId" SET NOT NULL;
DROP INDEX IF EXISTS "VaultClaim_txHash_key";
CREATE UNIQUE INDEX IF NOT EXISTS "VaultClaim_eventId_key" ON "VaultClaim"("eventId");
CREATE INDEX IF NOT EXISTS "VaultClaim_txHash_idx" ON "VaultClaim"("txHash");
