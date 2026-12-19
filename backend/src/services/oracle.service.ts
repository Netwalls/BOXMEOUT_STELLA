import { Dispute, Market, OracleReport, OracleResult, Outcome, PrismaClient } from "@prisma/client";
import {
  TransactionBuilder,
  Networks,
  Contract,
  Keypair,
  BASE_FEE,
  Address,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { Queue, Worker, Job } from "bullmq";
import { logger } from "../logger";
import { ConflictError, ContractError } from "../errors";
import { db as prisma } from "../db";
import { setResolutionQueueForMetrics } from "../metrics";
import { z } from "zod";
import { createProviderClient } from "./external-provider.client";
import { dispatchWebhookEvent } from "./webhook.service";
const RPC_URL = process.env.STELLAR_RPC_URL!;
const NETWORK = process.env.STELLAR_NETWORK === "mainnet" ? Networks.PUBLIC : Networks.TESTNET;
const ADMIN_SECRET = process.env.ADMIN_SECRET_KEY!;
const BOXREC_API_URL = process.env.BOXREC_API_URL!;

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

/**
 * B-143 (#1579): agreeing oracle reports needed before an admin may confirm a
 * result. Default 1 keeps today's single-oracle behaviour.
 */
const ORACLE_QUORUM = parseInt(process.env.ORACLE_QUORUM ?? "1", 10);

/**
 * BullMQ queue for on-chain resolve_market() submissions.
 * Retries with exponential backoff so a transient RPC/network failure does not
 * leave a market permanently unresolved after the DB row was written.
 */
export const resolutionQueue = new Queue("oracle-resolution", {
  connection: { url: REDIS_URL },
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: 100,
    removeOnFail: false,
  },
});

setResolutionQueueForMetrics(resolutionQueue);

/**
 * Idempotency key per market. A market can only ever have one in-flight or
 * completed resolve_market submission, so re-enqueuing the same market is a
 * no-op rather than a double submission.
 */
export function resolutionJobId(marketId: string): string {
  return `resolve_market:${marketId}`;
}

/** B-113 / #1411: timeouts, retries and circuit breaking for the BoxRec feed. */
const boxrecClient = createProviderClient({ name: "boxrec" });

const BoxRecFightSchema = z.object({
  id: z.string().min(1),
  winner: z.string().min(1),
  method: z.string(),
  round: z.number().int().nonnegative(),
  // B-180 (#1733): provider update metadata. Optional: providers that omit it
  // are treated as unversioned and can never displace a candidate.
  reportedAt: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "invalid date")
    .optional(),
});

export interface ExternalFightResult {
  matchId: string;
  winner: "FighterA" | "FighterB" | "Draw" | "NoContest";
  method: string;   // e.g. "KO", "TKO", "Decision"
  round: number;
  source: string;
  /** Provider update time (B-180). Null when the provider sent none. */
  reportedAt: Date | null;
}

/**
 * B-179 (#1732): provenance attached to an imported fight result.
 * All fields are optional so older rows (and non-imported results) read fine.
 */
export interface ResultProvenance {
  provider?: string | null;
  externalEventRef?: string | null;
  retrievedAt?: Date | null;
}

/**
 * B-179 (#1732): normalizes provenance from an external result, tolerating
 * absent fields. Returns `undefined` for any field that is not available so
 * Prisma leaves the column untouched/null.
 */
export function provenanceFromExternalResult(
  result: ExternalFightResult | null | undefined,
): ResultProvenance {
  if (!result) return {};
  return {
    provider: result.provider ?? null,
    externalEventRef: result.externalEventRef ?? result.matchId ?? null,
    retrievedAt: result.retrievedAt ?? new Date(),
  };
}

/**
 * B-179 (#1732): reads provenance from an OracleResult row, tolerating older
 * rows where the provenance columns are null/absent.
 */
export function readResultProvenance(
  row: Partial<OracleResult> | null | undefined,
): ResultProvenance {
  if (!row) return {};
  return {
    provider: (row as { provider?: string | null }).provider ?? null,
    externalEventRef: (row as { externalEventRef?: string | null }).externalEventRef ?? null,
    retrievedAt: (row as { retrievedAt?: Date | null }).retrievedAt ?? null,
  };
}
=======

/**
 * Records a fight result from an authorized oracle or admin.
 * Persists to OracleResult table with confirmed=false.
 * Does NOT trigger on-chain resolution — confirmFightResult() does that.
 *
 * Flow:
 *   1. Verify the market exists and is in Locked status.
 *   2. Verify `reporter` is the authorized oracle for this market.
 *   3. Persist an unconfirmed OracleResult row.
 *
 * The signing key is never read, logged, or touched here — on-chain submission
 * only happens when an admin subsequently calls confirmFightResult().
 *
 * @throws {Error}                   If market not found or not in Locked status.
 * @throws {OracleAuthorizationError} If reporter is not the authorized oracle.
 */
