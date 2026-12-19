-- B-180 (#1733): provider update timestamp for stale-result guarding.
-- Nullable: existing candidates have no provider metadata and are never replaced.
ALTER TABLE "OracleResult" ADD COLUMN "providerReportedAt" TIMESTAMP(3);
