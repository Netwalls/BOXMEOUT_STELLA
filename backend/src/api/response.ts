import type { Response } from "express";

/**
 * Standard response envelope (#1392).
 *
 * Success:  { data, meta? }
 * Error:    { error: { code, message, details?, requestId? } }
 *
 * `meta` carries pagination and other response-level values, for example
 * { page, limit, total } or { nextCursor }.
 */

export interface SuccessEnvelope<T> {
  data: T;
  meta?: Record<string, unknown>;
}

export interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export interface ErrorEnvelope {
  error: ErrorBody;
}

export interface OkOptions {
  /** HTTP status. Defaults to 200. */
  status?: number;
  meta?: Record<string, unknown>;
}

export function ok<T>(res: Response, data: T, options: OkOptions = {}): void {
  const body: SuccessEnvelope<T> = options.meta ? { data, meta: options.meta } : { data };
  res.status(options.status ?? 200).json(body);
}

/**
 * Serializes a monetary value in atomic units as a canonical base-10 string (#1740).
 *
 * Atomic amounts can exceed Number.MAX_SAFE_INTEGER, so they are never sent as
 * JSON numbers. Output is an optional leading "-" followed by digits with no
 * leading zeros. Zero is always "0", never "-0". Negative values are allowed
 * for signed deltas.
 *
 * Numbers must be safe integers. Strings must already be integer literals.
 * Anything else throws, so a bad value fails loudly instead of being rounded.
 */
export function toAtomicString(value: bigint | number | string): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`atomic amount must be a safe integer, got ${value}`);
    }
    return String(value);
  }
  if (!/^-?\d+$/.test(value)) {
    throw new TypeError(`atomic amount must be an integer string, got "${value}"`);
  }
  return BigInt(value).toString();
}

export function fail(
  res: Response,
  status: number,
  code: string,
  message: string,
  options: { details?: unknown; requestId?: string } = {},
): void {
  const error: ErrorBody = { code, message };
  if (options.details !== undefined) error.details = options.details;
  if (options.requestId !== undefined) error.requestId = options.requestId;

  const body: ErrorEnvelope = { error };
  res.status(status).json(body);
}