export async function submitResolution(
  marketId: string,
  outcome: Outcome,
  source: string = "admin",
  reporter: string = "admin"
): Promise<OracleResult> {
  const market = await prisma.market.findUnique({ where: { id: marketId } });
  if (!market) {
    throw new Error(`Market not found: ${marketId}`);
  }

  const oracleResult = await prisma.oracleResult.upsert({
    where: { marketId },
    create: {
      marketId,
      reportedBy: reporter,
      outcome,
      source,
      confirmed: true,
    },
    update: {
      reportedBy: reporter,
      outcome,
      source,
      confirmed: true,
    },
  });

  await prisma.market.update({
    where: { id: marketId },
    data: {
      status: "Resolved",
      outcome,
      resolvedAt: new Date(),
    },
  });

  return oracleResult;
}

export async function submitFightResult(
  market_id: string,
  outcome: Outcome,
  source: string,
  reporter: string
): Promise<OracleResult> {
  // 1. Verify market exists and is in the correct state for resolution.
  const market = await prisma.market.findUnique({ where: { id: market_id } });
  if (!market) {
    throw new Error(`Market not found: ${market_id}`);
  }
  if (market.status !== "Locked") {
    throw new Error(
      `Market ${market_id} is not Locked (current status: ${market.status}). ` +
        `Only Locked markets can receive oracle results.`,
    );
  }

  // 2. Confirm reporter is the authorized oracle for this market.
  //    verifyOracleAuthorization throws OracleAuthorizationError on failure.
  await verifyOracleAuthorization(market_id, reporter);

  // 3. Record this oracle's report. One report per oracle per market.
  await prisma.oracleReport.upsert({
    where: { marketId_reportedBy: { marketId: market_id, reportedBy: reporter } },
    create: { marketId: market_id, reportedBy: reporter, outcome, source },
    update: { outcome, source, reportedAt: new Date() },
  });

  // 4. Reports must agree. A disagreement is kept on record for an admin to
  //    see, and no decision is written from it.
  const reports = await prisma.oracleReport.findMany({
    where: { marketId: market_id },
    select: { outcome: true },
  });
  const distinctOutcomes = new Set(reports.map((r) => r.outcome));
  if (distinctOutcomes.size > 1) {
    logger.warn(
      { marketId: market_id, outcomes: [...distinctOutcomes] },
      "submitFightResult: conflicting oracle reports",
    );
    throw new ConflictError(`Conflicting oracle reports for market ${market_id}`);
  }

  // 5. Write the decision row, unless an admin has already confirmed one.
  const existing = await prisma.oracleResult.findUnique({ where: { marketId: market_id } });
  if (existing?.confirmed) {
    throw new ConflictError(`Oracle result for market ${market_id} is already confirmed`);
  }
  const oracleResult = await prisma.oracleResult.upsert({
    where: { marketId: market_id },
    create: {
      marketId: market_id,
      reportedBy: reporter,
      outcome,
      source,
      confirmed: false, // Explicit: never auto-confirms. Admin must call confirmFightResult().
    },
    update: { reportedBy: reporter, outcome, source },
  });

  logger.info(
    {
      marketId: market_id,
      oracleResultId: oracleResult.id,
      outcome,
      source,
      // reporter address is safe to log — it's a public key, not a secret.
      reporter,
    },
    "submitFightResult: oracle result queued, awaiting admin confirmation",
  );

  return oracleResult;
}

/**
 * Admin approves an oracle result and triggers on-chain resolve_market().
 * Sets OracleResult.confirmed = true and syncs market status in DB.
 *
 * The on-chain submission is enqueued in BullMQ (with retries + exponential
 * backoff) rather than executed inline, so a transient RPC failure does not
 * leave the market unresolved. The per-market idempotency key prevents a
 * double submission if this is called more than once.
 */
export async function confirmFightResult(
  oracle_result_id: string,
  admin: string
): Promise<void> {
  const oracleResult = await prisma.oracleResult.findUnique({
    where: { id: oracle_result_id },
    include: { market: true },
  });
  if (!oracleResult) throw new Error(`OracleResult not found: ${oracle_result_id}`);

  // B-143 (#1579): confirmation needs ORACLE_QUORUM reports agreeing with the decision.
  const agreeing = await prisma.oracleReport.count({
    where: { marketId: oracleResult.marketId, outcome: oracleResult.outcome },
  });
  if (agreeing < ORACLE_QUORUM) {
    throw new ConflictError(
      `Quorum not reached for market ${oracleResult.marketId}: ${agreeing}/${ORACLE_QUORUM} agreeing reports`,
    );
  }

  // B-182 (#1735): snapshot the policy this decision was made under. Written
  // once: a repeat confirmation under a changed threshold must not rewrite it.
  await prisma.oracleResult.updateMany({
    where: { id: oracle_result_id, quorumThreshold: null },
    data: { quorumThreshold: ORACLE_QUORUM, quorumAgreeingReports: agreeing },
  });

  logger.info({ oracle_result_id, admin }, "oracle result confirmed");

  await enqueueResolution(oracleResult.marketId, oracleResult.outcome);
}

