-- #1723 B-170: bounded quarantine for events with a schema version newer than the decoder supports

-- CreateTable
CREATE TABLE "QuarantinedEvent" (
    "id" SERIAL NOT NULL,
    "txHash" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "supportedVersion" INTEGER NOT NULL,
    "body" JSONB NOT NULL,
    "quarantinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuarantinedEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "QuarantinedEvent_txHash_eventType_key" ON "QuarantinedEvent"("txHash", "eventType");

-- CreateIndex
CREATE INDEX "QuarantinedEvent_quarantinedAt_idx" ON "QuarantinedEvent"("quarantinedAt");
