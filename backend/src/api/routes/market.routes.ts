import { Router, type Request, type Response } from "express";
import {
  searchMarketsHandler,
  suggestMarketsHandler,
} from "../controllers/marketSearch.controller";
import {
  getMarketsHandler,
  getMarketByIdHandler,
  getMarketStatsHandler,
  getMarketBetsHandler,
  getMarketOddsHistoryHandler,
  getMarketDisputesHandler,
  createMarketHandler,
} from "../controllers/market.controller";
import { createMarketSchema } from "../schemas/market.schema";
import { walletAuthMiddleware } from "../middleware/walletAuth.middleware";
import { rateLimitMiddleware } from "../middleware/rateLimit.middleware";
import { enforceCreatorBinding } from "../middleware/creatorBinding.middleware";
import { idempotencyMiddleware } from "../middleware/idempotency.middleware";
import { validate } from "../middleware/validate";
import { cacheControl } from "../middleware/cacheControl.middleware";
import { getTrendingMarketsHandler } from "../controllers/trending.controller";
import {
  STREAM_EPOCH,
  currentSequence,
  recordMarketEventDrop,
  registerLiveStream,
  subscribeToMarket,
  type MarketEventPayload,
} from "../../events/marketEvents";
import { getMarketById } from "../../services/market.service";
import { logger } from "../../logger";
import { sseConnections } from "../../metrics";

// B-99 (#1397): search is unauthenticated and runs a full-text query per call,
// so it gets the shared Redis sliding-window limiter.
const searchRateLimiter = rateLimitMiddleware({
  windowMs: 60 * 1000,
  max: 60,
  keyPrefix: "markets:search",
});

const router = Router();

const HEARTBEAT_INTERVAL_MS = 15_000;

/** B-165: reconnect delay advertised to EventSource clients via the `retry:` field. */
const STREAM_RETRY_MS = 2_000;

/**
 * B-167: per-stream local limits. A slow client whose socket buffer grows past
 * MAX_STREAM_BUFFER_BYTES has further updates suppressed (counted as
 * `local_limit`) until it catches up; MAX_PENDING_EVENTS bounds the events
 * queued while the initial snapshot is loading.
 */
const MAX_STREAM_BUFFER_BYTES = 256 * 1024;
const MAX_PENDING_EVENTS = 500;

/** BigInt pool amounts are sent as decimal strings. */
function toJson(data: unknown): string {
  return JSON.stringify(data, (_key, value) =>
    typeof value === "bigint" ? value.toString() : value
  );
}

/** SSE event id: `<epoch>:<seq>`. Only comparable within the same epoch. */
function eventId(seq: number): string {
  return `${STREAM_EPOCH}:${seq}`;
}

/** Maps internal bus event types onto the SSE event names clients subscribe to. */
function sseEventName(type: MarketEventPayload["type"]): string | null {
  if (type === "pool_updated") return "pool";
  if (type === "status_changed") return "status";
  return null;
}

// GET /api/markets/search?q=...  — must come before /:id (#1405 B-107)
router.get(
  "/search",
  searchRateLimiter,
  cacheControl({ maxAge: 5, staleWhileRevalidate: 30 }),
  searchMarketsHandler
);

// B-158 (#1594): autocomplete suggestions. Cheap, but still rate limited.
// Must stay above "/:id" so "suggest" is not read as a market id.
const suggestRateLimiter = rateLimitMiddleware({
  windowMs: 60 * 1000,
  max: 120,
  keyPrefix: "markets:suggest",
});
router.get("/suggest", suggestRateLimiter, suggestMarketsHandler);

// GET  /api/markets
router.get("/", cacheControl({ maxAge: 5, staleWhileRevalidate: 30 }), getMarketsHandler);

// POST /api/markets
// Creator must prove wallet ownership via challenge/response (#1225 B-47).
// Optional Idempotency-Key (B-103) makes client retries safe; it runs after auth
// so keys are scoped to the wallet. Body is validated with zod before the handler.
router.post(
  "/",
  walletAuthMiddleware(),
  idempotencyMiddleware(),
  validate({ body: createMarketSchema }),
  enforceCreatorBinding,
  createMarketHandler
);

