-- B-199 (#1752): stable admin-defined category order
ALTER TABLE "Category" ADD COLUMN "order" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "Category_order_idx" ON "Category"("order");
