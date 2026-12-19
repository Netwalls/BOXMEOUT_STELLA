-- B-175 (#1728): resolution job lifecycle history

-- CreateEnum
CREATE TYPE "ResolutionJobState" AS ENUM ('Queued', 'Submitted', 'Failed', 'Retried');

-- CreateTable
CREATE TABLE "ResolutionJobEvent" (
    "id" SERIAL NOT NULL,
    "marketId" TEXT NOT NULL,
    "state" "ResolutionJobState" NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResolutionJobEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResolutionJobEvent_marketId_id_idx" ON "ResolutionJobEvent"("marketId", "id");

-- AddForeignKey
ALTER TABLE "ResolutionJobEvent" ADD CONSTRAINT "ResolutionJobEvent_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE CASCADE ON UPDATE CASCADE;