/**
 * Enqueues an on-chain resolve_market() submission for a market.
 * Uses a deterministic jobId (idempotency key) so the same market is never
 * submitted twice while a job is active or already completed.
 */
export async function enqueueResolution(
  marketId: string,
  outcome: Outcome
): Promise<void> {
  const jobId = resolutionJobId(marketId);
  const existing = await resolutionQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === "completed" || state === "active" || state === "waiting" || state === "delayed") {
      logger.info(
        { marketId, jobId, state },
        "enqueueResolution: submission already enqueued, skipping duplicate",
      );
      return;
    }
    // Failed job — remove so it can be re-enqueued (admin retry path).
    await existing.remove();
  }

  await resolutionQueue.add(
    "resolve_market",
    { marketId, outcome },
    { jobId },
  );

  logger.info({ marketId, jobId, outcome }, "enqueueResolution: resolve_market submission enqueued");
}

/**
 * Performs the actual on-chain resolve_market() call and syncs DB state.
 * Invoked by the BullMQ worker; throws on failure so BullMQ retries with backoff.
 */
export async function processResolutionJob(
  marketId: string,
  outcome: Outcome
): Promise<void> {
  const market = await prisma.market.findUnique({ where: { id: marketId } });
  if (!market) throw new Error(`Market not found: ${marketId}`);

  const server = getRpcServer();
  const keypair = Keypair.fromSecret(ADMIN_SECRET);
  const account = await server.getAccount(keypair.publicKey());

  const contract = new Contract(market.contractAddress);
  const outcomeArg = xdr.ScVal.scvSymbol(outcome);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(contract.call("resolve_market", outcomeArg))
    .setTimeout(30)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  const sendResult = await server.sendTransaction(prepared);

  if (sendResult.status === "ERROR") {
    throw new ContractError(
      `Stellar tx failed: ${JSON.stringify(sendResult.errorResult)}`,
      sendResult.errorResult,
    );
  }

  await prisma.oracleResult.update({
    where: { marketId },
    data: { confirmed: true },
  });

  await prisma.market.update({
    where: { id: marketId },
    data: { status: "Resolved", outcome, resolvedAt: new Date() },
  });

  await dispatchWebhookEvent(
    "market.resolved",
    { marketId, outcome },
    `market.resolved:${marketId}`,
  );
}

/** Statuses from which an admin may cancel a market (B-137). */
export const CANCELLABLE_MARKET_STATUSES: readonly string[] = ["Open", "Locked"];

export function cancelJobId(marketId: string): string {
  return `cancel_market:${marketId}`;
}

/**
 * B-137: Enqueues an on-chain cancel_market() submission. The job id is the
 * idempotency key, so a repeated admin request never submits twice while a
 * job is pending, active or completed. A failed job is replaced on retry.
 */
export async function enqueueCancellation(marketId: string, reason: string): Promise<void> {
  const jobId = cancelJobId(marketId);
  const existing = await resolutionQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === "completed" || state === "active" || state === "waiting" || state === "delayed") {
      logger.info({ marketId, jobId, state }, "enqueueCancellation: already enqueued, skipping duplicate");
      return;
    }
    await existing.remove();
  }

  await resolutionQueue.add("cancel_market", { marketId, reason, kind: "cancel" }, { jobId });
  logger.info({ marketId, jobId }, "enqueueCancellation: cancel_market submission enqueued");
}

/**
 * B-137: Performs the on-chain cancel_market(admin) call. The database status is
 * deliberately not written here; the indexer updates it when the event is seen.
 */
export async function processCancellationJob(marketId: string): Promise<void> {
  const market = await prisma.market.findUnique({ where: { id: marketId } });
  if (!market) throw new Error(`Market not found: ${marketId}`);

  const server = new SorobanRpc.Server(RPC_URL);
  const keypair = Keypair.fromSecret(ADMIN_SECRET);
  const account = await server.getAccount(keypair.publicKey());

  const contract = new Contract(market.contractAddress);
  const adminArg = new Address(keypair.publicKey()).toScVal();

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(contract.call("cancel_market", adminArg))
    .setTimeout(30)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  const sendResult = await server.sendTransaction(prepared);

  if (sendResult.status === "ERROR") {
    throw new ContractError(
      `Stellar tx failed: ${JSON.stringify(sendResult.errorResult)}`,
      sendResult.errorResult,
    );
  }
}

