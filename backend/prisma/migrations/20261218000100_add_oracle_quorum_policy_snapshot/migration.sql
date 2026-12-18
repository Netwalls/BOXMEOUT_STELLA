-- B-182 (#1735): policy snapshot recorded when a quorum decision is confirmed.
-- Nullable and intentionally not backfilled: today's configuration is not
-- evidence of the threshold that applied to older decisions.
ALTER TABLE "OracleResult" ADD COLUMN "quorumThreshold" INTEGER,
ADD COLUMN "quorumAgreeingReports" INTEGER;
