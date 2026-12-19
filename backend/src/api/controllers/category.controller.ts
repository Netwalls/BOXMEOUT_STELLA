/**
 * Admin handlers for category ordering (B-199 #1752):
 *   GET  /api/admin/categories          -> categories in stable display order
 *   POST /api/admin/categories/reorder  -> bulk, atomic reorder
 */
import type { Request, Response } from "express";
import { logger } from "../../logger";
import {
  CategoryReorderError,
  listCategoriesInOrder,
  reorderCategories,
} from "../../services/category.service";
import { fail, ok } from "../response";

export async function listCategoriesHandler(_req: Request, res: Response): Promise<void> {
  try {
    ok(res, await listCategoriesInOrder());
  } catch (err) {
    logger.error({ err }, "listCategoriesHandler failed");
    fail(res, 500, "INTERNAL_ERROR", "Failed to list categories");
  }
}

export async function reorderCategoriesHandler(req: Request, res: Response): Promise<void> {
  const { categoryIds } = req.body as { categoryIds: string[] };
  try {
    const categories = await reorderCategories(categoryIds);
    ok(res, categories);
  } catch (err) {
    if (err instanceof CategoryReorderError) {
      fail(res, 400, "INVALID_CATEGORY_IDS", err.message, { details: { missingIds: err.missingIds } });
      return;
    }
    logger.error({ err }, "reorderCategoriesHandler failed");
    fail(res, 500, "INTERNAL_ERROR", "Failed to reorder categories");
  }
}
