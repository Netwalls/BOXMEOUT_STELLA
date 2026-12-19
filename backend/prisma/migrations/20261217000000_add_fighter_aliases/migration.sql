-- B-200 (#1753): bounded alias list for fighters, used by market search/suggest

-- AlterTable
ALTER TABLE "Fighter" ADD COLUMN "aliases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
