import type { Request, Response } from "express";
import { z } from "zod";
import { logger } from "../../logger";
import * as notificationService from "../../services/notification.service";
import { ok, fail } from "../response";

const listQuerySchema = z.object({
  unread: z.enum(["true", "false"]).optional(),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(notificationService.NOTIFICATION_MAX_PAGE_SIZE)
    .optional(),
});

// B-189 (#1742): `throughId` / `throughCreatedAt` mark read up to a watermark.
// At most one of ids, throughId and throughCreatedAt may be given.
const readBodySchema = z
  .object({
    ids: z.array(z.string().min(1).max(64)).min(1).max(100).optional(),
    throughId: z.string().min(1).max(64).optional(),
    throughCreatedAt: z.string().datetime({ offset: true }).optional(),
  })
  .refine(
    (body) =>
      [body.ids, body.throughId, body.throughCreatedAt].filter((v) => v !== undefined).length <= 1,
    { message: "Provide at most one of ids, throughId or throughCreatedAt" }
  );

/** GET /api/users/:address/notifications?unread=true&cursor=&limit= */
export async function getNotificationsHandler(req: Request, res: Response): Promise<void> {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    fail(res, 400, "VALIDATION_ERROR", "Validation failed", { details: parsed.error.flatten() });
    return;
  }

  try {
    const page = await notificationService.listNotifications(req.params.address, {
      unreadOnly: parsed.data.unread === "true",
      cursor: parsed.data.cursor,
      limit: parsed.data.limit,
    });
    ok(res, page.items, { meta: { nextCursor: page.nextCursor } });
  } catch (err) {
    logger.error({ err }, "Failed to list notifications");
    fail(res, 500, "INTERNAL_ERROR", "Internal server error");
  }
}

/** GET /api/users/:address/notifications/unread-count (#1741 B-188) */
export async function getUnreadCountHandler(req: Request, res: Response): Promise<void> {
  try {
    const unread = await notificationService.countUnreadNotifications(req.params.address);
    ok(res, { unread });
  } catch (err) {
    logger.error({ err }, "Failed to count unread notifications");
    fail(res, 500, "INTERNAL_ERROR", "Internal server error");
  }
}

/**
 * POST /api/users/:address/notifications/read
 * body: { ids?: string[] } | { throughId: string } | { throughCreatedAt: ISO-8601 }
 * Omit every field to mark all unread rows. A watermark (#1742 B-189) leaves
 * rows created after it unread.
 */
export async function markNotificationsReadHandler(req: Request, res: Response): Promise<void> {
  const parsed = readBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    fail(res, 400, "VALIDATION_ERROR", "Validation failed", { details: parsed.error.flatten() });
    return;
  }

  try {
    const { ids, throughId, throughCreatedAt } = parsed.data;
    let updated: number;
    if (throughId !== undefined) {
      updated = await notificationService.markNotificationsReadThrough(req.params.address, {
        throughId,
      });
    } else if (throughCreatedAt !== undefined) {
      updated = await notificationService.markNotificationsReadThrough(req.params.address, {
        throughCreatedAt: new Date(throughCreatedAt),
      });
    } else {
      updated = await notificationService.markNotificationsRead(req.params.address, ids);
    }
    ok(res, { updated });
  } catch (err) {
    if (err instanceof notificationService.NotificationWatermarkNotFoundError) {
      fail(res, 404, "NOT_FOUND", err.message);
      return;
    }
    logger.error({ err }, "Failed to mark notifications read");
    fail(res, 500, "INTERNAL_ERROR", "Internal server error");
  }
}
