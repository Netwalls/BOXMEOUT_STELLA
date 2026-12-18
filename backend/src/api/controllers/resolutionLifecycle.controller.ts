/**
 * B-175 (#1728): read-only resolution job lifecycle history.
 *   GET /api/admin/markets/:id/resolution-lifecycle?cursor=&limit=
 *
 * Returns queued / submitted / failed / retried transitions, oldest first,
 * with cursor pagination. Provider error details are never included.
 */
import type { Request, Response } from "express";
import { logger } from "../../logger";
import { getResolutionLifecycle } from "../../services/resolution.service";
import { cursorMeta } from "../schemas/pagination";
import { fail, ok } from "../response";

export async function getResolutionLifecycleHandler(req: Request, res: Response): Promise<void> {
  const marketId = String(req.params.id);
  const { cursor, limit } = req.query as { cursor?: string; limit?: number | string };

  try {
    const page = await getResolutionLifecycle(marketId, {
      cursor: cursor || undefined,
      limit: limit === undefined ? undefined : Number(limit),
    });
    ok(res, page.items, { meta: { ...cursorMeta(page.nextCursor) } });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "NOT_FOUND") {
      fail(res, 404, "NOT_FOUND", "Market not found");
      return;
    }
    if (code === "INVALID_CURSOR") {
      fail(res, 400, "INVALID_CURSOR", "Invalid cursor");
      return;
    }
    logger.error({ err, marketId }, "getResolutionLifecycleHandler failed");
    fail(res, 500, "INTERNAL_ERROR", "Failed to load resolution lifecycle");
  }
}
