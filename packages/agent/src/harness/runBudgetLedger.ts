/**
 * Monotonic Cross-Worker `RunBudgetLedger` (`packages/agent/src/harness/runBudgetLedger.ts`).
 *
 * Enforces exact integer `usd_micros` (`1 USD = 1_000_000 usd_micros`) conservation across
 * concurrent multi-worktree / multi-subagent runs (`docs/plugins/05-budgeted-specialized-agents-and-issue-closer-spec.md`
 * §2.2 & `docs/plugins/06-daytoday-zeratul-dev-plugins-spec.md` Wave `DD-1`):
 *
 *   spentUsdMicros + reservedUsdMicros + remainingUsdMicros === capUsdMicros
 *   0 <= spentUsdMicros <= capUsdMicros
 *   0 <= reservedUsdMicros <= capUsdMicros
 *   0 <= remainingUsdMicros <= capUsdMicros
 *
 * Pricing Law (`AGENTS.md`):
 *   Every estimate, reservation, and settlement prices cloud models strictly at published
 *   vendor GA On-Demand list rates (`Neon`: $3.00/$0.15/$15.00, `Carbon`: $4.00/$0.20/$20.00,
 *   `Helium`: $1.50/$0.075/$7.50 per 1M; local PQ4A/Zealot/Dragoon/Tassadar = $0.00).
 *
 * Band Verdicts (aligned with `RSI_CUTOFF_*`):
 *   - `OK`:               utilization < 70%
 *   - `SOFT_70_WARN`:     70% <= utilization < 85%
 *   - `SOFT_85_CONSERVE`: 85% <= utilization < 100% (auto-swaps `max-speed` -> `frugal`)
 *   - `HARD_100_STOP`:    utilization >= 100% (blocks all further paid reserves fail-closed)
 *
 * Timer Discipline:
 *   Lease wall-clock ceilings (`maxWallMs`) are enforced via deterministic deadline timestamps
 *   plus optional abort-controller expiry handles that are ALWAYS cleared on settle/release/dispose
 *   so `activeTimerCount === 0` at rest (`0` leaked timers).
 */
import { Context, Effect, Layer, Schema, Semaphore } from "effect"
import { computeTBenchTrialCost, resolveTBenchModelPricing } from "../tbench/tbenchPareto.ts"

export const USD_MICROS_PER_DOLLAR = 1_000_000 as const
export const DEFAULT_WORKER_MAX_WALL_MS = 600_000 as const

export const RUN_BUDGET_SOFT_70_BPS = 7_000 as const
export const RUN_BUDGET_SOFT_85_BPS = 8_500 as const
export const RUN_BUDGET_HARD_100_BPS = 10_000 as const

export const RunBudgetBandSchema = Schema.Literals([
  "OK",
  "SOFT_70_WARN",
  "SOFT_85_CONSERVE",
  "HARD_100_STOP"
])
export type RunBudgetBand = typeof RunBudgetBandSchema.Type

export const RunBudgetProfileSchema = Schema.Literals(["frugal", "balanced", "max-speed"])
export type RunBudgetProfile = typeof RunBudgetProfileSchema.Type

export const RunBudgetLeaseStatusSchema = Schema.Literals([
  "active",
  "settled",
  "released",
  "expired"
])
export type RunBudgetLeaseStatus = typeof RunBudgetLeaseStatusSchema.Type

export const RunBudgetLeaseSchema = Schema.Struct({
  leaseId: Schema.String,
  runId: Schema.String,
  workerId: Schema.String,
  reservedUsdMicros: Schema.Int,
  settledUsdMicros: Schema.Int,
  refundedUsdMicros: Schema.Int,
  uncappedActualUsdMicros: Schema.Int,
  maxWallMs: Schema.Int,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  settledAtMs: Schema.NullOr(Schema.Number),
  status: RunBudgetLeaseStatusSchema,
  model: Schema.optionalKey(Schema.String)
})
export type RunBudgetLease = typeof RunBudgetLeaseSchema.Type

