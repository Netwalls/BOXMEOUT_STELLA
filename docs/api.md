# API Documentation

This document describes the HTTP API exposed by the backend. The canonical machine-readable
specification lives in [`backend/src/api/openapi.json`](../backend/src/api/openapi.json) and is
served at `GET /api/docs` (Swagger UI) and `GET /api/openapi.json`.

All routes are mounted under the `/api/v1` prefix. Every mounted Express route is documented in the
OpenAPI spec, and a test (`backend/src/api/__tests__/openapi.test.ts`) fails if a mounted route is
missing from the spec.

---

## Versioning (B-141)

Resource routes live under a version prefix so a breaking change to a response shape can ship as a
new version instead of breaking every deployed client at once.

| Prefix | Status | Notes |
|---|---|---|
| `/api/v1` | current | Canonical. New clients use this. |
| `/api` | deprecated | Alias of `/api/v1`, identical responses. Scheduled for removal on the sunset date. |

`/health`, `/metrics` and `/docs` sit outside the version prefix and are unaffected.

### What counts as breaking

A new version is cut for any of these; everything else ships inside the current version:

- removing or renaming a field in a response
- changing a field's type, or its units
- removing an endpoint, or changing its path
- making a previously optional request field required
- changing an error `code` for an existing failure case

Additive changes (a new optional field, a new endpoint, a new optional query param) are not
breaking and land in the current version.

### Deprecation headers

Every response served from the legacy `/api` prefix carries:

| Header | Value |
|---|---|
| `Deprecation` | `true` |
| `Sunset` | the removal date as an HTTP-date, from the `API_SUNSET_DATE` env var |
| `Link` | `</api/v1/...>; rel="successor-version"` pointing at the replacement path |

Clients should treat `Deprecation: true` as a build-time warning and migrate before `Sunset`.
The `/api` mount is scheduled for removal after that date; removing it is a separate change.

### Migrating

Prefix the version onto the base URL, nothing else changes:

```diff
- const res = await fetch(`${API_BASE_URL}/api/markets`);
+ const res = await fetch(`${API_BASE_URL}/api/v1/markets`);
```

---

## Authentication

### Schemes

| Scheme | Header | Used for |
|---|---|---|
| **Admin key** | `X-Admin-Key: <ADMIN_API_KEY>` | `/api/admin/*` routes and `GET /api/oracle/results` |
| **Oracle key** | `X-Oracle-Key: <ORACLE_API_KEY>` | `POST /api/oracle/submit` |
| **Wallet signature** | `x-wallet-address` + `x-wallet-signature` | End-user routes requiring wallet ownership (e.g. `PUT /api/users/:address`, `POST /api/markets`) |

Public endpoints require no authentication.

### Wallet challenge/response flow

Routes protected by wallet auth require the caller to prove they control a Stellar keypair:

1. `GET /api/auth/challenge?address=G...` — obtain a one-time challenge string
2. Sign the challenge with your Stellar secret key (Ed25519)
3. Send the protected request with:
   - `x-wallet-address: G...`
   - `x-wallet-signature: <base64 encoded signature>`

Challenges expire after 5 minutes and are one-time use.

### Session tokens (B-132)

Signing every request is impractical for features such as notifications or watchlists. A verified challenge can instead be exchanged for a short-lived bearer token:

1. `POST /api/auth/verify` with `{ "address": "G...", "signature": "<base64>" }` — consumes the challenge (one use) and returns `{ "token", "tokenType": "Bearer", "expiresAt" }` (epoch ms). Rate limited to 10 requests per minute per IP.
2. Send `Authorization: Bearer <token>` on wallet-protected routes. The token is valid for 15 minutes and bound to its address; sending a different `x-wallet-address` header returns `403 WALLET_MISMATCH`.
3. `POST /api/auth/logout` with the bearer token revokes it until its expiry (`200 { "revoked": true }`). A revoked token returns `401 TOKEN_REVOKED`; an expired one returns `401 INVALID_TOKEN`.

Tokens are signed with HMAC-SHA256 using `JWT_SECRET` (required, at least 32 characters, checked at startup). Revocations are stored in Redis until the token's own expiry.

### Header consistency

The environment variable names and header names are consistent across code and configuration:

| Variable | Header | Description |
|---|---|---|
| `ADMIN_API_KEY` | `X-Admin-Key` | Admin routes |
| `ORACLE_API_KEY` | `X-Oracle-Key` | Oracle submit |