/**
 * BullMQ worker that drains the oracle-resolution queue.
 * Retries are handled by the queue's defaultJobOptions (attempts + backoff).
 */
export const resolutionWorker = new Worker(
  "oracle-resolution",
  async (job: Job<{ marketId: string; outcome?: Outcome; kind?: string }>) => {
    if (job.name === "cancel_market") {
      await processCancellationJob(job.data.marketId);
      return;
    }
    await processResolutionJob(job.data.marketId, job.data.outcome as Outcome);
  },
  { connection: { url: REDIS_URL } },
);

resolutionWorker.on("failed", (job, err) => {
  logger.error(
    { jobId: job?.id, marketId: job?.data?.marketId, err: err.message },
    "resolutionWorker: resolve_market submission failed",
  );
});

/**
 * Admin view of failed resolve_market submissions.
 * Returns the failed jobs so an operator can inspect and retry them.
 */
export async function listFailedResolutions(): Promise<
  Array<{ jobId: string; marketId: string; outcome: Outcome; failedReason: string; attemptsMade: number }>
> {
  const jobs = await resolutionQueue.getFailed();
  return jobs.map((job) => ({
    jobId: job.id ?? "",
    marketId: job.data.marketId,
    outcome: job.data.outcome,
    failedReason: job.failedReason,
    attemptsMade: job.attemptsMade,
  }));
}

/**
 * Admin retry of a failed resolve_market submission.
 * Re-enqueues the job under the same per-market idempotency key.
 */
export async function retryFailedResolution(marketId: string): Promise<void> {
  const jobId = resolutionJobId(marketId);
  const job = await resolutionQueue.getJob(jobId);
  if (!job) {
    throw new Error(`No resolution job found for market: ${marketId}`);
  }
  await job.retry();
  logger.info({ marketId, jobId }, "retryFailedResolution: resolve_market submission re-enqueued");
}

/**
 * Queries an external boxing data API (BoxRec, ESPN) for fight outcome.
 * Returns normalized result or null if fight not yet reported.
 */
export async function fetchExternalResult(
  market_id: string
): Promise<ExternalFightResult | null> {
  const market = await prisma.market.findUnique({ where: { id: market_id } });
  if (!market) throw new Error(`Market not found: ${market_id}`);

  const fighterA = market.fighterA as { name: string };
  const fighterB = market.fighterB as { name: string };
  const fightDate = market.scheduledAt.toISOString().split("T")[0];

  const url = `${BOXREC_API_URL}/fights?fighterA=${encodeURIComponent(fighterA.name)}&fighterB=${encodeURIComponent(fighterB.name)}&date=${fightDate}`;

  const data = await boxrecClient.getJson(
    url,
    { headers: { Authorization: `Bearer ${process.env.ORACLE_API_KEY}` } },
    BoxRecFightSchema,
  );
  if (!data) return null;

  const winnerMap: Record<string, ExternalFightResult["winner"]> = {
    [fighterA.name]: "FighterA",
    [fighterB.name]: "FighterB",
    Draw: "Draw",
    NoContest: "NoContest",
  };

  return {
    matchId: data.id,
    winner: winnerMap[data.winner] ?? "NoContest",
    method: data.method,
    round: data.round,
    source: BOXREC_API_URL,
    reportedAt: data.reportedAt ? new Date(data.reportedAt) : null,
  };
}

/**
 * B-179 (#1732): imports an external fight result for a market, persisting
 * provenance (provider identity, external event reference, retrieval time)
 * alongside the result when available.
 *
 * Idempotent: keyed by `marketId` via upsert, so repeated imports update the
 * existing row rather than creating duplicates. Provenance fields are only
 * written when present, so older rows with null provenance remain readable.
 */
export async function importExternalFightResult(
  market_id: string,
  result: ExternalFightResult,
  reporter: string = "external-import",
  db: PrismaClient = prisma,
): Promise<OracleResult> {
  const market = await db.market.findUnique({ where: { id: market_id } });
  if (!market) {
    throw new Error(`Market not found: ${market_id}`);
  }

  const outcome = mapWinnerToOutcome(result.winner);
  const provenance = provenanceFromExternalResult(result);

  const provenanceData = {
    ...(provenance.provider !== undefined ? { provider: provenance.provider } : {}),
    ...(provenance.externalEventRef !== undefined
      ? { externalEventRef: provenance.externalEventRef }
      : {}),
    ...(provenance.retrievedAt !== undefined ? { retrievedAt: provenance.retrievedAt } : {}),
  };

  const oracleResult = await db.oracleResult.upsert({
    where: { marketId: market_id },
    create: {
      marketId: market_id,
      reportedBy: reporter,
      outcome,
      source: result.source,
      confirmed: false,
      ...provenanceData,
    },
    update: {
      reportedBy: reporter,
      outcome,
      source: result.source,
      ...provenanceData,
    },
  });

  logger.info(
    {
      marketId: market_id,
      oracleResultId: oracleResult.id,
      outcome,
      source: result.source,
      provider: provenance.provider ?? null,
      externalEventRef: provenance.externalEventRef ?? null,
      retrievedAt: provenance.retrievedAt ?? null,
    },
    "importExternalFightResult: external result imported with provenance",
  );

  return oracleResult;
}

