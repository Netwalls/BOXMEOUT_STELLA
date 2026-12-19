/**
 * B-164: Draining HTTP work during rolling shutdowns.
 *
 * On SIGTERM the instance:
 *   1. marks itself unready, so GET /ready answers 503 and the load balancer
 *      stops routing new traffic here;
 *   2. stops accepting connections (server.close) and answers any request that
 *      still arrives on a kept-alive socket with 503 + `Connection: close`;
 *   3. waits for in-flight requests to finish, up to a configured deadline,
 *      then destroys whatever sockets remain;
 *   4. only then closes dependencies (BullMQ, Prisma, Redis) — see index.ts.
 *
 * Long-lived SSE streams are not counted as in-flight work; they are closed
 * explicitly beforehand (B-165, see events/marketEvents.ts).
 */
import type { NextFunction, Request, Response } from "express";
import type { Server } from "http";
import { logger } from "../logger";
import { httpInFlightRequests } from "../metrics";
import { isLongLivedRoute } from "./timeout";

let shuttingDown = false;
let inFlight = 0;
const drainWaiters = new Set<() => void>();

/** True once shutdown has begun. Readiness reports 503 from this point on. */
export function isShuttingDown(): boolean {
  return shuttingDown;
}

/** Marks the instance unready. Idempotent. */
export function beginShutdown(): void {
  shuttingDown = true;
}

/** Number of non-SSE requests currently being handled. */
export function inFlightRequestCount(): number {
  return inFlight;
}

/** Test helper: restore the initial state. */
export function resetShutdownStateForTesting(): void {
  shuttingDown = false;
  inFlight = 0;
  drainWaiters.clear();
  httpInFlightRequests.set(0);
}

function notifyIfDrained(): void {
  if (inFlight !== 0) return;
  for (const resolve of drainWaiters) resolve();
  drainWaiters.clear();
}

/**
 * Counts in-flight requests and rejects new ones once shutdown has begun.
 * Register it early in the middleware chain so every request is counted.
 */
export function inFlightTrackingMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (shuttingDown) {
      res.setHeader("Connection", "close");
      res.status(503).json({ error: "Server is shutting down", code: "SHUTTING_DOWN" });
      return;
    }

    if (isLongLivedRoute(req.path)) {
      next();
      return;
    }

    inFlight += 1;
    httpInFlightRequests.inc();

    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      inFlight -= 1;
      httpInFlightRequests.dec();
      notifyIfDrained();
    };
    res.on("finish", finish);
    res.on("close", finish);

    next();
  };
}

/** Resolves true when in-flight work reaches zero, or false at the deadline. */
export function waitForInFlightRequests(deadlineMs: number): Promise<boolean> {
  if (inFlight === 0) return Promise.resolve(true);

  return new Promise<boolean>((resolve) => {
    const onDrained = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      drainWaiters.delete(onDrained);
      resolve(false);
    }, deadlineMs);
    timer.unref?.();
    drainWaiters.add(onDrained);
  });
}

export interface DrainResult {
  /** True when every in-flight request finished before the deadline. */
  drained: boolean;
  /** Requests still running when the deadline passed (0 when drained). */
  abandoned: number;
}

/**
 * Stops accepting connections and gives in-flight requests up to `deadlineMs`
 * to finish. Idle keep-alive sockets are closed straight away; sockets still
 * busy at the deadline are destroyed so `server.close` can complete.
 */
export async function drainHttpServer(server: Server, deadlineMs: number): Promise<DrainResult> {
  beginShutdown();

  const closed = new Promise<void>((resolve) => {
    server.close((err) => {
      if (err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
        logger.warn({ err }, "HTTP server close reported an error");
      }
      resolve();
    });
  });
  server.closeIdleConnections?.();

  const drained = await waitForInFlightRequests(deadlineMs);
  const abandoned = drained ? 0 : inFlight;

  if (!drained) {
    logger.warn(
      { abandoned, deadlineMs },
      "Shutdown drain deadline reached; closing remaining connections"
    );
  }
  server.closeAllConnections?.();
  await closed;

  return { drained, abandoned };
}
