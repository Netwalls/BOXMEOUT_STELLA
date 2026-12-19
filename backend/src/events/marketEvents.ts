import { guardRedis } from "../lib/redis-guard";
import { EventEmitter } from "events";
import { randomBytes } from "crypto";
import { marketEventsDroppedTotal, marketEventsPublishedTotal } from "../metrics";

export type MarketEventType = "bet_placed" | "market_resolved" | "pool_updated" | "status_changed";

export interface MarketEventPayload {
  marketId: string;
  type: MarketEventType;
  data: Record<string, unknown>;
  /**
   * B-166: Per-market sequence number assigned by this instance when the event
   * is delivered on the local bus. Strictly increasing per market within one
   * `STREAM_EPOCH`, so stream subscribers can order and de-duplicate events.
   */
  seq?: number;
}

/**
 * B-167: Why a realtime update did not reach a subscriber. Kept to this fixed
 * set so the `market_events_dropped_total{reason}` label stays low-cardinality.
 */
export type MarketEventDropReason = "subscriber_disconnected" | "publish_failed" | "local_limit";

export function recordMarketEventDrop(reason: MarketEventDropReason): void {
  marketEventsDroppedTotal.inc({ reason });
}

// Shared bus: indexer event handlers publish here, and the SSE endpoint
// subscribes per marketId — both sides consume the same event stream.
export const marketEventBus = new EventEmitter();
marketEventBus.setMaxListeners(0);

function channel(marketId: string): string {
  return `market:${marketId}`;
}

// ─── Sequencing (B-166) ───────────────────────────────────────────────────────

/**
 * Identifies this process's sequence space. Sequence numbers are only
 * comparable within one epoch: a client that reconnects to a different
 * instance (or after a restart) sees a new epoch and must rely on the snapshot.
 */
export const STREAM_EPOCH = randomBytes(6).toString("hex");

const sequences = new Map<string, number>();

function nextSequence(marketId: string): number {
  const next = (sequences.get(marketId) ?? 0) + 1;
  sequences.set(marketId, next);
  return next;
}

/** Last sequence number assigned for a market on this instance (0 if none). */
export function currentSequence(marketId: string): number {
  return sequences.get(marketId) ?? 0;
}

/** Test helper: reset all per-market sequence counters. */
export function resetSequencesForTesting(): void {
  sequences.clear();
}

/**
 * Delivers an already-built payload to local listeners, stamping the next
 * sequence number. Listener errors are isolated so one broken subscriber
 * cannot stop delivery to the others; each failure counts as publish_failed.
 */
function deliverLocal(payload: MarketEventPayload): void {
  const stamped: MarketEventPayload = { ...payload, seq: nextSequence(payload.marketId) };
  marketEventsPublishedTotal.inc({ type: stamped.type });

  for (const listener of marketEventBus.listeners(channel(stamped.marketId))) {
    try {
      (listener as (p: MarketEventPayload) => void)(stamped);
    } catch {
      recordMarketEventDrop("publish_failed");
    }
  }
}

export function publishMarketEvent(
  marketId: string,
  type: MarketEventType,
  data: Record<string, unknown>
): void {
  deliverLocal({ marketId, type, data });
}

export function subscribeToMarket(
  marketId: string,
  listener: (payload: MarketEventPayload) => void
): () => void {
  marketEventBus.on(channel(marketId), listener);
  return () => marketEventBus.off(channel(marketId), listener);
}

// Redis pub/sub fan-out so events published on one instance reach SSE
// subscribers connected to any other instance. The publisher/subscriber
// clients are injected to avoid a hard dependency on a specific Redis setup.
export interface MarketEventRedisClients {
  publisher: { publish(channel: string, message: string): Promise<unknown> };
  subscriber: {
    subscribe(channel: string): Promise<unknown>;
    unsubscribe(channel: string): Promise<unknown>;
    on(event: "message", listener: (channel: string, message: string) => void): unknown;
    off(event: "message", listener: (channel: string, message: string) => void): unknown;
  };
}

let redisClients: MarketEventRedisClients | null = null;

// Wire the Redis clients used for cross-instance delivery. Call once at
// startup; passing null disables the Redis fan-out (single-instance mode).
export function configureMarketEventRedis(clients: MarketEventRedisClients | null): void {
  redisClients = clients;
}

function redisChannel(marketId: string): string {
  return `market-events:${marketId}`;
}

const PUBLISH_FAILED = Symbol("publish_failed");

// Publish locally and, when Redis is configured, fan out to other instances.
export function publishMarketEventDistributed(
  marketId: string,
  type: MarketEventType,
  data: Record<string, unknown>
): void {
  publishMarketEvent(marketId, type, data);
  if (redisClients) {
    const payload: MarketEventPayload = { marketId, type, data };
    const { publisher } = redisClients;
    // Best-effort: local listeners already received the event. An unhandled rejection
    // here would crash the process, so the publish goes through the guard (#1590).
    void guardRedis<unknown>(
      "sse",
      () => publisher.publish(redisChannel(marketId), JSON.stringify(payload)),
      PUBLISH_FAILED
    ).then((result) => {
      if (result === PUBLISH_FAILED) recordMarketEventDrop("publish_failed");
    });
  }
}

// Subscribe to a market's events from both the local bus and Redis. Returns a
// cleanup function that removes the local listener and the Redis subscription.
export function subscribeToMarketDistributed(
  marketId: string,
  listener: (payload: MarketEventPayload) => void
): () => void {
  const unsubscribeLocal = subscribeToMarket(marketId, listener);

  if (!redisClients) {
    return unsubscribeLocal;
  }

  const clients = redisClients;
  const target = redisChannel(marketId);
  const onMessage = (incomingChannel: string, message: string): void => {
    if (incomingChannel !== target) return;
    let parsed: MarketEventPayload;
    try {
      parsed = JSON.parse(message) as MarketEventPayload;
    } catch {
      // Ignore malformed cross-instance payloads.
      return;
    }
    try {
      // Sequence numbers are per instance, so stamp the remote event locally.
      listener({ ...parsed, seq: nextSequence(marketId) });
    } catch {
      recordMarketEventDrop("publish_failed");
    }
  };

  clients.subscriber.on("message", onMessage);
  void clients.subscriber.subscribe(target);

  return () => {
    unsubscribeLocal();
    clients.subscriber.off("message", onMessage);
    void clients.subscriber.unsubscribe(target);
  };
}

// ─── Live stream registry (B-165) ─────────────────────────────────────────────

/**
 * Closes one live stream. Implementations must release the stream's heartbeat
 * timer and bus subscription, and end the HTTP response.
 */
export type LiveStreamCloser = (reason: "shutdown") => void;

const liveStreams = new Set<LiveStreamCloser>();

/**
 * Tracks an open live stream so shutdown can close it. Returns a function that
 * stops tracking it; call that from the stream's own cleanup.
 */
export function registerLiveStream(close: LiveStreamCloser): () => void {
  liveStreams.add(close);
  return () => {
    liveStreams.delete(close);
  };
}

/** Number of live streams currently tracked on this instance. */
export function liveStreamCount(): number {
  return liveStreams.size;
}

/**
 * Closes every tracked live stream and returns how many were closed. Each
 * closer is expected to unregister itself; any that does not is dropped here
 * so the count always returns to zero.
 */
export function closeAllLiveStreams(): number {
  const streams = [...liveStreams];
  for (const close of streams) {
    try {
      close("shutdown");
    } catch {
      // A stream whose socket is already gone may throw on write; keep going.
    }
    liveStreams.delete(close);
  }
  return streams.length;
}