---

## Recoverable errors (B-202)

Every non-2xx response uses the `{ error: { code, message, details?, requestId? } }` envelope
(`Error` schema, `backend/src/api/response.ts`). The codes below are recoverable — a client can
retry or resubmit without human intervention — and have worked examples in
`backend/src/api/openapi.json` under `components.examples` (`ValidationErrorExample`,
`InvalidStateExample`, `RateLimitedExample`, `ServiceUnavailableExample`):

| Code | Status | Recovery |
| ---- | ------ | -------- |
| `VALIDATION_ERROR` | 400 | Fix the field(s) in `error.details` and resubmit immediately. |
| `INVALID_STATE` | 409 | The resource (e.g. a market) changed state — refetch it and stop retrying the same write. |
| `RATE_LIMITED` | 429 | Wait `Retry-After` seconds (also in `error.details.retryAfter`), then retry the identical request. |
| `SERVICE_UNAVAILABLE` / `RATE_LIMIT_UNAVAILABLE` | 503 | Transient outage of the API or a dependency (e.g. Redis). Retry with backoff; honor `Retry-After` if present. |

Example `RATE_LIMITED` response:

```json
{ "error": { "code": "RATE_LIMITED", "message": "Too many requests", "details": { "retryAfter": 60 }, "requestId": "req_3a8d5f12c7" } }
```

with header `Retry-After: 60`.

---

## Pagination

Every list endpoint follows one of two rules. Pick the rule by the shape of the data:

| Rule | Use for | Query params | `meta` in response |
| ---- | ------- | ------------ | ------------------ |
| **Cursor** | Append-only feeds that grow while clients read them (bets, user bets) | `cursor`, `limit` | `{ hasMore, nextCursor }` |
| **Page** | Catalogue lists where clients render page counts (markets, search) | `page`, `limit` | `{ total, hasMore }` |

Rules that apply to both:

- `limit` is a positive integer, defaults to `20`, and is capped at `100`. Values above the cap, or
  non-positive or non-numeric values, return `400 VALIDATION_ERROR`. The shared schema lives in
  `backend/src/api/schemas/pagination.ts`.
- `page` is 1-based and defaults to `1`.
- `nextCursor` is opaque. Pass it back unchanged as `cursor` to get the next page. `null` means
  there are no more rows.
- `meta.hasMore` is always present. `meta.total` is present on page-based lists.

Example page-based response:

```json
{ "data": [], "page": 2, "limit": 20, "meta": { "total": 45, "hasMore": true } }
```

Example cursor-based response:

```json
{ "bets": [], "nextCursor": "eyJwbGFjZWRBdCI6...", "meta": { "hasMore": true, "nextCursor": "eyJwbGFjZWRBdCI6..." } }
```

Bet history endpoints (`GET /api/bets/:address`, `GET /api/bets/:address/portfolio`) still return the
legacy top-level `total` alongside `meta`. The leaderboard (`GET /api/bets/leaderboard`) is a ranked
top-N snapshot with no paging and is not a list in this sense.

---

## Users

### `GET /api/users/:address`

Returns user profile data for the given wallet address.

**Response `200`**
```json
{ "user": { "address": "GABC...", "displayName": "Satoshi", "avatarUrl": null } }
```

**Response `404`** — `{ "error": "User not found", "code": "NOT_FOUND" }`

---

### `PUT /api/users/:address`

Update profile fields. Requires wallet-signature auth matching `:address`.

**Headers required:** `x-wallet-address`, `x-wallet-message`, `x-wallet-signature`

**Body**
```json
{ "displayName": "New Name", "avatarUrl": "https://..." }
```

**Response `200`** — `{ "user": { ... } }`

---

### `GET /api/users/:address/bets`

Cursor-paginated bet history for a wallet, ordered by `(placedAt, id)` descending.

**Query params:** `cursor`, `limit` (max 100)

**Response `200`**
```json
{ "bets": [], "nextCursor": null, "meta": { "hasMore": false, "nextCursor": null } }
```

---

### `GET /api/users/:address/activity`

