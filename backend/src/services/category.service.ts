/**
 * CategoryService
 *
 * B-199 (#1752): operator-defined category display order must survive
 * process restarts and repeated reads, so it is persisted on the `order`
 * column instead of relying on insertion order (which Postgres never
 * guarantees without an ORDER BY, and which is not stable across restarts
 * anyway).
 */
import { Category } from "@prisma/client";
import { db } from "../db";
import { logger } from "../logger";

export class CategoryReorderError extends Error {
  constructor(message: string, public readonly missingIds: string[] = []) {
    super(message);
    this.name = "CategoryReorderError";
  }
}

/**
 * Returns non-deleted categories in their stable display order.
 * Ties on `order` (e.g. untouched rows that default to 0) break
 * deterministically on `id` so repeated reads are never reordered by chance.
 */
export async function listCategoriesInOrder(): Promise<Category[]> {
  return db.category.findMany({
    where: { deletedAt: null },
    orderBy: [{ order: "asc" }, { id: "asc" }],
  });
}

/**
 * Persists a full reorder: `categoryIds[i]` gets `order = i`.
 *
 * - Every id must reference an existing, non-deleted category — an unknown
 *   or soft-deleted id fails the whole operation (CategoryReorderError lists
 *   the offending ids) rather than silently reordering a partial set.
 * - All updates run inside a single transaction, so a concurrent reader
 *   never observes a half-applied order, and a failure rolls back cleanly.
 */
export async function reorderCategories(categoryIds: string[]): Promise<Category[]> {
  return db.$transaction(async (tx) => {
    const existing = await tx.category.findMany({
      where: { id: { in: categoryIds }, deletedAt: null },
      select: { id: true },
    });
    const existingIds = new Set(existing.map((c) => c.id));
    const missingIds = categoryIds.filter((id) => !existingIds.has(id));

    if (missingIds.length > 0) {
      throw new CategoryReorderError(
        `unknown or deleted category id(s): ${missingIds.join(", ")}`,
        missingIds,
      );
    }

    await Promise.all(
      categoryIds.map((id, index) =>
        tx.category.update({ where: { id }, data: { order: index } }),
      ),
    );

    logger.info({ count: categoryIds.length }, "categories reordered");

    return tx.category.findMany({
      where: { deletedAt: null },
      orderBy: [{ order: "asc" }, { id: "asc" }],
    });
  });
}