export const RunBudgetStatusSchema = Schema.Struct({
  runId: Schema.String,
  capUsdMicros: Schema.Int,
  perWorkerCapUsdMicros: Schema.NullOr(Schema.Int),
  spentUsdMicros: Schema.Int,
  reservedUsdMicros: Schema.Int,
  remainingUsdMicros: Schema.Int,
  utilizationBps: Schema.Int,
  spentUtilizationBps: Schema.Int,
  band: RunBudgetBandSchema,
  configuredProfile: RunBudgetProfileSchema,
  effectiveProfile: RunBudgetProfileSchema,
  autoConservedFromMaxSpeed: Schema.Boolean,
  activeLeaseCount: Schema.Int,
  settledLeaseCount: Schema.Int,
  expiredLeaseCount: Schema.Int,
  conservationOk: Schema.Boolean
})
export type RunBudgetStatus = typeof RunBudgetStatusSchema.Type

export type RunBudgetErrorCode =
  | "RUN_NOT_FOUND"
  | "RUN_ALREADY_EXISTS"
  | "INVALID_AMOUNT"
  | "RSI_CUTOFF_TAG_SPEND_CAP"
  | "PER_WORKER_CAP_EXCEEDED"
  | "LEASE_NOT_FOUND"
  | "LEASE_NOT_ACTIVE"
  | "LEASE_WALL_CLOCK_EXPIRED"

