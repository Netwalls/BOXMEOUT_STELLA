-- B-191 (#1744): freshness timestamp for the market projection.
-- Existing rows are stamped with the migration time.
ALTER TABLE "Market" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- B-188 (#1741): wallet-scoped unread count.
CREATE INDEX "Notification_address_readAt_idx" ON "Notification"("address", "readAt");

-- B-190 (#1743): bounded pruning of read notifications.
CREATE INDEX "Notification_readAt_idx" ON "Notification"("readAt");
