CREATE TABLE "VestingSchedule" (
    "id" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "beneficiary" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "cliffLedger" BIGINT NOT NULL,
    "endLedger" BIGINT NOT NULL,
    "revocable" BOOLEAN NOT NULL,
    "ledger" INTEGER NOT NULL,
    "txHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VestingSchedule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SplitInvoice" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "totalAmount" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "txHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SplitInvoice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VestingSchedule_scheduleId_key" ON "VestingSchedule"("scheduleId");
CREATE INDEX "VestingSchedule_createdAt_id_idx" ON "VestingSchedule"("createdAt", "id");
CREATE INDEX "VestingSchedule_ledger_idx" ON "VestingSchedule"("ledger");

CREATE UNIQUE INDEX "SplitInvoice_invoiceId_key" ON "SplitInvoice"("invoiceId");
CREATE INDEX "SplitInvoice_createdAt_id_idx" ON "SplitInvoice"("createdAt", "id");
CREATE INDEX "SplitInvoice_ledger_idx" ON "SplitInvoice"("ledger");