export class RunBudgetLedgerError extends Schema.TaggedError<RunBudgetLedgerError>()(
  "RunBudgetLedgerError",
  {
    code: Schema.String,
    runId: Schema.optionalKey(Schema.String),
    leaseId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export function usdToMicros(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0
  return Math.round(usd * USD_MICROS_PER_DOLLAR)
}

export function microsToUsd(micros: number): number {
  if (!Number.isFinite(micros)) return 0
  return micros / USD_MICROS_PER_DOLLAR
}

export function formatPublishedGaUsd(micros: number): string {
  return `$${microsToUsd(Math.max(0, Math.trunc(micros))).toFixed(2)}`
}

/**
 * Computes exact integer `usd_micros` at published vendor GA On-Demand list rates
 * (`tbenchPareto.ts` — never discounted OpenAgents gateway/subscription rates).
 */
export function computePublishedGaCostUsdMicros(input: {
  readonly model: string
  readonly provider?: string | undefined
  readonly promptTokens: number
  readonly cachedPromptTokens?: number | undefined
  readonly cacheWritePromptTokens?: number | undefined
  readonly decodeTokens: number
}): number {
  const rates = resolveTBenchModelPricing({
    model: input.model,
    provider: input.provider
  })
  const breakdown = computeTBenchTrialCost({
    promptTokens: input.promptTokens,
    cachedPromptTokens: input.cachedPromptTokens,
    cacheWritePromptTokens: input.cacheWritePromptTokens,
    decodeTokens: input.decodeTokens,
    tAgentSec: 0,
    rates
  })
  return usdToMicros(breakdown.apiCostUsd)
}

export function computeRunBudgetBand(
  usedUsdMicros: number,
  capUsdMicros: number
): { readonly band: RunBudgetBand; readonly utilizationBps: number } {
  if (capUsdMicros <= 0) {
    return { band: "HARD_100_STOP", utilizationBps: RUN_BUDGET_HARD_100_BPS }
  }
  const clampedUsed = Math.max(0, usedUsdMicros)
  const utilizationBps = Math.floor((clampedUsed * 10_000) / capUsdMicros)
  if (clampedUsed >= capUsdMicros || utilizationBps >= RUN_BUDGET_HARD_100_BPS) {
    return { band: "HARD_100_STOP", utilizationBps: Math.max(RUN_BUDGET_HARD_100_BPS, utilizationBps) }
  }
  if (utilizationBps >= RUN_BUDGET_SOFT_85_BPS) {
    return { band: "SOFT_85_CONSERVE", utilizationBps }
  }
  if (utilizationBps >= RUN_BUDGET_SOFT_70_BPS) {
    return { band: "SOFT_70_WARN", utilizationBps }
  }
  return { band: "OK", utilizationBps }
}

export function resolveEffectiveBudgetProfile(
  configured: RunBudgetProfile,
  band: RunBudgetBand
): { readonly effectiveProfile: RunBudgetProfile; readonly autoConservedFromMaxSpeed: boolean } {
  if (
    configured === "max-speed" &&
    (band === "SOFT_85_CONSERVE" || band === "HARD_100_STOP")
  ) {
    return { effectiveProfile: "frugal", autoConservedFromMaxSpeed: true }
  }
  return { effectiveProfile: configured, autoConservedFromMaxSpeed: false }
}

export interface CreateRunBudgetInput {
  readonly runId: string
  readonly capUsdMicros: number
  readonly perWorkerCapUsdMicros?: number | undefined
  readonly initialProfile?: RunBudgetProfile | undefined
  readonly defaultMaxWallMs?: number | undefined
}

export interface ReserveBudgetLeaseOptions {
  readonly maxWallMs?: number | undefined
  readonly nowMs?: number | undefined
  readonly attachWallTimer?: boolean | undefined
  readonly onWallTimeout?: ((leaseId: string) => void) | undefined
}

export interface SettleBudgetLeaseOptions {
  readonly nowMs?: number | undefined
  readonly model?: string | undefined
}

export interface SettleBudgetLeaseResult {
  readonly lease: RunBudgetLease
  readonly status: RunBudgetStatus
  readonly overageCappedUsdMicros: number
}

interface InternalLeaseState {
  readonly leaseId: string
  readonly runId: string
  readonly workerId: string
  readonly reservedUsdMicros: number
  settledUsdMicros: number
  refundedUsdMicros: number
  uncappedActualUsdMicros: number
  readonly maxWallMs: number
  readonly createdAtMs: number
  readonly expiresAtMs: number
  settledAtMs: number | null
  status: RunBudgetLeaseStatus
  model?: string | undefined
  timerHandle?: ReturnType<typeof setTimeout> | undefined
}

interface InternalRunState {
  readonly runId: string
  readonly capUsdMicros: number
  readonly perWorkerCapUsdMicros: number | null
  readonly defaultMaxWallMs: number
  configuredProfile: RunBudgetProfile
  spentUsdMicros: number
  reservedUsdMicros: number
  remainingUsdMicros: number
  readonly leaseIds: Set<string>
  settledLeaseCount: number
  expiredLeaseCount: number
}

function assertNonNegSafeInt(value: number, label: string, runId?: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RunBudgetLedgerError({
      code: "INVALID_AMOUNT",
      ...(runId ? { runId } : {}),
      message: `${label} must be a non-negative safe integer usd_micros; got ${String(value)}.`
    })
  }
}

function snapshotLease(l: InternalLeaseState): RunBudgetLease {
  return {
    leaseId: l.leaseId,
    runId: l.runId,
    workerId: l.workerId,
    reservedUsdMicros: l.reservedUsdMicros,
    settledUsdMicros: l.settledUsdMicros,
    refundedUsdMicros: l.refundedUsdMicros,
    uncappedActualUsdMicros: l.uncappedActualUsdMicros,
    maxWallMs: l.maxWallMs,
    createdAtMs: l.createdAtMs,
    expiresAtMs: l.expiresAtMs,
    settledAtMs: l.settledAtMs,
    status: l.status,
    ...(l.model ? { model: l.model } : {})
  }
}

export interface RunBudgetLedgerOptions {
  readonly now?: (() => number) | undefined
}

/**
 * Atomic cross-worker `RunBudgetLedger` supporting both synchronous calls and serialized
 * Effect 4 fiber-safe operations (`Semaphore.make(1)`).
 */
export class RunBudgetLedger {
  private readonly mutex: Semaphore.Semaphore
  private readonly nowFn: () => number
  private readonly runs = new Map<string, InternalRunState>()
  private readonly leases = new Map<string, InternalLeaseState>()
  private readonly activeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private leaseSeq = 0

  constructor(options: RunBudgetLedgerOptions = {}, mutex?: Semaphore.Semaphore) {
    this.nowFn = options.now ?? (() => Date.now())
    this.mutex = mutex ?? Semaphore.makeUnsafe(1)
  }

  static make(options: RunBudgetLedgerOptions = {}): Effect.Effect<RunBudgetLedger> {
    return Effect.map(Semaphore.make(1), (mutex) => new RunBudgetLedger(options, mutex))
  }

  get activeTimerCount(): number {
    return this.activeTimers.size
  }

  private clearLeaseTimer(lease: InternalLeaseState): void {
    const handle = this.activeTimers.get(lease.leaseId) ?? lease.timerHandle
    if (handle !== undefined) {
      clearTimeout(handle)
      this.activeTimers.delete(lease.leaseId)
      lease.timerHandle = undefined
    }
  }

  private buildStatus(run: InternalRunState): RunBudgetStatus {
    const used = run.spentUsdMicros + run.reservedUsdMicros
    const { band, utilizationBps } = computeRunBudgetBand(used, run.capUsdMicros)
    const spentUtilizationBps =
      run.capUsdMicros > 0
        ? Math.floor((Math.max(0, run.spentUsdMicros) * 10_000) / run.capUsdMicros)
        : RUN_BUDGET_HARD_100_BPS
    const { effectiveProfile, autoConservedFromMaxSpeed } = resolveEffectiveBudgetProfile(
      run.configuredProfile,
      band
    )
    let activeLeaseCount = 0
    for (const lid of run.leaseIds) {
      if (this.leases.get(lid)?.status === "active") {
        activeLeaseCount += 1
      }
    }
    const conservationOk =
      run.spentUsdMicros >= 0 &&
      run.reservedUsdMicros >= 0 &&
      run.remainingUsdMicros >= 0 &&
      run.spentUsdMicros + run.reservedUsdMicros + run.remainingUsdMicros === run.capUsdMicros &&
      run.spentUsdMicros + run.reservedUsdMicros <= run.capUsdMicros

    return {
      runId: run.runId,
      capUsdMicros: run.capUsdMicros,
      perWorkerCapUsdMicros: run.perWorkerCapUsdMicros,
      spentUsdMicros: run.spentUsdMicros,
      reservedUsdMicros: run.reservedUsdMicros,
      remainingUsdMicros: run.remainingUsdMicros,
      utilizationBps,
      spentUtilizationBps,
      band,
      configuredProfile: run.configuredProfile,
      effectiveProfile,
      autoConservedFromMaxSpeed,
      activeLeaseCount,
      settledLeaseCount: run.settledLeaseCount,
      expiredLeaseCount: run.expiredLeaseCount,
      conservationOk
    }
  }

  private expireStaleLeasesUnlocked(runId: string, nowMs: number): number {
    const run = this.runs.get(runId)
    if (!run) return 0
    let expired = 0
    for (const lid of run.leaseIds) {
      const lease = this.leases.get(lid)
      if (!lease || lease.status !== "active") continue
      if (nowMs >= lease.expiresAtMs) {
        this.clearLeaseTimer(lease)
        lease.status = "expired"
        lease.settledAtMs = nowMs
        lease.settledUsdMicros = 0
        lease.refundedUsdMicros = lease.reservedUsdMicros
        run.reservedUsdMicros -= lease.reservedUsdMicros
        run.remainingUsdMicros += lease.reservedUsdMicros
        run.expiredLeaseCount += 1
        expired += 1
      }
    }
    return expired
  }

  createRun(input: CreateRunBudgetInput): RunBudgetStatus {
    const runId = input.runId.trim()
    if (!runId) {
      throw new RunBudgetLedgerError({
        code: "INVALID_AMOUNT",
        message: "runId must be a non-empty string."
      })
    }
    if (this.runs.has(runId)) {
      throw new RunBudgetLedgerError({
        code: "RUN_ALREADY_EXISTS",
        runId,
        message: `RunBudgetLedger run '${runId}' already exists.`
      })
    }
    assertNonNegSafeInt(input.capUsdMicros, "capUsdMicros", runId)
    if (input.perWorkerCapUsdMicros !== undefined) {
      assertNonNegSafeInt(input.perWorkerCapUsdMicros, "perWorkerCapUsdMicros", runId)
    }
    const defaultMaxWallMs = Math.max(
      1,
      Math.trunc(input.defaultMaxWallMs ?? DEFAULT_WORKER_MAX_WALL_MS)
    )
    const run: InternalRunState = {
      runId,
      capUsdMicros: input.capUsdMicros,
      perWorkerCapUsdMicros:
        input.perWorkerCapUsdMicros !== undefined
          ? Math.min(input.capUsdMicros, input.perWorkerCapUsdMicros)
          : null,
      defaultMaxWallMs,
      configuredProfile: input.initialProfile ?? "balanced",
      spentUsdMicros: 0,
      reservedUsdMicros: 0,
      remainingUsdMicros: input.capUsdMicros,
      leaseIds: new Set<string>(),
      settledLeaseCount: 0,
      expiredLeaseCount: 0
    }
    this.runs.set(runId, run)
    return this.buildStatus(run)
  }

  ensureRun(input: CreateRunBudgetInput): RunBudgetStatus {
    const existing = this.runs.get(input.runId.trim())
    if (existing) return this.buildStatus(existing)
    return this.createRun(input)
  }

  setProfile(runId: string, profile: RunBudgetProfile): RunBudgetStatus {
    const run = this.runs.get(runId)
    if (!run) {
      throw new RunBudgetLedgerError({
        code: "RUN_NOT_FOUND",
        runId,
        message: `RunBudgetLedger run '${runId}' does not exist.`
      })
    }
    run.configuredProfile = profile
    return this.buildStatus(run)
  }

  expireStaleLeases(runId: string, nowMs?: number): number {
    return this.expireStaleLeasesUnlocked(runId, nowMs ?? this.nowFn())
  }

  reserve(
    runId: string,
    workerId: string,
    estimateUsdMicros: number,
    options: ReserveBudgetLeaseOptions = {}
  ): { readonly lease: RunBudgetLease; readonly status: RunBudgetStatus } {
    const run = this.runs.get(runId)
    if (!run) {
      throw new RunBudgetLedgerError({
        code: "RUN_NOT_FOUND",
        runId,
        message: `RunBudgetLedger run '${runId}' does not exist.`
      })
    }
    const cleanWorker = workerId.trim()
    if (!cleanWorker) {
      throw new RunBudgetLedgerError({
        code: "INVALID_AMOUNT",
        runId,
        message: "workerId must be non-empty."
      })
    }
    if (!Number.isSafeInteger(estimateUsdMicros) || estimateUsdMicros <= 0) {
      throw new RunBudgetLedgerError({
        code: "INVALID_AMOUNT",
        runId,
        message: `estimateUsdMicros must be a positive safe integer; got ${String(estimateUsdMicros)}.`
      })
    }
    const nowMs = options.nowMs ?? this.nowFn()
    this.expireStaleLeasesUnlocked(runId, nowMs)

    if (run.perWorkerCapUsdMicros !== null && estimateUsdMicros > run.perWorkerCapUsdMicros) {
      throw new RunBudgetLedgerError({
        code: "PER_WORKER_CAP_EXCEEDED",
        runId,
        message: `Worker '${cleanWorker}' requested ${estimateUsdMicros} usd_micros exceeding per-worker cap ${run.perWorkerCapUsdMicros}.`
      })
    }

    if (run.remainingUsdMicros < estimateUsdMicros) {
      throw new RunBudgetLedgerError({
        code: "RSI_CUTOFF_TAG_SPEND_CAP",
        runId,
        message: `Run '${runId}' remaining budget (${run.remainingUsdMicros} usd_micros) cannot satisfy worker '${cleanWorker}' lease (${estimateUsdMicros} usd_micros).`
      })
    }

    const maxWallMs = Math.max(1, Math.trunc(options.maxWallMs ?? run.defaultMaxWallMs))
    this.leaseSeq += 1
    const leaseId = `lease_${runId}_${this.leaseSeq}`
    const lease: InternalLeaseState = {
      leaseId,
      runId,
      workerId: cleanWorker,
      reservedUsdMicros: estimateUsdMicros,
      settledUsdMicros: 0,
      refundedUsdMicros: 0,
      uncappedActualUsdMicros: 0,
      maxWallMs,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + maxWallMs,
      settledAtMs: null,
      status: "active"
    }

    run.remainingUsdMicros -= estimateUsdMicros
    run.reservedUsdMicros += estimateUsdMicros
    run.leaseIds.add(leaseId)
    this.leases.set(leaseId, lease)

    if (options.attachWallTimer === true) {
      const handle = setTimeout(() => {
        this.activeTimers.delete(leaseId)
        lease.timerHandle = undefined
        if (lease.status === "active") {
          this.expireStaleLeasesUnlocked(runId, lease.expiresAtMs)
          options.onWallTimeout?.(leaseId)
        }
      }, maxWallMs)
      handle.unref?.()
      lease.timerHandle = handle
      this.activeTimers.set(leaseId, handle)
    }

    return {
      lease: snapshotLease(lease),
      status: this.buildStatus(run)
    }
  }

  settle(
    leaseId: string,
    actualPublishedGaUsdMicros: number,
    options: SettleBudgetLeaseOptions = {}
  ): SettleBudgetLeaseResult {
    const lease = this.leases.get(leaseId)
    if (!lease) {
      throw new RunBudgetLedgerError({
        code: "LEASE_NOT_FOUND",
        leaseId,
        message: `RunBudgetLedger lease '${leaseId}' not found.`
      })
    }
    const run = this.runs.get(lease.runId)
    if (!run) {
      throw new RunBudgetLedgerError({
        code: "RUN_NOT_FOUND",
        runId: lease.runId,
        leaseId,
        message: `RunBudgetLedger run '${lease.runId}' not found.`
      })
    }
    if (lease.status !== "active") {
      throw new RunBudgetLedgerError({
        code: "LEASE_NOT_ACTIVE",
        runId: lease.runId,
        leaseId,
        message: `Lease '${leaseId}' is already '${lease.status}'.`
      })
    }
    assertNonNegSafeInt(actualPublishedGaUsdMicros, "actualPublishedGaUsdMicros", lease.runId)

    const nowMs = options.nowMs ?? this.nowFn()
    this.clearLeaseTimer(lease)

    // Exact usd_micros conservation: release the reserved amount back, then deduct the
    // settled published-GA cost strictly bounded by available cap (0 overspend invariant).
    const availableForThisLease = lease.reservedUsdMicros + run.remainingUsdMicros
    const committed = Math.min(actualPublishedGaUsdMicros, availableForThisLease)
    const overageCappedUsdMicros = Math.max(0, actualPublishedGaUsdMicros - committed)

    run.reservedUsdMicros -= lease.reservedUsdMicros
    if (committed <= lease.reservedUsdMicros) {
      const refund = lease.reservedUsdMicros - committed
      run.remainingUsdMicros += refund
      lease.refundedUsdMicros = refund
    } else {
      const extraFromPool = committed - lease.reservedUsdMicros
      run.remainingUsdMicros -= extraFromPool
      lease.refundedUsdMicros = 0
    }
    run.spentUsdMicros += committed
    run.settledLeaseCount += 1

    lease.settledUsdMicros = committed
    lease.uncappedActualUsdMicros = actualPublishedGaUsdMicros
    lease.settledAtMs = nowMs
    lease.status = "settled"
    if (options.model) {
      lease.model = options.model
    }

    return {
      lease: snapshotLease(lease),
      status: this.buildStatus(run),
      overageCappedUsdMicros
    }
  }

  release(leaseId: string, nowMs?: number): { readonly lease: RunBudgetLease; readonly status: RunBudgetStatus } {
    const lease = this.leases.get(leaseId)
    if (!lease) {
      throw new RunBudgetLedgerError({
        code: "LEASE_NOT_FOUND",
        leaseId,
        message: `RunBudgetLedger lease '${leaseId}' not found.`
      })
    }
    const run = this.runs.get(lease.runId)
    if (!run) {
      throw new RunBudgetLedgerError({
        code: "RUN_NOT_FOUND",
        runId: lease.runId,
        leaseId,
        message: `RunBudgetLedger run '${lease.runId}' not found.`
      })
    }
    if (lease.status !== "active") {
      return { lease: snapshotLease(lease), status: this.buildStatus(run) }
    }
    this.clearLeaseTimer(lease)
    run.reservedUsdMicros -= lease.reservedUsdMicros
    run.remainingUsdMicros += lease.reservedUsdMicros
    lease.settledUsdMicros = 0
    lease.refundedUsdMicros = lease.reservedUsdMicros
    lease.settledAtMs = nowMs ?? this.nowFn()
    lease.status = "released"
    return {
      lease: snapshotLease(lease),
      status: this.buildStatus(run)
    }
  }

  status(runId: string, nowMs?: number): RunBudgetStatus {
    const run = this.runs.get(runId)
    if (!run) {
      throw new RunBudgetLedgerError({
        code: "RUN_NOT_FOUND",
        runId,
        message: `RunBudgetLedger run '${runId}' does not exist.`
      })
    }
    this.expireStaleLeasesUnlocked(runId, nowMs ?? this.nowFn())
    return this.buildStatus(run)
  }

  listLeases(runId: string): ReadonlyArray<RunBudgetLease> {
    const run = this.runs.get(runId)
    if (!run) return []
    const out: Array<RunBudgetLease> = []
    for (const lid of run.leaseIds) {
      const lease = this.leases.get(lid)
      if (lease) out.push(snapshotLease(lease))
    }
    return out
  }

  dispose(): void {
    for (const handle of this.activeTimers.values()) {
      clearTimeout(handle)
    }
    this.activeTimers.clear()
    for (const lease of this.leases.values()) {
      lease.timerHandle = undefined
    }
  }

  // -------------------------------------------------------------------------
  // Effect 4 Fiber-Safe Serialized Operations (`Semaphore.withPermits(1)`)
  // -------------------------------------------------------------------------

  readonly createRunEffect = (
    input: CreateRunBudgetInput
  ): Effect.Effect<RunBudgetStatus, RunBudgetLedgerError> =>
    this.mutex.withPermits(1)(
      Effect.try({
        try: () => this.createRun(input),
        catch: (err) =>
          err instanceof RunBudgetLedgerError
            ? err
            : new RunBudgetLedgerError({ code: "INVALID_AMOUNT", message: String(err) })
      })
    )

  readonly reserveEffect = (
    runId: string,
    workerId: string,
    estimateUsdMicros: number,
    options: ReserveBudgetLeaseOptions = {}
  ): Effect.Effect<
    { readonly lease: RunBudgetLease; readonly status: RunBudgetStatus },
    RunBudgetLedgerError
  > =>
    this.mutex.withPermits(1)(
      Effect.try({
        try: () => this.reserve(runId, workerId, estimateUsdMicros, options),
        catch: (err) =>
          err instanceof RunBudgetLedgerError
            ? err
            : new RunBudgetLedgerError({ code: "INVALID_AMOUNT", runId, message: String(err) })
      })
    )

  readonly settleEffect = (
    leaseId: string,
    actualPublishedGaUsdMicros: number,
    options: SettleBudgetLeaseOptions = {}
  ): Effect.Effect<SettleBudgetLeaseResult, RunBudgetLedgerError> =>
    this.mutex.withPermits(1)(
      Effect.try({
        try: () => this.settle(leaseId, actualPublishedGaUsdMicros, options),
        catch: (err) =>
          err instanceof RunBudgetLedgerError
            ? err
            : new RunBudgetLedgerError({ code: "INVALID_AMOUNT", leaseId, message: String(err) })
      })
    )

  readonly releaseEffect = (
    leaseId: string,
    nowMs?: number
  ): Effect.Effect<
    { readonly lease: RunBudgetLease; readonly status: RunBudgetStatus },
    RunBudgetLedgerError
  > =>
    this.mutex.withPermits(1)(
      Effect.try({
        try: () => this.release(leaseId, nowMs),
        catch: (err) =>
          err instanceof RunBudgetLedgerError
            ? err
            : new RunBudgetLedgerError({ code: "INVALID_AMOUNT", leaseId, message: String(err) })
      })
    )

  readonly statusEffect = (
    runId: string,
    nowMs?: number
  ): Effect.Effect<RunBudgetStatus, RunBudgetLedgerError> =>
    this.mutex.withPermits(1)(
      Effect.try({
        try: () => this.status(runId, nowMs),
        catch: (err) =>
          err instanceof RunBudgetLedgerError
            ? err
            : new RunBudgetLedgerError({ code: "RUN_NOT_FOUND", runId, message: String(err) })
      })
    )
}

export class RunBudgetLedgerService extends Context.Service<
  RunBudgetLedgerService,
  RunBudgetLedger
>()("@openagentsinc/agent/RunBudgetLedgerService") {
  static readonly layer: Layer.Layer<RunBudgetLedgerService> = Layer.effect(
    RunBudgetLedgerService,
    Effect.acquireRelease(RunBudgetLedger.make(), (ledger) => Effect.sync(() => ledger.dispose()))
  )
}