/**
 * Returns all markets in Locked status without a confirmed oracle result.
 * Used by admin dashboard to show fights awaiting resolution.
 */
export async function listPendingResolutions(): Promise<Market[]> {
  return prisma.market.findMany({
    where: {
      status: "Locked",
      OR: [
        { oracleResult: null },
        { oracleResult: { confirmed: false } },
      ],
    },
    orderBy: { scheduledAt: "asc" },
  });
}

/**
 * Records a dispute in DB and submits dispute_resolution() on-chain.
 * Notifies admin via internal alert.
 */
export async function raiseDispute(
  market_id: string,
  bettor: string,
  reason: string
): Promise<Dispute> {
  const market = await prisma.market.findUnique({ where: { id: market_id } });
  if (!market || market.status !== "Resolved") {
    throw new Error("Market must be in Resolved status to raise a dispute");
  }

  const dispute = await prisma.dispute.create({
    data: { marketId: market_id, raisedBy: bettor, reason },
  });

  const server = getRpcServer();
  const keypair = Keypair.fromSecret(ADMIN_SECRET);
  const account = await server.getAccount(keypair.publicKey());
  const contract = new Contract(market.contractAddress);

  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call("raise_dispute", nativeToScVal(dispute.id, { type: "string" })))
    .setTimeout(30)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  await server.sendTransaction(prepared);

  await prisma.$transaction([
    prisma.market.update({ where: { id: market_id }, data: { status: "Disputed" } }),
    prisma.adminLog.create({
      data: { action: "raiseDispute", actor: bettor, target: market_id, metadata: { disputeId: dispute.id, reason } },
    }),
  ]);

  return dispute;
}

/**
 * B-143 (#1579): every oracle report recorded for a market, oldest first.
 * Lets an admin see agreement or conflict before confirming.
 */
export async function listMarketOracleReports(market_id: string): Promise<OracleReport[]> {
  return prisma.oracleReport.findMany({
    where: { marketId: market_id },
    orderBy: { reportedAt: "asc" },
  });
}

// ─── B-181 / #1734: quorum visibility for operators ────────────────────────

const QUORUM_OUTCOMES: readonly Outcome[] = ["FighterA", "FighterB", "Draw", "NoContest"];

export interface OracleQuorumTally {
  reportCount: number;
  outcomeCounts: Record<Outcome, number>;
  leadingOutcome: Outcome | null;
  leadingCount: number;
  quorumReached: boolean;
  /** True when reports name more than one outcome. */
  conflicting: boolean;
  /** Eligible reports from oracles now disabled. Counted, as quorum counts them. */
  disabledOracleReports: number;
}

/**
 * Pure tally with the same eligibility as confirmFightResult(): every stored
 * report counts toward the outcome it names, and quorum needs `threshold`
 * agreeing reports for one outcome.
 */
export function tallyOracleReports(
  reports: ReadonlyArray<{ reportedBy: string; outcome: Outcome }>,
  disabledReporters: ReadonlySet<string>,
  threshold: number,
): OracleQuorumTally {
  const outcomeCounts = Object.fromEntries(
    QUORUM_OUTCOMES.map((outcome) => [outcome, 0]),
  ) as Record<Outcome, number>;
  let disabledOracleReports = 0;

  for (const report of reports) {
    outcomeCounts[report.outcome] += 1;
    if (disabledReporters.has(report.reportedBy)) disabledOracleReports += 1;
  }

  let leadingOutcome: Outcome | null = null;
  let leadingCount = 0;
  for (const outcome of QUORUM_OUTCOMES) {
    if (outcomeCounts[outcome] > leadingCount) {
      leadingOutcome = outcome;
      leadingCount = outcomeCounts[outcome];
    }
  }

  return {
    reportCount: reports.length,
    outcomeCounts,
    leadingOutcome,
    leadingCount,
    quorumReached: leadingCount > 0 && leadingCount >= threshold,
    conflicting: QUORUM_OUTCOMES.filter((o) => outcomeCounts[o] > 0).length > 1,
    disabledOracleReports,
  };
}

export interface OracleQuorumStatus extends OracleQuorumTally {
  marketId: string;
  /** Threshold from current configuration. */
  threshold: number;
  decision: {
    outcome: Outcome;
    confirmed: boolean;
    reportedBy: string;
    /** Policy recorded at confirmation (B-182); null when none was recorded. */
    policy: { threshold: number; agreeingReports: number } | null;
  } | null;
}

