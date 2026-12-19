-- #1748 (B-195): pause metadata on outbound webhook endpoints
-- #1745 (B-192): last attempt time and sanitized failure category on deliveries

-- AlterTable
ALTER TABLE "WebhookEndpoint" ADD COLUMN "pausedAt" TIMESTAMP(3),
ADD COLUMN "pauseReason" TEXT;

-- AlterTable
ALTER TABLE "WebhookDelivery" ADD COLUMN "failureCategory" TEXT,
ADD COLUMN "lastAttemptAt" TIMESTAMP(3);
