/**
 * B-163: Background worker readiness registry.
 *
 * Healthy database and Redis connections do not prove that the background
 * workers this process is responsible for are actually processing jobs. Each
 * worker role reports its lifecycle here, and GET /ready folds the result into
 * the readiness response.
 *
 * Roles a process runs are configured with WORKER_ROLES (comma-separated):
 *   - unset              → "resolution,webhook" (the historical default)
 *   - "none" or ""       → API-only deployment: no workers are required
 *   - e.g. "webhook,retention" → only those roles are started and required
 *
 * Per-role states:
 *   - starting: start was requested but the worker is not running yet
 *   - running:  the worker is consuming its queue
 *   - stopped:  the worker closed, failed to start, or never started
 *
 * Aggregate worker status (see docs/runbook.md, "Worker readiness"):
 *   - healthy:  every required role is running (or none are required)
 *   - starting: no required role is stopped, at least one is still starting
 *   - degraded: at least one required role is stopped
 */

import { logger } from "../logger";

export const WORKER_ROLES = ["resolution", "webhook", "retention"] as const;
export type WorkerRole = (typeof WORKER_ROLES)[number];
export type WorkerState = "starting" | "running" | "stopped";
export type WorkerReadinessStatus = "healthy" | "starting" | "degraded";

const DEFAULT_WORKER_ROLES: WorkerRole[] = ["resolution", "webhook"];

/**
 * A freshly constructed BullMQ worker may not report isRunning() until its
 * connection is ready; within this window it is reported as starting.
 */
const WORKER_STARTUP_GRACE_MS = 15_000;

/** The subset of a BullMQ Worker the registry relies on. */
export interface TrackableWorker {
  isRunning(): boolean;
  on(event: "closed", listener: () => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
}

interface RoleEntry {
  state: WorkerState;
  since: Date;
  error?: string;
  worker?: TrackableWorker;
}

export interface RoleReadiness {
  state: WorkerState;
  since?: string;
  error?: string;
}

export interface WorkerReadiness {
  status: WorkerReadinessStatus;
  /** "api-only" when this deployment runs no background workers. */
  mode: "api-only" | "workers";
  roles: Partial<Record<WorkerRole, RoleReadiness>>;
}

const registry = new Map<WorkerRole, RoleEntry>();

function isWorkerRole(value: string): value is WorkerRole {
  return (WORKER_ROLES as readonly string[]).includes(value);
}

/** Parses WORKER_ROLES; unknown names are ignored with a warning. */
export function configuredWorkerRoles(raw: string | undefined = process.env.WORKER_ROLES): WorkerRole[] {
  if (raw === undefined) return [...DEFAULT_WORKER_ROLES];
  const names = raw
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  if (names.length === 0 || (names.length === 1 && names[0] === "none")) return [];

  const roles: WorkerRole[] = [];
  for (const name of names) {
    if (isWorkerRole(name)) {
      if (!roles.includes(name)) roles.push(name);
    } else {
      logger.warn({ role: name }, "Ignoring unknown WORKER_ROLES entry");
    }
  }
  return roles;
}

function setState(role: WorkerRole, state: WorkerState, error?: string): void {
  const previous = registry.get(role);
  registry.set(role, { state, since: new Date(), error, worker: previous?.worker });
}

export function markWorkerStarting(role: WorkerRole): void {
  setState(role, "starting");
}

export function markWorkerRunning(role: WorkerRole): void {
  setState(role, "running");
}

export function markWorkerStopped(role: WorkerRole, err?: unknown): void {
  const error = err === undefined ? undefined : err instanceof Error ? err.message : String(err);
  setState(role, "stopped", error);
}

/**
 * Attaches a BullMQ worker to a role so an unexpected close is reported as a
 * stopped worker, and the live `isRunning()` flag is consulted on each probe.
 */
export function trackWorker(role: WorkerRole, worker: TrackableWorker): void {
  registry.set(role, { state: "running", since: new Date(), worker });
  worker.on("closed", () => {
    const entry = registry.get(role);
    if (entry?.worker === worker) setState(role, "stopped");
  });
  worker.on("error", (err) => {
    const entry = registry.get(role);
    if (entry?.worker === worker) entry.error = err.message;
  });
}

function roleReadiness(role: WorkerRole): RoleReadiness {
  const entry = registry.get(role);
  if (!entry) return { state: "stopped", error: "worker was not started" };

  let state = entry.state;
  // A worker can stop without emitting "closed" (e.g. a fatal connection error).
  if (state === "running" && entry.worker && !entry.worker.isRunning()) {
    const withinGrace = Date.now() - entry.since.getTime() < WORKER_STARTUP_GRACE_MS;
    state = withinGrace ? "starting" : "stopped";
  }
  return {
    state,
    since: entry.since.toISOString(),
    ...(entry.error ? { error: entry.error } : {}),
  };
}

/** Readiness of every required worker role for this process. */
export function getWorkerReadiness(requiredRoles: WorkerRole[] = configuredWorkerRoles()): WorkerReadiness {
  if (requiredRoles.length === 0) {
    return { status: "healthy", mode: "api-only", roles: {} };
  }

  const roles: Partial<Record<WorkerRole, RoleReadiness>> = {};
  for (const role of requiredRoles) roles[role] = roleReadiness(role);

  const states = Object.values(roles).map((r) => r!.state);
  const status: WorkerReadinessStatus = states.includes("stopped")
    ? "degraded"
    : states.includes("starting")
      ? "starting"
      : "healthy";

  return { status, mode: "workers", roles };
}

/** Clears all recorded state. For tests only. */
export function resetWorkerRegistry(): void {
  registry.clear();
}