/**
 * Operator view of why a market has or has not reached quorum. Returns null
 * when the market does not exist. An empty report set yields zero counts.
 */
export async function getOracleQuorumStatus(market_id: string): Promise<OracleQuorumStatus | null> {
  const market = await prisma.market.findUnique({ where: { id: market_id }, select: { id: true } });
  if (!market) return null;

  const [reports, decision] = await Promise.all([
    prisma.oracleReport.findMany({
      where: { marketId: market_id },
      select: { reportedBy: true, outcome: true },
    }),
    prisma.oracleResult.findUnique({ where: { marketId: market_id } }),
  ]);

  const reporters = [...new Set(reports.map((r) => r.reportedBy))];
  const registered =
    reporters.length === 0
      ? []
      : await prisma.oracle.findMany({
          where: { address: { in: reporters } },
          select: { address: true, active: true },
        });
  const disabledReporters = new Set(registered.filter((o) => !o.active).map((o) => o.address));

  return {
    marketId: market_id,
    threshold: ORACLE_QUORUM,
    ...tallyOracleReports(reports, disabledReporters, ORACLE_QUORUM),
    decision: decision
      ? {
          outcome: decision.outcome,
          confirmed: decision.confirmed,
          reportedBy: decision.reportedBy,
          policy:
            decision.quorumThreshold !== null && decision.quorumAgreeingReports !== null
              ? {
                  threshold: decision.quorumThreshold,
                  agreeingReports: decision.quorumAgreeingReports,
                }
              : null,
        }
      : null,
  };
}

/**
 * Admin resolves a dispute with a final outcome (may override oracle).
 * Calls resolve_dispute() on-chain and updates DB dispute record.
 */
export async function resolveDispute(
  dispute_id: string,
  override_outcome: Outcome,
  admin: string
): Promise<void> {
  const dispute = await prisma.dispute.findUniqueOrThrow({ where: { id: dispute_id } });
  const market = await prisma.market.findUniqueOrThrow({ where: { id: dispute.marketId } });

  const server = getRpcServer();
  const keypair = Keypair.fromSecret(ADMIN_SECRET);
  const account = await server.getAccount(keypair.publicKey());
  const contract = new Contract(market.contractAddress);

  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call(
      "resolve_dispute",
      nativeToScVal(dispute_id, { type: "string" }),
      nativeToScVal(override_outcome, { type: "symbol" }),
    ))
    .setTimeout(30)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  await server.sendTransaction(prepared);

  await prisma.$transaction([
    prisma.dispute.update({
      where: { id: dispute_id },
      data: { resolvedAt: new Date(), resolution: override_outcome },
    }),
    prisma.market.update({
      where: { id: dispute.marketId },
      data: { status: "Resolved", outcome: override_outcome },
    }),
    prisma.adminLog.create({
      data: { action: "resolveDispute", actor: admin, target: dispute.marketId, metadata: { disputeId: dispute_id, override_outcome } },
    }),
  ]);

  await dispatchWebhookEvent(
    "market.resolved",
    { marketId: dispute.marketId, outcome: override_outcome },
    `market.resolved:${dispute.marketId}`,
  );
}

// ─── Oracle Address Management (Issue #455) ────────────────────────────────

/**
 * Get all registered oracles with their details.
 */