// GET /api/markets/:id/stream — Server-Sent Events for live pool/status updates.
//
// Stream protocol (documented in docs/api.md, "Live market stream"):
//   1. `retry:` advertises the reconnect delay.
//   2. `snapshot` (B-166) is always the first event: the market's current state
//      plus `epoch`/`seq`, the sequence position the snapshot reflects.
//   3. `pool` / `status` events follow in order, each with `id: <epoch>:<seq>`.
//      Clients ignore any event whose seq is <= the snapshot seq.
//   4. `shutdown` (B-165) is sent before the server closes the stream; the
//      client reconnects (EventSource does so automatically) and receives a
//      fresh snapshot, so updates missed while disconnected are reconciled.
router.get("/:id/stream", (req: Request, res: Response) => {
  const marketId = req.params.id;
  const lastEventId =
    req.get("Last-Event-ID") ??
    (typeof req.query.lastEventId === "string" ? req.query.lastEventId : undefined);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let closed = false;
  let snapshotSent = false;
  const pending: MarketEventPayload[] = [];

  const isWritable = (): boolean => !closed && !res.writableEnded && !res.destroyed;

  const writeFrame = (event: string, data: unknown, id?: string): void => {
    const idLine = id ? `id: ${id}\n` : "";
    res.write(`${idLine}event: ${event}\ndata: ${toJson(data)}\n\n`);
  };

  // Writes one market update, recording why it was dropped if it cannot be sent.
  const deliver = (payload: MarketEventPayload): void => {
    const name = sseEventName(payload.type);
    if (!name) return;
    if (!isWritable()) {
      recordMarketEventDrop("subscriber_disconnected");
      return;
    }
    if (res.writableLength > MAX_STREAM_BUFFER_BYTES) {
      recordMarketEventDrop("local_limit");
      return;
    }
    writeFrame(name, payload.data, payload.seq !== undefined ? eventId(payload.seq) : undefined);
  };

  // Until the snapshot is written, queue updates so they follow it in order.
  const onMarketEvent = (payload: MarketEventPayload): void => {
    if (snapshotSent) {
      deliver(payload);
      return;
    }
    if (pending.length >= MAX_PENDING_EVENTS) {
      recordMarketEventDrop("local_limit");
      return;
    }
    pending.push(payload);
  };

  // Subscribe before reading the snapshot so no update can fall between them.
  const unsubscribe = subscribeToMarket(marketId, onMarketEvent);
  const snapshotSeq = currentSequence(marketId);

  // Initial comment so clients/proxies open the stream immediately.
  res.write(`retry: ${STREAM_RETRY_MS}\n: connected\n\n`);

  const heartbeat = setInterval(() => {
    if (isWritable()) res.write(": heartbeat\n\n");
  }, HEARTBEAT_INTERVAL_MS);

  sseConnections.inc();

  // Both req and res emit "close"; the guard keeps the cleanup single.
  let unregister: () => void = () => {};
  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    sseConnections.dec();
    clearInterval(heartbeat);
    unsubscribe();
    unregister();
    for (let i = 0; i < pending.length; i += 1) recordMarketEventDrop("subscriber_disconnected");
    pending.length = 0;
  };

  // B-165: shutdown closes the stream after telling the client to reconnect.
  unregister = registerLiveStream((reason) => {
    if (isWritable()) {
      writeFrame("shutdown", { reason, retryMs: STREAM_RETRY_MS });
      res.end();
    }
    cleanup();
  });

  req.on("close", cleanup);
  res.on("close", cleanup);

  // B-166: send the snapshot, then any updates that arrived while it loaded.
  getMarketById(marketId)
    .then((market) => {
      if (!isWritable()) return;
      writeFrame(
        "snapshot",
        {
          marketId,
          epoch: STREAM_EPOCH,
          seq: snapshotSeq,
          reconnect: lastEventId !== undefined,
          lastEventId: lastEventId ?? null,
          market: market
            ? {
                id: market.id,
                status: market.status,
                outcome: market.outcome,
                poolA: market.poolA,
                poolB: market.poolB,
                totalPool: market.totalPool,
                bettingEndsAt: market.bettingEndsAt,
                resolvedAt: market.resolvedAt,
              }
            : null,
        },
        eventId(snapshotSeq)
      );
      snapshotSent = true;
      const queued = pending.splice(0, pending.length);
      for (const payload of queued) deliver(payload);
    })
    .catch((err: unknown) => {
      // Without a snapshot the client cannot reconcile, so end the stream and
      // let it reconnect after `retry` ms rather than stream unanchored updates.
      logger.warn({ err, marketId }, "market stream snapshot failed; closing stream");
      if (isWritable()) res.end();
      cleanup();
    });
});

// GET /api/markets/trending?window=1h|24h|7d&limit= — must come before /:id so it
// is not read as a market id (#1572 B-136)
router.get("/trending", getTrendingMarketsHandler);

// GET /api/markets/:id
router.get("/:id", cacheControl({ maxAge: 5, staleWhileRevalidate: 30 }), getMarketByIdHandler);

// GET /api/markets/:id/stats
router.get(
  "/:id/stats",
  cacheControl({ maxAge: 5, staleWhileRevalidate: 30 }),
  getMarketStatsHandler
);

// GET /api/markets/:id/bets
router.get(
  "/:id/bets",
  cacheControl({ maxAge: 5, staleWhileRevalidate: 30 }),
  getMarketBetsHandler
);

// GET /api/markets/:id/odds-history?interval=5m|1h
router.get(
  "/:id/odds-history",
  cacheControl({ maxAge: 5, staleWhileRevalidate: 30 }),
  getMarketOddsHistoryHandler
);

// GET /api/markets/:id/disputes?page=&limit=  (B-144 #1580)
router.get("/:id/disputes", getMarketDisputesHandler);

export default router;