Unified portfolio activity feed for a wallet (#1588, B-152): bets placed, winnings claimed, refunds claimed and disputes raised, newest first. Each item has a typed `kind`.

- `bet_placed`: `timestamp` is `placedAt`; includes `side`, `amount`.
- `winnings_claimed`: `timestamp` is `claimedAt`; claimed bet on the winning side; includes `side`, `amount`, `payout`.
- `refund_claimed`: `timestamp` is `claimedAt`; claimed bet on a cancelled, drawn or no-contest market; includes `side`, `amount`, `payout`.
- `dispute_raised`: `timestamp` is `raisedAt`; includes `reason`.

**Query params:** `cursor` (opaque; from `meta.nextCursor`), `limit` (default 20, max 100)

**Response `200`**
```json
{
  "data": [
    { "kind": "bet_placed", "id": "bet-123", "marketId": "m-1", "timestamp": "2026-11-01T12:00:00.000Z", "side": "FighterA", "amount": "1000" }
  ],
  "meta": { "hasMore": false, "nextCursor": null }
}
```

An empty address returns an empty page. A malformed `cursor` returns `400` with code `INVALID_CURSOR`.

---

### `GET /api/users/:address/positions`

Paginated open positions for a wallet.

**Query params:** `page`, `limit`

**Response `200`** — array of position objects

---

### `GET /api/users/:address/notifications` (#1569)

Market notifications for the wallet: resolved, cancelled and disputed markets the wallet has bet on. Owner-only: requires `x-wallet-address` and `x-wallet-signature` for the same address. Newest first, cursor-paginated.

**Query params:** `unread=true|false`, `cursor` (the `nextCursor` from the previous page), `limit` (1–100, default 20)

**Response `200`** — `data` is an array of `{ id, type, marketId, payload, readAt, createdAt }`; `meta.nextCursor` is `null` on the last page.

**Errors:** `401 WALLET_AUTH_REQUIRED` / `CHALLENGE_EXPIRED` / `INVALID_SIGNATURE`, `403 FORBIDDEN` when the signer is not the address, `400 VALIDATION_ERROR`.

---

### `POST /api/users/:address/notifications/read` (#1569)

Marks notifications read. Owner-only, same auth as above. Body: `{ "ids": ["..."] }` marks those rows; omit `ids` to mark every unread notification.

**Response `200`** — `{ "data": { "updated": <count> } }`

**Retention:** notifications older than `NOTIFICATION_RETENTION_DAYS` (default 90) are pruned by `pruneNotificationsOlderThan`.

---

### `GET /api/users/:address/watchlist` (#1570)

Markets on the wallet's watchlist. Owner-only (`x-wallet-address` and `x-wallet-signature` for the same address). Newest first.

**Response `200`** — `data` is an array of `{ marketId, createdAt }`.

---

### `PUT /api/users/:address/watchlist/:marketId` (#1570)

Adds a market to the watchlist. Owner-only and idempotent: `data.created` is `false` when the market was already watched.

**Response `200`** — `{ "data": { "marketId", "watched": true, "created": true|false } }`

**Errors:** `404 NOT_FOUND` for an unknown market; `422 WATCHLIST_LIMIT_REACHED` when the wallet already has 200 watched markets.

---

### `DELETE /api/users/:address/watchlist/:marketId` (#1570)

Removes a market from the watchlist. Owner-only and idempotent.

**Response `200`** — `{ "data": { "marketId", "removed": true|false } }`

---

## Markets

### `GET /api/markets`

Returns a paginated list of boxing markets.

**Query params**
| Param | Type | Description |
|---|---|---|
| `status` | string | Filter by `Open`, `Locked`, `Resolved`, `Cancelled`, `Disputed` |
| `weightClass` | string | Filter by fighter weight class |
| `categoryId` | string | Only markets in this category |
| `sort` | string | `soonest` (default, by `scheduledAt`), `newest` (by `createdAt`), or `pool` (by `totalPool`). Any other value returns 400 `VALIDATION_ERROR` |
| `order` | string | `asc` (default) or `desc` |
| `page` | number | Page number (default 1) |
| `limit` | number | Results per page (default 20, max 100) |

**Response `200`**
```json
[
  {
    "id": "abc123",
    "contractAddress": "CABC...",
    "fighterA": { "name": "Canelo Alvarez", "record": "60-2-2", "nationality": "Mexico", "weightClass": "Super Middleweight" },
    "fighterB": { "name": "David Benavidez", "record": "29-0-0", "nationality": "USA", "weightClass": "Super Middleweight" },
    "scheduledAt": "2026-09-15T22:00:00Z",
    "bettingEndsAt": "2026-09-15T21:00:00Z",
    "status": "Open",
    "outcome": null,
    "poolA": "500000000",
    "poolB": "300000000",
    "totalPool": "800000000",
    "oracleAddress": "GABC...",
    "createdBy": "GABC..."
  }
]
```

---

### `POST /api/markets`

Creates a new market record. Requires wallet-signature auth (creator must prove wallet ownership via the challenge/response flow).

**Headers required:** `x-wallet-address`, `x-wallet-signature` (obtained via `GET /api/auth/challenge`)

**Body**
```json
{
  "id": "abc123",
  "contractAddress": "CABC...",
  "fighterA": { "name": "Canelo Alvarez", "record": "60-2-2" },
  "fighterB": { "name": "David Benavidez", "record": "29-0-0" },
  "scheduledAt": "2027-01-01T20:00:00Z",
  "bettingEndsAt": "2027-01-01T18:00:00Z",
  "createdBy": "GABC...",
  "oracleAddress": "GABC...",
  "txHash": "optional-tx-hash"
}
```

**Response `201`** — `{ "data": { ...market } }`
**Response `400`** — `{ "error": "Validation failed", "code": "VALIDATION_ERROR", "details": {...} }`
**Response `401`** — `{ "error": "Wallet signature required", "code": "WALLET_AUTH_REQUIRED" }`

---

### `GET /api/markets/trending` (#1572)

Open markets ranked by stake placed in a recent window. Declared before `/:id`, so `trending` is never read as a market id.

**Query params:** `window=1h|24h|7d` (default `24h`), `limit` (default 10, capped at 50)

**Response `200`** — `data` is an array of market objects, each with `windowVolume` (the summed stake in the window, as a decimal string). `meta` is `{ window, limit }`. Results are cached for 15 seconds.

**Errors:** `400 VALIDATION_ERROR` for an unknown `window` or a non-numeric `limit`.

---

### `GET /api/markets/:id`

Returns full detail for a single market. Includes `disputeWindowEndsAt` (B-144 #1580): the
end of the dispute window, `bettingEndsAt` plus `DISPUTE_WINDOW_MS` (default 24 h).

**Response `200`** — same shape as one item above, plus `disputeWindowEndsAt` (ISO 8601).
**Response `404`** — `{ "error": "Market not found" }`

---

### `GET /api/markets/:id/stats`

Returns aggregate stats for a market.

**Response `200`**
```json
{
  "totalBets": 142,
  "uniqueBettors": 89,
  "poolA": "500000000",
  "poolB": "300000000",
  "totalVolume": "800000000",
  "impliedOddsA": 62.5,
  "impliedOddsB": 37.5
}
```

---

### `GET /api/markets/:id/disputes`

Disputes raised against a market, newest first (B-144 #1580). Page rule: `page`, `limit`.

**Response `200`** — `{ "data": Dispute[], "meta": { "total": number, "hasMore": boolean } }`, where
each `Dispute` is `{ id, marketId, raisedBy, reason, raisedAt, resolvedAt, resolution }`.
**Response `404`** — market not found.
**Response `400`** — `VALIDATION_ERROR` if `page` or `limit` is out of range.

---

### `GET /api/markets/:id/bets`

Returns all bets placed on a market.

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/health` | Liveness/readiness probe. Returns `{ status, uptime, timestamp }`. |

## Auth

| Method | Path | Description |
| ------ | ---- | ----------- |
| POST | `/api/auth/register` | Register a new user. Body: `{ email, password, username? }`. Returns the created user and a session token. |
| POST | `/api/auth/login` | Authenticate an existing user. Body: `{ email, password }`. Returns a session token. |
| POST | `/api/auth/verify` | Exchange a signed challenge for a 15-minute bearer token. Body: `{ address, signature }`. Consumes the challenge; rate limited. |
| POST | `/api/auth/logout` | Revoke the bearer token in `Authorization`. Returns `{ revoked: true }`. |
| GET | `/api/auth/me` | Return the currently authenticated user. Requires authentication. |

## Users

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/users/:id` | Fetch a user profile by id. |
| PATCH | `/api/users/:id` | Update the authenticated user's profile. Requires authentication. |
| GET | `/api/users/:id/bets` | List bets placed by a user. |

## Markets

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/markets` | List markets. Supports `status`, `category`, `limit`, and `offset` query parameters. |
| GET | `/api/markets/:id` | Fetch a single market by id. |
| POST | `/api/markets` | Create a market. Requires authentication. |
| GET | `/api/markets/:id/odds-history` | Return the historical odds series for a market. |
| GET | `/api/markets/:id/stream` | Server-Sent Events stream of live market updates. |

## Bets

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/bets` | List the authenticated user's bets. Requires authentication. |
| POST | `/api/bets` | Place a bet. Body: `{ marketId, outcome, amount }`. Requires authentication. |
| GET | `/api/bets/:id` | Fetch a single bet by id. Requires authentication. |

## Oracle

| Method | Path | Description |
| ------ | ---- | ----------- |
| POST | `/api/oracle/submit` | Submit a fight result from an oracle. Requires `X-Oracle-Key`. |
| GET | `/api/oracle/results` | List oracle results. Requires `X-Admin-Key`. |

Oracle record management (list, create, update, delete) is admin-only and lives under `/api/admin/oracles`. The unauthenticated `/api/oracle` CRUD routes were removed (B-87); requests to them return `404`.

## Search

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/search` | Full-text search across markets and users. Query: `q`, `type?`, `limit?`, `offset?`. |

## Stats

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/stats` | Aggregate platform statistics. |

### `GET /api/stats` (#1571)

Platform-wide totals: `totalVolume` (sum of market pools), `totalPaidOut` (sum of bet payouts), `totalMarkets`, `openMarkets` and `uniqueBettors`. BigInt amounts are decimal strings. Results are cached in Redis for 30 seconds.

**Response `200`** — `{ "data": { "totalVolume", "totalPaidOut", "totalMarkets", "openMarkets", "uniqueBettors" } }`

| GET | `/api/stats/leaderboard` | Top users by volume or profit. Query: `period?`, `limit?`. |

## Leaderboard

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/leaderboard` | Top bettors ranked by realised profit. Query: `period=7d\|30d\|all` (default `all`, invalid values return `400`), `limit?` (max 100). Returns an array of entries. |

| GET | `/api/leaderboard/rank/:address` | One wallet's rank among qualifying bettors (not limited to the displayed page). Query: `period=7d\|30d\|all` (default `all`). Returns `{ data: { period, minBets, rankedBettors, entry } }`; `entry` is `null` when unranked. Per-wallet, sent with `Cache-Control: private, no-store`. |

`GET /api/bets/leaderboard` is a deprecated alias that still responds, with a `Deprecation` header pointing to `/api/leaderboard`. Remove callers before it is dropped.

## Admin

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/admin/users` | List all users. Requires admin authentication. |
| PATCH | `/api/admin/users/:id` | Update a user's role or status. Requires admin authentication. |
| POST | `/api/admin/markets/:id/resolve` | Force-resolve a market. Requires admin authentication. |
| GET | `/api/admin/webhooks` | List outbound webhook endpoints (secrets are not returned). Requires admin authentication. |
| POST | `/api/admin/webhooks` | Create an endpoint `{ url, eventTypes }`. The `secret` is returned once, in this response. Requires admin authentication. |
| PATCH | `/api/admin/webhooks/:id` | Update `url`, `eventTypes`, `active` or `pauseReason` (with `active: false`). Requires admin authentication. |
| DELETE | `/api/admin/webhooks/:id` | Delete an endpoint and its delivery log. Requires admin authentication. |
| GET | `/api/admin/webhooks/pause-status` | Bounded view of pause state and reason per endpoint, paused first (`?limit=`, max 200). Requires admin authentication. |
| GET | `/api/admin/webhooks/:id/deliveries` | Delivery history for an endpoint, newest first (`?limit=`, max 200). Returns 404 for an unknown endpoint. Requires admin authentication. |

### Outbound webhooks (#1581)

Endpoints: `GET /api/admin/webhooks`, `POST /api/admin/webhooks`, `PATCH /api/admin/webhooks/:id`, `DELETE /api/admin/webhooks/:id` and `GET /api/admin/webhooks/:id/deliveries`.

Event types: `market.created` and `market.resolved`. Each delivery is a `POST` with a JSON body `{ id, type, createdAt, data }` and these headers:

- `X-Boxmeout-Signature: t=<unix seconds>,v1=<hex>` where `v1` is HMAC-SHA256 of `<t>.<raw body>` using the endpoint secret.
- `X-Boxmeout-Event-Id`: the event id. Use it to deduplicate, since retries reuse the same id.
- `X-Boxmeout-Event-Type`: the event type.

Endpoints must be `https` and resolve only to public addresses. Redirects are not followed. Failed deliveries are retried with exponential backoff (6 attempts in total) and then marked `Failed` in the delivery log.

#### Dispatch concurrency (#1746)

`WEBHOOK_DISPATCH_CONCURRENCY` (default `5`, range 1–100) caps the number of deliveries in flight at once across all endpoints. A slow receiver holds one slot until its request finishes or hits the 5-second timeout, so the cap limits how much of the worker a slow receiver can occupy. Retries keep their existing backoff schedule: a retry waits in the queue and does not hold a slot while it waits.

#### Pausing an endpoint (#1748)

Set `active: false` with an optional `pauseReason` (trimmed, at most 200 characters) to pause an endpoint. Re-enabling with `active: true` clears `pausedAt` and `pauseReason`.

- **New events:** no delivery rows are created for a paused endpoint, so events emitted while it is paused are not sent to it later.
- **Queued deliveries:** a delivery already queued when the endpoint is paused is not sent. When its job runs, it is marked `Failed` with `failureCategory: "endpoint_paused"` and `lastError: "endpoint is disabled"`. It is not retried, and no request is made. Re-enabling the endpoint does not resend those deliveries.

`GET /api/admin/webhooks/pause-status?limit=50` returns one row per endpoint, paused endpoints first:

```json
{ "id": "…", "host": "receiver.example.com", "paused": true, "pausedAt": "…", "pauseReason": "receiver outage", "pendingDeliveries": 3 }
```

`pendingDeliveries` counts deliveries still `Pending`, meaning queued or waiting for a retry. The view never includes the signing secret or the full URL (only the host).

#### Delivery history (#1745)

`GET /api/admin/webhooks/:id/deliveries` returns only deliveries for that endpoint. Each row has `id`, `eventId`, `eventType`, `status`, `attempts`, `responseStatus`, `failureCategory`, `lastAttemptAt`, `createdAt` and `deliveredAt`. Payloads, response bodies, raw error text and signing secrets are not returned.

`failureCategory` describes the most recent failed attempt, and is `null` after a successful delivery:

| Value | Meaning |
| ----- | ------- |
| `url_rejected` | The endpoint URL failed the public-address check at send time. |
| `endpoint_paused` | The endpoint was paused when the delivery ran. |
| `timeout` | No response within 5 seconds. |
| `network_error` | Connection or TLS failure. |
| `http_error` | Non-2xx response; see `responseStatus`. |
| `redirect_not_followed` | 3xx response. Redirects are never followed. |

`lastAttemptAt` is the time of the most recent attempt. Earlier attempts are not kept as separate rows.

#### Verifying a signature: byte-for-byte fixture (#1747)

The values below are a fixed, non-secret test vector. The key is a documentation placeholder, not a credential, and must never be used for a real endpoint.

| Field | Value |
| ----- | ----- |
| Test key (`secret`) | `boxmeout-docs-fixture-key-not-a-secret` |
| Timestamp `t` | `1767225600` (`2026-01-01T00:00:00Z`) |
| Body (128 bytes, UTF-8, no trailing newline) | `{"id":"market.created:fixture-1","type":"market.created","createdAt":"2026-01-01T00:00:00.000Z","data":{"marketId":"fixture-1"}}` |
| `X-Boxmeout-Signature` | `t=1767225600,v1=29794680b5d9c4485f057e859127be74742952a21768162e02c716773f1d7ff6` |
| `X-Boxmeout-Event-Id` | `market.created:fixture-1` |
| `X-Boxmeout-Event-Type` | `market.created` |

The signed string is the decimal timestamp, a `.` and the raw body bytes: `1767225600.{"id":"market.created:fixture-1",...}`. `v1` is the lowercase hex HMAC-SHA256 of that string using the endpoint secret.

To verify byte-for-byte, read the raw request body before any JSON parsing or re-serialisation. Parsing and re-encoding can change whitespace, key order or escapes, which breaks the signature. Then compute the HMAC over `t`, `.` and those bytes, and compare it with `v1` using a constant-time comparison. Reject timestamps outside your tolerance window (the reference `verifyWebhookSignature` uses 300 seconds). Running this check against the fixture above should produce exactly the `v1` value shown.

## Docs

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/docs` | Swagger UI for the OpenAPI spec. |
| GET | `/api/openapi.json` | Raw OpenAPI specification. |

## Caching

Read endpoints send `Cache-Control` headers (B-123, #1559).

| Routes | Header |
|---|---|
| Market list, search, detail, stats, bets, odds history; `GET /api/users/:address`; `GET /api/bets/payout-estimate` | `public, max-age=5, stale-while-revalidate=30` |
| Leaderboard (`GET /api/leaderboard`, and the deprecated `GET /api/bets/leaderboard`) | `public, max-age=30, stale-while-revalidate=60` |
| Per-wallet data: `GET /api/bets/:address`, `GET /api/bets/:address/portfolio`, `GET /api/users/:address/bets`, `GET /api/users/:address/positions` | `private, no-store` |

Responses also carry a weak `ETag`. Send it back in `If-None-Match` and the server answers
`304 Not Modified` when the body has not changed. The market SSE stream
(`GET /api/markets/:id/stream`) sets its own `Cache-Control: no-cache, no-transform`.

## Live market stream

`GET /api/markets/:id/stream` is a Server-Sent Events stream. Every frame follows this protocol.

| Frame | When | Payload |
|---|---|---|
| `retry: 2000` | First line of every connection | Reconnect delay used by `EventSource`. |
| `event: snapshot` | Always the first event, on every connection and reconnect | `{ marketId, epoch, seq, reconnect, lastEventId, market }`. `market` holds `id, status, outcome, poolA, poolB, totalPool, bettingEndsAt, resolvedAt` (pool amounts as decimal strings), or `null` for an unknown id. |
| `event: pool` / `event: status` | Each indexed update after the snapshot | The update body, with `id: <epoch>:<seq>`. |
| `event: shutdown` | The instance is shutting down | `{ reason: "shutdown", retryMs }`. The server then closes the stream. |
| `: heartbeat` | Every 15 s | Comment; ignore it. |

### Reconciling after a reconnect

- `seq` increases by one for every update to the market, per instance. It can only be compared
  with another `seq` from the same `epoch`. A restarted or different instance has a new epoch.
- On reconnect, `EventSource` sends `Last-Event-ID` automatically. Clients that cannot set headers
  may pass `?lastEventId=` instead. The server echoes it back in the snapshot (`reconnect: true`).
- **Replace local state with `snapshot.market`.** Then apply the `pool` and `status` events that
  follow it. Skip any event whose `seq` is less than or equal to `snapshot.seq` in the same epoch.
  Updates that arrive while the snapshot loads are queued and sent after it, in order. Some of
  them may already show in the snapshot. They carry absolute values, so applying them again is safe.
- On an open connection, events arrive in `seq` order. A gap in `seq` means updates were
  dropped, for example because the client fell too far behind. Reconnect to get a fresh snapshot.
- After `shutdown`, or after any disconnect, reconnect. `EventSource` does this on its own after
  `retry` ms.

### Metrics

| Metric | Labels | Meaning |
|---|---|---|
| `sse_connections` | none | Open streams on this instance. It is `0` once shutdown has closed them. |
| `market_events_published_total` | `type` | Updates published on the local bus. |
| `market_events_dropped_total` | `reason` = `subscriber_disconnected` \| `publish_failed` \| `local_limit` | Updates that did not reach a subscriber. |

Labels never include wallet addresses or market ids.

## Graceful shutdown

On `SIGTERM` or `SIGINT` the API does the following, in this order:

1. It marks itself unready. `GET /ready` answers `503 { status: "shutting_down" }`.
2. It sends `shutdown` to every live market stream and closes them.
3. It stops accepting connections. Requests that still arrive on kept-alive sockets get
   `503 SHUTTING_DOWN` with `Connection: close`. In-flight requests get up to
   `SHUTDOWN_DRAIN_TIMEOUT_MS` (default `5000`, capped at 80% of the total) to finish. Sockets
   still busy at that point are destroyed. `http_in_flight_requests` tracks the in-flight count.
4. It stops the background workers, then closes Prisma and Redis.

The process exits with code 1 if the whole sequence takes longer than `SHUTDOWN_TIMEOUT_MS`
(default `10000`). Set the orchestrator's termination grace period above that value.

## Keeping the spec in sync

When you mount a new Express route, add it to `backend/src/api/openapi.json` with its request and
response schemas. The `openapi.test.ts` suite enumerates the mounted router stack and asserts that
every route is present in the spec, so CI fails on drift.