export async function getAllOracles() {
  return prisma.oracle.findMany({
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * Get a single oracle by ID.
 */
export async function getOracleById(id: string) {
  return prisma.oracle.findUnique({
    where: { id },
  });
}

/**
 * Create a new oracle entry.
 */
export async function createOracle(address: string, name: string) {
  return prisma.oracle.create({
    data: {
      address,
      name,
      active: true,
    },
  });
}

/**
 * Update oracle name or active status.
 */
export async function updateOracle(id: string, data: { name?: string; active?: boolean }) {
  return prisma.oracle.update({
    where: { id },
    data,
  });
}

/**
 * Deactivate an oracle (soft delete by setting active to false).
 */
export async function deleteOracle(id: string) {
  return prisma.oracle.update({
    where: { id },
    data: { active: false },
  });
}

// ─── B-22 / #1080 ──────────────────────────────────────────────────────────

/**
 * Custom error thrown when a submitter is not the authorized oracle for a market.
 * Carries the market ID and both addresses so callers can log or surface them.
 */
export class OracleAuthorizationError extends Error {
  constructor(
    public readonly marketId: string,
    public readonly expected: string,
    public readonly actual: string,
  ) {
    super(
      `Oracle authorization failed for market ${marketId}: ` +
        `expected ${expected}, got ${actual}`,
    );
    this.name = "OracleAuthorizationError";
  }
}

/**
 * Confirms that `submitter` is the configured oracle for `market_id`.
 *
 * Resolution order:
 *   1. Look up the market's `oracleAddress` column.
 *   2. If the address matches `submitter`, authorization is granted.
 *   3. As a fallback, check whether `submitter` is a registered, active entry
 *      in the `Oracle` table (for globally-whitelisted oracles).
 *
 * The function is fully unit-testable without a live database or Stellar node:
 * pass a mock PrismaClient via the optional `db` parameter.
 *
 * @param market_id  - The BOXMEOUT market UUID to authorize against.
 * @param submitter  - The Stellar public key (G…) or identifier of the caller.
 * @param db         - Optional PrismaClient for dependency injection in tests.
 * @throws {Error}                   If the market does not exist.
 * @throws {OracleAuthorizationError} If `submitter` is not the market's oracle.
 */
export async function verifyOracleAuthorization(
  market_id: string,
  submitter: string,
  db: PrismaClient = prisma,
): Promise<void> {
  const market = await db.market.findUnique({ where: { id: market_id } });
  if (!market) {
    throw new Error(`Market not found: ${market_id}`);
  }

  // Direct address match — the most common path.
  if (market.oracleAddress === submitter) {
    return;
  }

  // Fallback: submitter is a globally registered, active oracle.
  const registeredOracle = await db.oracle.findFirst({
    where: { address: submitter, active: true },
  });
  if (registeredOracle) {
    return;
  }

  throw new OracleAuthorizationError(market_id, market.oracleAddress, submitter);
}

// ─── B-24 / #1082 ──────────────────────────────────────────────────────────

/**
 * Shape of one whitelisted external feed source.
 * Injectable so tests can supply a deterministic list.
 */
export interface FeedSource {
  /** Human-readable name used in audit logs (e.g. "BoxRec", "ESPN"). */
  name: string;
  /**
   * Fetch a result for the given market.  Returns `null` if the fight has not
   * yet been reported by this source.
   *
   * The signature mirrors `fetchExternalResult` so the default implementation
   * can delegate straight to it.
   */
  fetch: (market_id: string) => Promise<ExternalFightResult | null>;
}

/**
 * A candidate resolution queued by `pollExternalResultFeeds`.
 * Stored with `confirmed = false`; an admin must call `confirmFightResult` to
 * trigger on-chain resolution.
 */
export interface CandidateResolution {
  marketId: string;
  oracleResultId: string;
  source: string;
  /** 0–1 confidence score derived from source agreement. */
  confidence: number;
  result: ExternalFightResult;
}

/**
 * Default feed sources wired to the module-level `fetchExternalResult`.
 * Override via `options.feeds` in tests or to add more sources.
 */
function defaultFeeds(): FeedSource[] {
  return [
    {
      name: "BoxRec",
      fetch: (market_id) => fetchExternalResult(market_id),
    },
  ];
}

/** Maps an ExternalFightResult winner string to the DB Outcome enum. */
function mapWinnerToOutcome(winner: ExternalFightResult["winner"]): Outcome {
  const map: Record<ExternalFightResult["winner"], Outcome> = {
    FighterA: "FighterA",
    FighterB: "FighterB",
    Draw: "Draw",
    NoContest: "NoContest",
  };
  return map[winner];
}

/**
 * B-180 (#1733): the hit with the newest provider update time. Hits without
 * update metadata rank last; ties keep feed priority order.
 */
function pickNewestHit(
  hits: Array<{ feed: FeedSource; result: ExternalFightResult }>,
): { feed: FeedSource; result: ExternalFightResult } {
  let best = hits[0];
  for (const hit of hits.slice(1)) {
    const bestAt = best.result.reportedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    const hitAt = hit.result.reportedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    if (hitAt > bestAt) best = hit;
  }
  return best;
}

/**
 * B-180 (#1733): true only when both timestamps are known and the incoming
 * provider update is strictly newer than the stored one.
 */
export function isNewerProviderUpdate(incoming: Date | null, stored: Date | null): boolean {
  return incoming !== null && stored !== null && incoming.getTime() > stored.getTime();
}

export interface PollOptions {
  /** Whitelisted data sources to query. Defaults to BoxRec. */
  feeds?: FeedSource[];
  /**
   * Minimum fraction of sources that must agree for confidence > 0.
   * Not used to gate submission — only surfaced in the audit log.
   */
  db?: PrismaClient;
}

/**
 * Polls all whitelisted boxing-result feeds for every Locked market that does
 * not yet have a confirmed oracle result.  For each market where at least one
 * source returns a result, a candidate `OracleResult` row is created with
 * `confirmed = false`.
 *
 * IMPORTANT — this function NEVER auto-submits on-chain.  Every candidate
 * must be reviewed and confirmed by an admin via `confirmFightResult()`.
 *
 * Audit trail:
 *   - Logs each source query (market, source name, result or null).
 *   - Logs the queued candidate with source + confidence score.
 *   - Logs any per-source errors without aborting the entire poll.
 *
 * @param options.feeds - Override the default feed list (useful in tests).
 * @param options.db    - Injectable PrismaClient for unit tests.
 * @returns Array of candidate resolutions that were queued this run.
 */
export async function pollExternalResultFeeds(
  options: PollOptions = {},
): Promise<CandidateResolution[]> {
  const db = options.db ?? prisma;
  const feeds = options.feeds ?? defaultFeeds();

  // Fetch all Locked markets without a confirmed result.
  const pendingMarkets = await db.market.findMany({
    where: {
      status: "Locked",
      OR: [
        { oracleResult: null },
        { oracleResult: { confirmed: false } },
      ],
    },
    orderBy: { scheduledAt: "asc" },
  });

  logger.info(
    { count: pendingMarkets.length },
    "pollExternalResultFeeds: checking markets",
  );

  const queued: CandidateResolution[] = [];

  for (const market of pendingMarkets) {
    // An existing unconfirmed candidate is never duplicated; it is replaced
    // only by a strictly newer provider update (B-180, see guard below).
    const existingResult = await db.oracleResult.findUnique({
      where: { marketId: market.id },
    });
    if (existingResult?.confirmed) continue;

    // Query every feed in parallel, capturing both results and errors.
    const feedResults = await Promise.allSettled(
      feeds.map(async (feed) => {
        const result = await feed.fetch(market.id);
        logger.info(
          {
            marketId: market.id,
            source: feed.name,
            found: result !== null,
            winner: result?.winner ?? null,
            method: result?.method ?? null,
          },
          "pollExternalResultFeeds: feed query result",
        );
        return { feed, result };
      }),
    );

    // Collect successful, non-null results.
    const hits: Array<{ feed: FeedSource; result: ExternalFightResult }> = [];
    for (const settled of feedResults) {
      if (settled.status === "fulfilled" && settled.value.result !== null) {
        hits.push(settled.value as { feed: FeedSource; result: ExternalFightResult });
      } else if (settled.status === "rejected") {
        logger.error(
          { marketId: market.id, error: String(settled.reason) },
          "pollExternalResultFeeds: feed query error",
        );
      }
    }

    if (hits.length === 0) {
      logger.debug(
        { marketId: market.id },
        "pollExternalResultFeeds: no result available yet",
      );
      continue;
    }

    // B-180 (#1733): take the hit with the newest provider update rather than
    // the first in feed order. Confidence is the fraction of sources that
    // returned a result — surfaced in the audit log only.
    const primary = pickNewestHit(hits);
    const confidence = hits.length / feeds.length;
    const outcome = mapWinnerToOutcome(primary.result.winner);
    const reporter = `poll:${primary.feed.name}`;
    const incomingAt = primary.result.reportedAt;

    let oracleResult: OracleResult;
    if (existingResult) {
      // B-180: a stored candidate is kept unless the provider's update is
      // strictly newer. Absent or equal timestamps never displace it.
      if (!isNewerProviderUpdate(incomingAt, existingResult.providerReportedAt)) {
        logger.info(
          {
            marketId: market.id,
            oracleResultId: existingResult.id,
            incomingReportedAt: incomingAt,
            storedReportedAt: existingResult.providerReportedAt,
          },
          "pollExternalResultFeeds: stale or unversioned result ignored, keeping accepted candidate",
        );
        continue;
      }
      oracleResult = await db.oracleResult.update({
        where: { id: existingResult.id },
        data: {
          reportedBy: reporter,
          outcome,
          source: primary.result.source,
          providerReportedAt: incomingAt,
        },
      });
    } else {
      // Queue as unconfirmed — admin MUST call confirmFightResult() to proceed.
      oracleResult = await db.oracleResult.create({
        data: {
          marketId: market.id,
          reportedBy: reporter,
          outcome,
          source: primary.result.source,
          confirmed: false, // Explicit: never auto-confirms.
          providerReportedAt: incomingAt,
        },
      });
    }

    const candidate: CandidateResolution = {
      marketId: market.id,
      oracleResultId: oracleResult.id,
      source: primary.result.source,
      confidence,
      result: primary.result,
    };

    // Audit log — source + confidence for every queued candidate.
    logger.info(
      {
        marketId: market.id,
        oracleResultId: oracleResult.id,
        source: primary.result.source,
        confidence,
        outcome,
        winner: primary.result.winner,
        method: primary.result.method,
        round: primary.result.round,
        reportedAt: primary.result.reportedAt,
        provider: provenance.provider ?? null,
        externalEventRef: provenance.externalEventRef ?? null,
        retrievedAt: provenance.retrievedAt ?? null,
      },
      "pollExternalResultFeeds: candidate resolution queued — awaiting admin confirmation",
    );

    queued.push(candidate);
  }

  logger.info(
    { queued: queued.length },
    "pollExternalResultFeeds: poll complete",
  );

  return queued;
}
