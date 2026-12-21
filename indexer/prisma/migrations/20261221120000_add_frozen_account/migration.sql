CREATE TABLE IF NOT EXISTS "FrozenAccount" (
  "id" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "ledger" INTEGER NOT NULL,
  "freezeTxHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FrozenAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FrozenAccount_address_key" ON "FrozenAccount"("address");
