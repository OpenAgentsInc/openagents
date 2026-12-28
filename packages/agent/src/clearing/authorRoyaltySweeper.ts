/**
 * Stage 6 (`PLG-06`, `#14933`) — Cycle-Safe Transitive `dependencies[]` Royalty Fan-Out,
 * Sub-Satoshi Carry-Over Ledger & Coax-Exact Idempotent Payout Sweeper (`author-royalty-wire.coax`).
 * Companion 3-hop + `ATIF` `kind:3198` Hamilton DAG & Psionic Gym gate live in `pluginRoyaltyDag.ts`.
 */
import { type ModularModuleClass } from "@openagentsinc/shared/modular-span-bridge.ts"
import {
  AUTHOR_ROYALTY_V1_SCHEMA,
  CAPABILITY_PAYOUT_V1_SCHEMA,
  ConservationViolationError,
  NonConvertibleXpError,
  PLUGIN_MAX_BPS,
  PLUGIN_MAX_MSAT,
  PluginWireValidationError,
  assertXpNonConvertibleToMoney,
  encodeAuthorRoyaltyV1Jcs,
  encodeCapabilityPayoutV1Jcs,
  formatUsdMicrosExact,
  isNonZeroLowerHex64,
  isSafeNonNegativeInt,
  isSafePositiveInt,
  sha256HexJcs,
  validateAuthorRoyaltyV1,
  validateCapabilityPayoutV1,
  validateCapabilityReceiptV1,
  validatePluginDependencies,
  type AuthorRoyaltyV1,
  type CapabilityPayoutNetwork,
  type CapabilityPayoutV1,
  type CapabilityReceiptV1,
  type NipXpAwardV1,
  type PluginDependencyRef
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

const SECRET_COMMITMENT_PREFIX_RE = /^(lnbc|lntb|lnsb|nsec1|xprv|tprv)/i
const PERIOD_ID_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const MIN_COAX_PERIOD_UNIX_SECONDS = 946_684_800 // 2000-01-01T00:00:00Z
const MAX_COAX_PERIOD_UNIX_SECONDS = 32_503_679_999 // 2999-12-31T23:59:59Z
const DEFAULT_VERDICT_DIGEST = "b".repeat(64)

export class AuthorRoyaltySweeperError extends Schema.TaggedError<AuthorRoyaltySweeperError>()(
  "AuthorRoyaltySweeperError",
  {
    code: Schema.Literals([
      "missing_dependencies_for_nonzero_dep_msat",
      "invalid_period_id",
      "invalid_verdict_digest",
      "untruthful_settlement_commitment",
      "settlement_driver_failed",
      "receipt_already_swept",
      "invalid_loco_attribution_bps",
      "cyclic_dependency_dag",
      "invalid_modular_stack_split"
    ]),
    authorPubkey: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export type ModularDagContributorRole =
  | "cartridge_author"
  | "trunk_diloco_contributor"
  | "atif_trace_contributor"
  | "upstream_module"

export interface ModularDagDependencyEdge {
  readonly nodeId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly weightBps: number
  readonly role?: ModularDagContributorRole | undefined
}

export interface ModularCartridgeRoyaltyInput {
  readonly cartridgeId: string
  readonly moduleClass?: ModularModuleClass | undefined
  readonly weightSha256: string
  readonly authorPubkey: string
  readonly attributionShareBps?: number | undefined
  readonly quarantined?: boolean | undefined
  readonly depShareBps?: number | undefined
  readonly dependencies?: ReadonlyArray<ModularDagDependencyEdge> | undefined
}

export interface ComputeLocoWeightedDagSplitsInput {
  readonly priceMsat: number
  readonly priceUsdMicros?: number | undefined
  readonly platformShareBps?: number | undefined
  readonly cartridges: ReadonlyArray<ModularCartridgeRoyaltyInput>
  readonly attributionShareBps?: Readonly<Record<string, number>> | undefined
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<ModularDagDependencyEdge>> | undefined
  readonly fallbackAuthorPubkey?: string | undefined
  readonly rejectCycles?: boolean | undefined
}

export interface ModularRoyaltyUiSummary {
  readonly totalFormattedUsd: string
  readonly authorPoolFormattedUsd: string
  readonly upstreamDagFormattedUsd: string
  readonly platformFormattedUsd: string
  readonly cartridgeShares: ReadonlyArray<{
    readonly cartridgeId: string
    readonly attributionShareBps: number
    readonly formattedUsd: string
    readonly quarantined: boolean
  }>
}

export interface ModularUpstreamRoyaltyLeg {
  readonly nodeId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly role: ModularDagContributorRole
  readonly hopDepth: number
  readonly allocatedMsat: number
}

export interface CartridgeRoyaltyAllocation {
  readonly cartridgeId: string
  readonly weightSha256: string
  readonly authorPubkey: string
  readonly attributionShareBps: number
  readonly quarantined: boolean
  readonly poolMsat: number
  readonly directAuthorMsat: number
  readonly upstreamDepMsat: number
  readonly upstreamLegs: ReadonlyArray<ModularUpstreamRoyaltyLeg>
}

export interface LocoWeightedDagSplitResult {
  readonly priceMsat: number
  readonly authorMsat: number
  readonly depMsat: number
  readonly platformMsat: number
  readonly cartridgeAllocations: ReadonlyArray<CartridgeRoyaltyAllocation>
  readonly msatByAuthorPubkey: ReadonlyMap<string, number>
  readonly uiSummary: ModularRoyaltyUiSummary
}

export interface TransitiveDependencyLeg {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly hopDepth: number
  readonly allocatedMsat: number
}

export interface TransitiveFanOutResult {
  readonly depMsat: number
  readonly legs: ReadonlyArray<TransitiveDependencyLeg>
  readonly msatByAuthorPubkey: ReadonlyMap<string, number>
  readonly cycleEdgesSkipped: number
}

export interface AccrueReceiptRoyaltiesInput {
  readonly receipt: CapabilityReceiptV1
  readonly rootPluginId?: string | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<PluginDependencyRef>> | undefined
}

export interface AccrueReceiptRoyaltiesResult {
  readonly receiptDigest: string
  readonly duplicate: boolean
  readonly outcome: CapabilityReceiptV1["outcome"]
  readonly accruedDirectAuthorMsat: number
  readonly accruedDependencyMsat: number
  readonly authorDeltasMsat: ReadonlyMap<string, number>
  readonly transitiveFanOut: TransitiveFanOutResult
}

export interface AuthorPayoutDriverRequest {
  readonly payoutId: string
  readonly authorPubkey: string
  readonly amountSat: number
  readonly heldAfterMsat: number
  readonly receiptsDigest: string
  readonly network: CapabilityPayoutNetwork
}

export interface AuthorPayoutDriverResult {
  readonly realBitcoinMoved: boolean
  readonly settledAt: number
  readonly settlementCommitment: string
}

export interface AuthorPayoutSettlementDriver {
  readonly settleAuthorPayout: (
    request: AuthorPayoutDriverRequest
  ) =>
    | Effect.Effect<AuthorPayoutDriverResult, AuthorRoyaltySweeperError>
    | Promise<AuthorPayoutDriverResult>
    | AuthorPayoutDriverResult
}

export interface AuthorPayoutAsyncSettlementDriver {
  readonly settleAuthorPayout: (
    request: AuthorPayoutDriverRequest
  ) => Promise<AuthorPayoutDriverResult> | AuthorPayoutDriverResult
}

export interface SweepSettledRoyaltiesOptions {
  readonly network?: CapabilityPayoutNetwork | undefined
  readonly periodId?: string | undefined
  readonly verdictDigest?: string | undefined
  readonly settlementDriver?: AuthorPayoutSettlementDriver | undefined
  /** Optional replay target: re-running a settled `(receiptsDigest, authorPubkey)` returns cached records idempotently. */
  readonly replayKeys?:
    | ReadonlyArray<{
        readonly receiptsDigest: string
        readonly authorPubkey: string
      }>
    | undefined
}

export interface SweepSettledRoyaltiesAsyncOptions
  extends Omit<SweepSettledRoyaltiesOptions, "settlementDriver"> {
  readonly settlementDriver?: AuthorPayoutAsyncSettlementDriver | undefined
}

export interface SettledAuthorSweepEntry {
  readonly idempotencyKey: string
  readonly replayed: boolean
  readonly authorPubkey: string
  readonly amountSat: number
  readonly heldAfterMsat: number
  readonly receiptsDigest: string
  readonly authorRoyalty: AuthorRoyaltyV1
  readonly authorRoyaltyJcs: string
  readonly capabilityPayout: CapabilityPayoutV1
  readonly capabilityPayoutJcs: string
}

export interface SweepSettledRoyaltiesResult {
  readonly entries: ReadonlyArray<SettledAuthorSweepEntry>
  readonly heldSubSatoshiMsatByAuthor: ReadonlyMap<string, number>
}

export interface ReverseAccruedReceiptResult {
  readonly receiptId: string
  readonly receiptDigest: string
  readonly reversed: boolean
  readonly alreadyReversed: boolean
  readonly reversedTotalMsat: number
  readonly authorReversalsMsat: ReadonlyMap<string, number>
}

export function isValidCoaxPeriodId(periodId: string): boolean {
  const m = PERIOD_ID_RE.exec(periodId)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  return year >= 2000 && year <= 2999 && month >= 1 && month <= 12 && day >= 1 && day <= 31
}

export function formatUtcPeriodIdFromSeconds(unixSeconds: number): string {
  const finiteSec = Number.isFinite(unixSeconds)
    ? Math.floor(unixSeconds)
    : MIN_COAX_PERIOD_UNIX_SECONDS
  const clampedSec = Math.min(
    MAX_COAX_PERIOD_UNIX_SECONDS,
    Math.max(MIN_COAX_PERIOD_UNIX_SECONDS, finiteSec)
  )
  return new Date(clampedSec * 1_000).toISOString().slice(0, 10)
}

/**
 * Deterministic Hamilton largest-remainder integer split over `BigInt` weights.
 * Guarantees `sum(out) === poolMsat` with `0` msat dust loss for every `poolMsat >= 0`.
 */
export function splitPoolMsatLargestRemainder(
  poolMsat: number,
  candidates: ReadonlyArray<PluginDependencyRef>
): ReadonlyArray<{ readonly ref: PluginDependencyRef; readonly msat: number }> {
  if (!isSafeNonNegativeInt(poolMsat, PLUGIN_MAX_MSAT)) {
    throw new ConservationViolationError({
      reason: "invalid_dep_pool_msat",
      priceMsat: poolMsat,
      computedMsat: 0,
      message: `Invalid dependency pool msat: ${String(poolMsat)}`
    })
  }
  if (poolMsat === 0 || candidates.length === 0) {
    return candidates.map((ref) => ({ ref, msat: 0 }))
  }

  const rawWeightSum = candidates.reduce((acc, c) => acc + BigInt(Math.max(0, c.weightBps)), 0n)
  const useEqualFallback = rawWeightSum === 0n
  const totalWeight = useEqualFallback ? BigInt(candidates.length) : rawWeightSum
  const poolBig = BigInt(poolMsat)

  const quotients: Array<bigint> = []
  const remainders: Array<{
    readonly index: number
    readonly rem: bigint
    readonly weightBps: number
    readonly authorPubkey: string
    readonly pluginId: string
  }> = []

  let quotientSum = 0n
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i]!
    const w = useEqualFallback ? 1n : BigInt(Math.max(0, c.weightBps))
    const prod = poolBig * w
    const q = prod / totalWeight
    const r = prod % totalWeight
    quotients.push(q)
    quotientSum += q
    remainders.push({
      index: i,
      rem: r,
      weightBps: c.weightBps,
      authorPubkey: c.authorPubkey,
      pluginId: c.pluginId
    })
  }

  const leftover = Number(poolBig - quotientSum)
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1
    if (b.weightBps !== a.weightBps) return b.weightBps - a.weightBps
    if (a.authorPubkey !== b.authorPubkey) {
      return a.authorPubkey < b.authorPubkey ? -1 : 1
    }
    return a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0
  })

  for (let k = 0; k < leftover; k += 1) {
    const winner = remainders[k]
    if (winner) {
      quotients[winner.index] = (quotients[winner.index] ?? 0n) + 1n
    }
  }

  const out = candidates.map((ref, idx) => ({
    ref,
    msat: Number(quotients[idx] ?? 0n)
  }))

  const checkSum = out.reduce((acc, item) => acc + item.msat, 0)
  if (checkSum !== poolMsat) {
    throw new ConservationViolationError({
      reason: "largest_remainder_conservation_bug",
      priceMsat: poolMsat,
      computedMsat: checkSum,
      message: `Largest-remainder split sum (${checkSum}) !== poolMsat (${poolMsat}).`
    })
  }

  return out
}

function makeNodeKey(pluginId: string, releaseDigest: string): string {
  return `${pluginId}@${releaseDigest}`
}

/**
 * Cycle-safe topological BFS/DAG fan-out of `depMsat` across direct `dependencies[]` and optional
 * multi-hop upstream `dependencyGraph` entries.
 *
 * Every path tracks visited `(pluginId, pluginId@releaseDigest)` ancestors so arbitrary cycles
 * (`A -> B -> A` or self-loops) terminate deterministically while conserving 100% of `depMsat`.
 */
export function fanOutTransitiveDependencyMsat(input: {
  readonly depMsat: number
  readonly rootPluginId?: string | undefined
  readonly rootReleaseDigest?: string | undefined
  readonly dependencies: ReadonlyArray<PluginDependencyRef>
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<PluginDependencyRef>> | undefined
}): TransitiveFanOutResult {
  if (!isSafeNonNegativeInt(input.depMsat, PLUGIN_MAX_MSAT)) {
    throw new ConservationViolationError({
      reason: "invalid_dep_msat",
      priceMsat: input.depMsat,
      computedMsat: 0,
      message: `depMsat (${String(input.depMsat)}) must be a non-negative integer.`
    })
  }

  const validatedRootDeps = validatePluginDependencies(input.dependencies, input.rootPluginId)

  if (input.depMsat === 0) {
    return {
      depMsat: 0,
      legs: [],
      msatByAuthorPubkey: new Map(),
      cycleEdgesSkipped: 0
    }
  }

  if (validatedRootDeps.length === 0) {
    throw new AuthorRoyaltySweeperError({
      code: "missing_dependencies_for_nonzero_dep_msat",
      message: `Receipt carries dep_msat=${input.depMsat} > 0, but dependencies[] is empty.`
    })
  }

  const initialVisited = new Set<string>()
  if (input.rootPluginId) {
    initialVisited.add(input.rootPluginId)
    if (input.rootReleaseDigest) {
      initialVisited.add(makeNodeKey(input.rootPluginId, input.rootReleaseDigest))
    }
  }

  interface BfsQueueItem {
    readonly ref: PluginDependencyRef
    readonly hopDepth: number
    readonly poolMsat: number
    readonly visited: ReadonlySet<string>
  }

  const firstHopSplits = splitPoolMsatLargestRemainder(input.depMsat, validatedRootDeps)
  const queue: Array<BfsQueueItem> = []
  for (const item of firstHopSplits) {
    if (item.msat <= 0) continue
    const nextVisited = new Set(initialVisited)
    nextVisited.add(item.ref.pluginId)
    nextVisited.add(makeNodeKey(item.ref.pluginId, item.ref.releaseDigest))
    queue.push({
      ref: item.ref,
      hopDepth: 1,
      poolMsat: item.msat,
      visited: nextVisited
    })
  }

  const legs: Array<TransitiveDependencyLeg> = []
  const msatByAuthor = new Map<string, number>()
  let cycleEdgesSkipped = 0
  let head = 0

  const addAuthorMsat = (ref: PluginDependencyRef, hopDepth: number, amountMsat: number): void => {
    if (amountMsat <= 0) return
    legs.push({
      pluginId: ref.pluginId,
      releaseDigest: ref.releaseDigest,
      authorPubkey: ref.authorPubkey,
      hopDepth,
      allocatedMsat: amountMsat
    })
    msatByAuthor.set(ref.authorPubkey, (msatByAuthor.get(ref.authorPubkey) ?? 0) + amountMsat)
  }

  while (head < queue.length) {
    const cur = queue[head]!
    head += 1

    const rawChildren =
      input.dependencyGraph?.get(makeNodeKey(cur.ref.pluginId, cur.ref.releaseDigest)) ??
      input.dependencyGraph?.get(cur.ref.pluginId) ??
      []

    if (rawChildren.length === 0) {
      addAuthorMsat(cur.ref, cur.hopDepth, cur.poolMsat)
      continue
    }

    const validatedChildren = validatePluginDependencies(rawChildren, cur.ref.pluginId)
    const acyclicChildren: Array<PluginDependencyRef> = []
    for (const child of validatedChildren) {
      const childNodeKey = makeNodeKey(child.pluginId, child.releaseDigest)
      if (cur.visited.has(child.pluginId) || cur.visited.has(childNodeKey)) {
        cycleEdgesSkipped += 1
        continue
      }
      acyclicChildren.push(child)
    }

    const forwardBpsSum = acyclicChildren.reduce(
      (acc, child) => acc + Math.max(0, child.weightBps),
      0
    )
    const clampedForwardBps = Math.min(PLUGIN_MAX_BPS, forwardBpsSum)

    if (acyclicChildren.length === 0 || clampedForwardBps <= 0) {
      addAuthorMsat(cur.ref, cur.hopDepth, cur.poolMsat)
      continue
    }

    const forwardedMsat = Number((BigInt(cur.poolMsat) * BigInt(clampedForwardBps)) / 10_000n)
    const retainedMsat = cur.poolMsat - forwardedMsat

    if (retainedMsat > 0) {
      addAuthorMsat(cur.ref, cur.hopDepth, retainedMsat)
    }

    if (forwardedMsat > 0) {
      const childSplits = splitPoolMsatLargestRemainder(forwardedMsat, acyclicChildren)
      for (const childSplit of childSplits) {
        if (childSplit.msat <= 0) continue
        const childVisited = new Set(cur.visited)
        childVisited.add(childSplit.ref.pluginId)
        childVisited.add(makeNodeKey(childSplit.ref.pluginId, childSplit.ref.releaseDigest))
        queue.push({
          ref: childSplit.ref,
          hopDepth: cur.hopDepth + 1,
          poolMsat: childSplit.msat,
          visited: childVisited
        })
      }
    }
  }

  let totalAllocated = 0
  for (const val of msatByAuthor.values()) {
    totalAllocated += val
  }
  if (totalAllocated !== input.depMsat) {
    throw new ConservationViolationError({
      reason: "transitive_dep_conservation_mismatch",
      priceMsat: input.depMsat,
      computedMsat: totalAllocated,
      message: `Transitive dependency fan-out sum (${totalAllocated}) !== dep_msat (${input.depMsat}).`
    })
  }

  return {
    depMsat: input.depMsat,
    legs,
    msatByAuthorPubkey: msatByAuthor,
    cycleEdgesSkipped
  }
}

interface AuthorAccrualBucket {
  accruedMsat: number
  readonly pendingReceiptDigests: Set<string>
  latestSettledAt: number
}

interface AccruedReceiptRecord {
  readonly receiptId: string
  readonly receiptDigest: string
  readonly authorDeltasMsat: ReadonlyMap<string, number>
  reversed: boolean
}

function assertTruthfulSettlementOutcome(
  driverResult: AuthorPayoutDriverResult,
  authorPubkey: string
): void {
  if (driverResult.realBitcoinMoved) {
    if (
      !isSafePositiveInt(driverResult.settledAt) ||
      !isNonZeroLowerHex64(driverResult.settlementCommitment) ||
      SECRET_COMMITMENT_PREFIX_RE.test(driverResult.settlementCommitment)
    ) {
      throw new AuthorRoyaltySweeperError({
        code: "untruthful_settlement_commitment",
        authorPubkey,
        message:
          "real_bitcoin_moved === true requires settled_at > 0 and a verified non-zero 64-hex preimage/txid."
      })
    }
  } else if (driverResult.settledAt !== 0 || driverResult.settlementCommitment !== "") {
    throw new AuthorRoyaltySweeperError({
      code: "untruthful_settlement_commitment",
      authorPubkey,
      message:
        'real_bitcoin_moved === false requires settled_at === 0 and settlement_commitment === "".'
    })
  }
}

function computeReceiptsBatchDigest(receiptDigests: ReadonlyArray<string>): string {
  const sorted = [...new Set(receiptDigests)].sort()
  if (sorted.length === 1 && isNonZeroLowerHex64(sorted[0])) {
    return sorted[0]
  }
  return sha256HexJcs(sorted)
}

function buildPayoutId(receiptsDigest: string, authorPubkey: string): string {
  const hash = sha256HexJcs({
    domain: "openagents.capability.payout-id.v1",
    receiptsDigest,
    authorPubkey
  })
  return `po_${hash.slice(0, 32)}`
}

/**
 * Stateful, deterministic, idempotent royalty ledger & sweeper (`PLG-06`, `#14933`).
 */
export class AuthorRoyaltySweeper {
  private readonly defaultSettlementDriver?: AuthorPayoutSettlementDriver | undefined
  private readonly ingestedReceiptDigests = new Set<string>()
  private readonly accruedReceiptsByKey = new Map<string, AccruedReceiptRecord>()
  private readonly authorBuckets = new Map<string, AuthorAccrualBucket>()
  private readonly inFlightSweepKeys = new Set<string>()
  private readonly inFlightReservedMsatByAuthor = new Map<string, number>()
  private readonly settledByIdempotencyKey = new Map<string, SettledAuthorSweepEntry>()
  private readonly authorRoyaltyLog: Array<AuthorRoyaltyV1> = []
  private readonly capabilityPayoutLog: Array<CapabilityPayoutV1> = []

  constructor(options?: { readonly settlementDriver?: AuthorPayoutSettlementDriver | undefined }) {
    this.defaultSettlementDriver = options?.settlementDriver
  }

  /**
   * Hard `NIP-XP != Money` guard: attempting to feed any `NIP-XP` (`kind:3193`) badge or score
   * into the royalty sweeper deterministically throws `NonConvertibleXpError`.
   */
  rejectXpConversion(xpOrPoints: NipXpAwardV1 | number): never {
    return assertXpNonConvertibleToMoney(xpOrPoints)
  }

  getHeldMsatForAuthor(authorPubkey: string): number {
    return this.authorBuckets.get(authorPubkey.trim().toLowerCase())?.accruedMsat ?? 0
  }

  getAllHeldMsatByAuthor(): ReadonlyMap<string, number> {
    const out = new Map<string, number>()
    const keys = [...this.authorBuckets.keys()].sort()
    for (const k of keys) {
      const msat = this.authorBuckets.get(k)?.accruedMsat ?? 0
      if (msat > 0) {
        out.set(k, msat)
      }
    }
    return out
  }

  getInFlightReservedMsatByAuthor(): ReadonlyMap<string, number> {
    const out = new Map<string, number>()
    const keys = [...this.inFlightReservedMsatByAuthor.keys()].sort()
    for (const k of keys) {
      const msat = this.inFlightReservedMsatByAuthor.get(k) ?? 0
      if (msat > 0) {
        out.set(k, msat)
      }
    }
    return out
  }

  getAuthorRoyaltyRecords(): ReadonlyArray<AuthorRoyaltyV1> {
    return [...this.authorRoyaltyLog]
  }

  getCapabilityPayoutRecords(): ReadonlyArray<CapabilityPayoutV1> {
    return [...this.capabilityPayoutLog]
  }

  getSettledEntry(
    receiptsDigest: string,
    authorPubkey: string
  ): SettledAuthorSweepEntry | undefined {
    const key = `${receiptsDigest.trim().toLowerCase()}:${authorPubkey.trim().toLowerCase()}`
    return this.settledByIdempotencyKey.get(key)
  }

  /**
   * Validates `receipt` (`openagents.capability.receipt.v1`), enforces zero accrual on unserved
   * outcomes (`"refunded" | "failed_before_answer"`), deduplicates by `receiptDigest`, and accrues
   * `author_msat` + transitive `dep_msat` legs into per-author msat buckets.
   */
  accrueCapabilityReceipt(input: AccrueReceiptRoyaltiesInput): AccrueReceiptRoyaltiesResult {
    const validated = validateCapabilityReceiptV1(input.receipt)
    const receiptDigest = sha256HexJcs(validated)

    if (validated.outcome !== "served") {
      return {
        receiptDigest,
        duplicate: this.ingestedReceiptDigests.has(receiptDigest),
        outcome: validated.outcome,
        accruedDirectAuthorMsat: 0,
        accruedDependencyMsat: 0,
        authorDeltasMsat: new Map(),
        transitiveFanOut: {
          depMsat: 0,
          legs: [],
          msatByAuthorPubkey: new Map(),
          cycleEdgesSkipped: 0
        }
      }
    }

    if (
      this.ingestedReceiptDigests.has(receiptDigest) ||
      this.accruedReceiptsByKey.has(validated.receipt_id)
    ) {
      return {
        receiptDigest,
        duplicate: true,
        outcome: validated.outcome,
        accruedDirectAuthorMsat: 0,
        accruedDependencyMsat: 0,
        authorDeltasMsat: new Map(),
        transitiveFanOut: {
          depMsat: validated.dep_msat,
          legs: [],
          msatByAuthorPubkey: new Map(),
          cycleEdgesSkipped: 0
        }
      }
    }

    const synthesizedDeps: ReadonlyArray<PluginDependencyRef> =
      input.dependencies && input.dependencies.length > 0
        ? input.dependencies
        : validated.dep_msat > 0 && isNonZeroLowerHex64(validated.dep_author_pubkey)
          ? [
              {
                pluginId: "upstream/primary",
                releaseDigest: validated.release_digest,
                authorPubkey: validated.dep_author_pubkey,
                weightBps: PLUGIN_MAX_BPS
              }
            ]
          : []

    const fanOut = fanOutTransitiveDependencyMsat({
      depMsat: validated.dep_msat,
      rootPluginId: input.rootPluginId,
      rootReleaseDigest: validated.release_digest,
      dependencies: synthesizedDeps,
      dependencyGraph: input.dependencyGraph
    })

    // Conservation sanity check before mutating state
    if (validated.author_msat + fanOut.depMsat + validated.platform_msat !== validated.price_msat) {
      throw new ConservationViolationError({
        reason: "sweeper_conservation_violation",
        priceMsat: validated.price_msat,
        computedMsat: validated.author_msat + fanOut.depMsat + validated.platform_msat,
        message: "Receipt split failed conservation inside AuthorRoyaltySweeper."
      })
    }

    this.ingestedReceiptDigests.add(receiptDigest)

    const deltas = new Map<string, number>()
    const creditAuthor = (pubkey: string, deltaMsat: number): void => {
      if (deltaMsat <= 0) return
      const cleanPub = pubkey.trim().toLowerCase()
      deltas.set(cleanPub, (deltas.get(cleanPub) ?? 0) + deltaMsat)
      let bucket = this.authorBuckets.get(cleanPub)
      if (!bucket) {
        bucket = {
          accruedMsat: 0,
          pendingReceiptDigests: new Set(),
          latestSettledAt: validated.settled_at
        }
        this.authorBuckets.set(cleanPub, bucket)
      }
      bucket.accruedMsat += deltaMsat
      bucket.pendingReceiptDigests.add(receiptDigest)
      if (validated.settled_at > bucket.latestSettledAt) {
        bucket.latestSettledAt = validated.settled_at
      }
    }

    creditAuthor(validated.author_pubkey, validated.author_msat)
    for (const [depAuthor, depLegMsat] of fanOut.msatByAuthorPubkey.entries()) {
      creditAuthor(depAuthor, depLegMsat)
    }

    const record: AccruedReceiptRecord = {
      receiptId: validated.receipt_id,
      receiptDigest,
      authorDeltasMsat: new Map(deltas),
      reversed: false
    }
    this.accruedReceiptsByKey.set(validated.receipt_id, record)
    this.accruedReceiptsByKey.set(receiptDigest, record)

    return {
      receiptDigest,
      duplicate: false,
      outcome: validated.outcome,
      accruedDirectAuthorMsat: validated.author_msat,
      accruedDependencyMsat: fanOut.depMsat,
      authorDeltasMsat: deltas,
      transitiveFanOut: fanOut
    }
  }

  /**
   * Accrues a pre-planned multi-hop DAG split (`pluginRoyaltyDag.ts`) against a verified
   * `CapabilityReceiptV1` while enforcing `sum(msatByAuthorPubkey) + platform_msat === price_msat`.
   */
  accruePlannedReceiptAllocations(input: {
    readonly receipt: CapabilityReceiptV1
    readonly msatByAuthorPubkey: ReadonlyMap<string, number>
  }): { readonly receiptDigest: string; readonly duplicate: boolean } {
    const validated = validateCapabilityReceiptV1(input.receipt)
    const receiptDigest = sha256HexJcs(validated)
    if (validated.outcome !== "served") return { receiptDigest, duplicate: false }
    if (this.ingestedReceiptDigests.has(receiptDigest) || this.accruedReceiptsByKey.has(validated.receipt_id)) {
      return { receiptDigest, duplicate: true }
    }
    let totalPayees = 0
    for (const val of input.msatByAuthorPubkey.values()) totalPayees += val
    if (totalPayees + validated.platform_msat !== validated.price_msat) {
      throw new ConservationViolationError({
        reason: "sweeper_conservation_violation",
        priceMsat: validated.price_msat,
        computedMsat: totalPayees + validated.platform_msat,
        message: "Planned DAG split failed conservation inside AuthorRoyaltySweeper."
      })
    }
    this.ingestedReceiptDigests.add(receiptDigest)
    const deltas = new Map<string, number>()
    for (const [pubkey, deltaMsat] of input.msatByAuthorPubkey.entries()) {
      if (deltaMsat <= 0) continue
      const cleanPub = pubkey.trim().toLowerCase()
      deltas.set(cleanPub, (deltas.get(cleanPub) ?? 0) + deltaMsat)
      let bucket = this.authorBuckets.get(cleanPub)
      if (!bucket) {
        bucket = { accruedMsat: 0, pendingReceiptDigests: new Set(), latestSettledAt: validated.settled_at }
        this.authorBuckets.set(cleanPub, bucket)
      }
      bucket.accruedMsat += deltaMsat
      bucket.pendingReceiptDigests.add(receiptDigest)
      if (validated.settled_at > bucket.latestSettledAt) bucket.latestSettledAt = validated.settled_at
    }
    const record: AccruedReceiptRecord = { receiptId: validated.receipt_id, receiptDigest, authorDeltasMsat: new Map(deltas), reversed: false }
    this.accruedReceiptsByKey.set(validated.receipt_id, record)
    this.accruedReceiptsByKey.set(receiptDigest, record)
    return { receiptDigest, duplicate: false }
  }

  /**
   * Atomically claws back unswept `author_msat` + transitive `dep_msat` legs accrued for a
   * receipt when a call transitions to `"failed_before_answer"` or `"refunded"`.
   * Leaves `0` held or sweepable msat from the reversed call while keeping `ingestedReceiptDigests`
   * populated so stale served receipts cannot be replayed after reversal.
   */
  reverseAccruedReceipt(receiptIdOrDigest: string): ReverseAccruedReceiptResult {
    const cleanKey = receiptIdOrDigest.trim()
    const record =
      this.accruedReceiptsByKey.get(cleanKey) ??
      this.accruedReceiptsByKey.get(cleanKey.toLowerCase())
    if (!record) {
      return {
        receiptId: cleanKey,
        receiptDigest: "",
        reversed: false,
        alreadyReversed: false,
        reversedTotalMsat: 0,
        authorReversalsMsat: new Map()
      }
    }
    if (record.reversed) {
      return {
        receiptId: record.receiptId,
        receiptDigest: record.receiptDigest,
        reversed: false,
        alreadyReversed: true,
        reversedTotalMsat: 0,
        authorReversalsMsat: new Map()
      }
    }

    for (const [authorPubkey, deltaMsat] of record.authorDeltasMsat.entries()) {
      const bucket = this.authorBuckets.get(authorPubkey)
      if (!bucket || bucket.accruedMsat < deltaMsat) {
        throw new AuthorRoyaltySweeperError({
          code: "receipt_already_swept",
          authorPubkey,
          message: `Cannot claw back ${deltaMsat} msat for author ${authorPubkey} on receipt ${record.receiptId}: royalty bucket (${bucket?.accruedMsat ?? 0} msat) was already swept.`
        })
      }
    }

    let reversedTotalMsat = 0
    for (const [authorPubkey, deltaMsat] of record.authorDeltasMsat.entries()) {
      const bucket = this.authorBuckets.get(authorPubkey)!
      bucket.accruedMsat -= deltaMsat
      bucket.pendingReceiptDigests.delete(record.receiptDigest)
      if (bucket.accruedMsat === 0) {
        this.authorBuckets.delete(authorPubkey)
      } else if (bucket.pendingReceiptDigests.size === 0) {
        bucket.pendingReceiptDigests.add(
          sha256HexJcs({
            domain: "openagents.royalty.carry-after-reversal.v1",
            authorPubkey,
            heldMsat: bucket.accruedMsat
          })
        )
      }
      reversedTotalMsat += deltaMsat
    }
    record.reversed = true

    return {
      receiptId: record.receiptId,
      receiptDigest: record.receiptDigest,
      reversed: true,
      alreadyReversed: false,
      reversedTotalMsat,
      authorReversalsMsat: new Map(record.authorDeltasMsat)
    }
  }

  reverseAccruedReceiptEffect(
    receiptIdOrDigest: string
  ): Effect.Effect<ReverseAccruedReceiptResult, AuthorRoyaltySweeperError> {
    return Effect.try({
      try: () => this.reverseAccruedReceipt(receiptIdOrDigest),
      catch: (err) =>
        err instanceof AuthorRoyaltySweeperError
          ? err
          : new AuthorRoyaltySweeperError({
              code: "receipt_already_swept",
              message: String(err)
            })
    })
  }

  /**
   * Sweeps all authors with `accruedMsat >= 1000` (`amount_sat >= 1`), carrying `held_after_msat = accruedMsat % 1000`
   * forward and emitting idempotent `openagents.executor.author-royalty.v1` + `openagents.capability.payout.v1` records.
   */
  sweepSettledRoyaltiesEffect(
    options: SweepSettledRoyaltiesOptions = {}
  ): Effect.Effect<
    SweepSettledRoyaltiesResult,
    AuthorRoyaltySweeperError | PluginWireValidationError | NonConvertibleXpError
  > {
    const self = this
    return Effect.gen(function* () {
      const network: CapabilityPayoutNetwork = options.network ?? "regtest"
      const verdictDigest = (options.verdictDigest ?? DEFAULT_VERDICT_DIGEST).trim().toLowerCase()
      if (!isNonZeroLowerHex64(verdictDigest)) {
        return yield* new AuthorRoyaltySweeperError({
          code: "invalid_verdict_digest",
          message: "verdictDigest must be a non-zero lowercase 64-hex SHA-256 digest."
        })
      }
      if (options.periodId !== undefined && !isValidCoaxPeriodId(options.periodId)) {
        return yield* new AuthorRoyaltySweeperError({
          code: "invalid_period_id",
          message: `periodId "${options.periodId}" must match YYYY-MM-DD within Coax year bounds 2000..2999.`
        })
      }

      const entries: Array<SettledAuthorSweepEntry> = []

      // 1. Serve explicit idempotent replay requests first (`0` double-payouts!)
      for (const replayReq of options.replayKeys ?? []) {
        const cleanDigest = replayReq.receiptsDigest.trim().toLowerCase()
        const cleanAuthor = replayReq.authorPubkey.trim().toLowerCase()
        const idemKey = `${cleanDigest}:${cleanAuthor}`
        const cached = self.settledByIdempotencyKey.get(idemKey)
        if (cached) {
          entries.push({ ...cached, replayed: true })
        }
      }

      // 2. Sweep eligible author buckets in deterministic lexical pubkey order
      const sortedAuthors = [...self.authorBuckets.keys()].sort()
      for (const authorPubkey of sortedAuthors) {
        const bucket = self.authorBuckets.get(authorPubkey)
        if (!bucket || bucket.accruedMsat < 1_000) {
          continue
        }

        const amountSat = Math.floor(bucket.accruedMsat / 1_000)
        const heldAfterMsat = bucket.accruedMsat % 1_000
        if (amountSat < 1) {
          continue
        }

        const receiptsDigest = computeReceiptsBatchDigest([...bucket.pendingReceiptDigests])
        const idempotencyKey = `${receiptsDigest}:${authorPubkey}`
        const existing = self.settledByIdempotencyKey.get(idempotencyKey)
        if (existing) {
          entries.push({ ...existing, replayed: true })
          continue
        }
        if (self.inFlightSweepKeys.has(idempotencyKey)) {
          continue
        }

        // Atomically claim `reservedMsat` BEFORE yielding to async settlement driver so concurrent
        // fibers under PCT scheduling can never double-sweep the same accrued msat!
        const reservedMsat = amountSat * 1_000
        const snapshotDigests = [...bucket.pendingReceiptDigests]
        self.inFlightSweepKeys.add(idempotencyKey)
        self.inFlightReservedMsatByAuthor.set(
          authorPubkey,
          (self.inFlightReservedMsatByAuthor.get(authorPubkey) ?? 0) + reservedMsat
        )
        bucket.accruedMsat -= reservedMsat
        bucket.pendingReceiptDigests.clear()
        if (heldAfterMsat > 0) {
          bucket.pendingReceiptDigests.add(receiptsDigest)
        }

        const payoutId = buildPayoutId(receiptsDigest, authorPubkey)
        const periodId = options.periodId ?? formatUtcPeriodIdFromSeconds(bucket.latestSettledAt)

        const settleSingleAuthorEffect = Effect.gen(function* () {
          let driverResult: AuthorPayoutDriverResult = {
            realBitcoinMoved: false,
            settledAt: 0,
            settlementCommitment: ""
          }

          const effectiveDriver = options.settlementDriver ?? self.defaultSettlementDriver
          if (effectiveDriver) {
            const req: AuthorPayoutDriverRequest = {
              payoutId,
              authorPubkey,
              amountSat,
              heldAfterMsat,
              receiptsDigest,
              network
            }
            driverResult = yield* invokeSettlementDriverEffect(effectiveDriver, req)
          }

          yield* Effect.try({
            try: () => assertTruthfulSettlementOutcome(driverResult, authorPubkey),
            catch: (err) =>
              err instanceof AuthorRoyaltySweeperError
                ? err
                : new AuthorRoyaltySweeperError({
                    code: "untruthful_settlement_commitment",
                    authorPubkey,
                    message: String(err)
                  })
          })

          const cleanCommitment = driverResult.realBitcoinMoved
            ? driverResult.settlementCommitment.trim().toLowerCase()
            : ""
          const cleanSettledAt = driverResult.realBitcoinMoved ? driverResult.settledAt : 0

          const authorRoyaltyCandidate: AuthorRoyaltyV1 = {
            amount_sat: amountSat,
            author_pubkey: authorPubkey,
            leg: "author",
            network,
            period_id: periodId,
            real_bitcoin_moved: driverResult.realBitcoinMoved,
            receipt_digest: receiptsDigest,
            schema: AUTHOR_ROYALTY_V1_SCHEMA,
            settled_at: cleanSettledAt,
            settlement_commitment: cleanCommitment,
            verdict_digest: verdictDigest
          }

          const capabilityPayoutCandidate: CapabilityPayoutV1 = {
            amount_sat: amountSat,
            author_pubkey: authorPubkey,
            held_after_msat: heldAfterMsat,
            network,
            payout_id: payoutId,
            real_bitcoin_moved: driverResult.realBitcoinMoved,
            receipts_digest: receiptsDigest,
            schema: CAPABILITY_PAYOUT_V1_SCHEMA,
            settled_at: cleanSettledAt,
            settlement_commitment: cleanCommitment
          }

          const validatedRoyalty = yield* Effect.try({
            try: () => validateAuthorRoyaltyV1(authorRoyaltyCandidate),
            catch: (err) =>
              err instanceof PluginWireValidationError
                ? err
                : new PluginWireValidationError({
                    schemaId: AUTHOR_ROYALTY_V1_SCHEMA,
                    reason: "royalty_validation_failed",
                    message: String(err)
                  })
          })

          const validatedPayout = yield* Effect.try({
            try: () => validateCapabilityPayoutV1(capabilityPayoutCandidate),
            catch: (err) =>
              err instanceof PluginWireValidationError
                ? err
                : new PluginWireValidationError({
                    schemaId: CAPABILITY_PAYOUT_V1_SCHEMA,
                    reason: "payout_validation_failed",
                    message: String(err)
                  })
          })

          const authorRoyaltyJcs = encodeAuthorRoyaltyV1Jcs(validatedRoyalty)
          const capabilityPayoutJcs = encodeCapabilityPayoutV1Jcs(validatedPayout)

          const settledEntry: SettledAuthorSweepEntry = {
            idempotencyKey,
            replayed: false,
            authorPubkey,
            amountSat,
            heldAfterMsat: validatedPayout.held_after_msat,
            receiptsDigest,
            authorRoyalty: validatedRoyalty,
            authorRoyaltyJcs,
            capabilityPayout: validatedPayout,
            capabilityPayoutJcs
          }

          self.settledByIdempotencyKey.set(idempotencyKey, settledEntry)
          self.authorRoyaltyLog.push(validatedRoyalty)
          self.capabilityPayoutLog.push(validatedPayout)
          return settledEntry
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              self.inFlightSweepKeys.delete(idempotencyKey)
              const curReserved = self.inFlightReservedMsatByAuthor.get(authorPubkey) ?? 0
              const nextReserved = Math.max(0, curReserved - reservedMsat)
              if (nextReserved === 0) {
                self.inFlightReservedMsatByAuthor.delete(authorPubkey)
              } else {
                self.inFlightReservedMsatByAuthor.set(authorPubkey, nextReserved)
              }
              if (exit._tag !== "Success") {
                bucket.accruedMsat += reservedMsat
                bucket.pendingReceiptDigests.delete(receiptsDigest)
                for (const d of snapshotDigests) {
                  bucket.pendingReceiptDigests.add(d)
                }
              }
            })
          )
        )

        const settledEntry = yield* settleSingleAuthorEffect
        entries.push(settledEntry)
      }

      return {
        entries,
        heldSubSatoshiMsatByAuthor: self.getAllHeldMsatByAuthor()
      }
    })
  }

  accrueModularStackRoyalties(
    input: ComputeLocoWeightedDagSplitsInput & {
      readonly turnReceiptId: string
      readonly settledAtUnixSec?: number | undefined
      readonly outcome?: CapabilityReceiptV1["outcome"] | undefined
    }
  ): {
    readonly turnReceiptId: string
    readonly turnDigest: string
    readonly duplicate: boolean
    readonly outcome: CapabilityReceiptV1["outcome"]
    readonly split: LocoWeightedDagSplitResult
    readonly uiSummary: ModularRoyaltyUiSummary
  } {
    const cleanTurnId = input.turnReceiptId.trim()
    if (!cleanTurnId || SECRET_COMMITMENT_PREFIX_RE.test(cleanTurnId)) {
      throw new AuthorRoyaltySweeperError({
        code: "invalid_modular_stack_split",
        message: "turnReceiptId must be a non-empty non-secret identifier."
      })
    }
    const outcome: CapabilityReceiptV1["outcome"] = input.outcome ?? "served"
    const settledAt =
      input.settledAtUnixSec !== undefined && isSafePositiveInt(input.settledAtUnixSec)
        ? input.settledAtUnixSec
        : MIN_COAX_PERIOD_UNIX_SECONDS
    const turnDigest = sha256HexJcs({
      domain: "openagents.modular.stack-royalty-turn.v1",
      turnReceiptId: cleanTurnId
    })

    if (outcome !== "served") {
      const zeroSplit = computeLocoWeightedDagSplits({
        ...input,
        priceMsat: 0,
        priceUsdMicros: 0
      })
      return {
        turnReceiptId: cleanTurnId,
        turnDigest,
        duplicate: this.ingestedReceiptDigests.has(turnDigest),
        outcome,
        split: zeroSplit,
        uiSummary: zeroSplit.uiSummary
      }
    }

    const split = computeLocoWeightedDagSplits(input)
    if (
      this.ingestedReceiptDigests.has(turnDigest) ||
      this.accruedReceiptsByKey.has(cleanTurnId)
    ) {
      return {
        turnReceiptId: cleanTurnId,
        turnDigest,
        duplicate: true,
        outcome,
        split,
        uiSummary: split.uiSummary
      }
    }

    this.ingestedReceiptDigests.add(turnDigest)
    const deltas = new Map<string, number>()
    for (const [pubkey, deltaMsat] of split.msatByAuthorPubkey.entries()) {
      if (deltaMsat <= 0) continue
      const cleanPub = pubkey.trim().toLowerCase()
      deltas.set(cleanPub, (deltas.get(cleanPub) ?? 0) + deltaMsat)
      let bucket = this.authorBuckets.get(cleanPub)
      if (!bucket) {
        bucket = { accruedMsat: 0, pendingReceiptDigests: new Set(), latestSettledAt: settledAt }
        this.authorBuckets.set(cleanPub, bucket)
      }
      bucket.accruedMsat += deltaMsat
      bucket.pendingReceiptDigests.add(turnDigest)
      if (settledAt > bucket.latestSettledAt) {
        bucket.latestSettledAt = settledAt
      }
    }

    const rec: AccruedReceiptRecord = {
      receiptId: cleanTurnId,
      receiptDigest: turnDigest,
      authorDeltasMsat: new Map(deltas),
      reversed: false
    }
    this.accruedReceiptsByKey.set(cleanTurnId, rec)
    this.accruedReceiptsByKey.set(turnDigest, rec)

    return {
      turnReceiptId: cleanTurnId,
      turnDigest,
      duplicate: false,
      outcome,
      split,
      uiSummary: split.uiSummary
    }
  }

  sweepModularStackRoyaltiesEffect(
    input: SweepModularStackRoyaltiesInput
  ): Effect.Effect<
    SweepModularStackRoyaltiesResult,
    AuthorRoyaltySweeperError | ConservationViolationError | PluginWireValidationError | NonConvertibleXpError
  > {
    return sweepModularStackRoyaltiesEffect(this, input)
  }

  /**
   * Promise-native sweep companion for non-Effect CLI/tool boundaries (`0` `Effect.run*`).
   * Rejects Effect-returning drivers fail-closed without deducting `accruedMsat` or caching settlement.
   */
  sweepSettledRoyaltiesAsync(
    options?: SweepSettledRoyaltiesAsyncOptions
  ): Promise<SweepSettledRoyaltiesResult>
  sweepSettledRoyaltiesAsync(
    options: SweepSettledRoyaltiesOptions
  ): Promise<SweepSettledRoyaltiesResult>
  async sweepSettledRoyaltiesAsync(
    options: SweepSettledRoyaltiesAsyncOptions | SweepSettledRoyaltiesOptions = {}
  ): Promise<SweepSettledRoyaltiesResult> {
    const network: CapabilityPayoutNetwork = options.network ?? "regtest"
    const verdictDigest = (options.verdictDigest ?? DEFAULT_VERDICT_DIGEST).trim().toLowerCase()
    if (!isNonZeroLowerHex64(verdictDigest)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_verdict_digest", message: "verdictDigest must be a non-zero lowercase 64-hex SHA-256 digest." })
    }
    if (options.periodId !== undefined && !isValidCoaxPeriodId(options.periodId)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_period_id", message: `Invalid periodId "${options.periodId}".` })
    }
    const entries: Array<SettledAuthorSweepEntry> = []
    for (const replayReq of options.replayKeys ?? []) {
      const cached = this.settledByIdempotencyKey.get(`${replayReq.receiptsDigest.trim().toLowerCase()}:${replayReq.authorPubkey.trim().toLowerCase()}`)
      if (cached) entries.push({ ...cached, replayed: true })
    }
    for (const authorPubkey of [...this.authorBuckets.keys()].sort()) {
      const bucket = this.authorBuckets.get(authorPubkey)
      if (!bucket || bucket.accruedMsat < 1_000) continue
      const amountSat = Math.floor(bucket.accruedMsat / 1_000)
      const heldAfterMsat = bucket.accruedMsat % 1_000
      const receiptsDigest = computeReceiptsBatchDigest([...bucket.pendingReceiptDigests])
      const idempotencyKey = `${receiptsDigest}:${authorPubkey}`
      const existing = this.settledByIdempotencyKey.get(idempotencyKey)
      if (existing) { entries.push({ ...existing, replayed: true }); continue }
      if (this.inFlightSweepKeys.has(idempotencyKey)) continue

      const reservedMsat = amountSat * 1_000
      const snapshotDigests = [...bucket.pendingReceiptDigests]
      this.inFlightSweepKeys.add(idempotencyKey)
      this.inFlightReservedMsatByAuthor.set(authorPubkey, (this.inFlightReservedMsatByAuthor.get(authorPubkey) ?? 0) + reservedMsat)
      bucket.accruedMsat -= reservedMsat
      bucket.pendingReceiptDigests.clear()
      if (heldAfterMsat > 0) bucket.pendingReceiptDigests.add(receiptsDigest)

      const payoutId = buildPayoutId(receiptsDigest, authorPubkey)
      const periodId = options.periodId ?? formatUtcPeriodIdFromSeconds(bucket.latestSettledAt)
      const toSweeperDriverError = (err: unknown): AuthorRoyaltySweeperError =>
        err instanceof AuthorRoyaltySweeperError
          ? err
          : new AuthorRoyaltySweeperError({
              code: "settlement_driver_failed",
              authorPubkey,
              message: err instanceof Error ? err.message : String(err)
            })
      let ok = false
      try {
        let driverResult: AuthorPayoutDriverResult = { realBitcoinMoved: false, settledAt: 0, settlementCommitment: "" }
        const drv = options.settlementDriver ?? this.defaultSettlementDriver
        if (drv) {
          let out: ReturnType<AuthorPayoutSettlementDriver["settleAuthorPayout"]>
          try {
            out = drv.settleAuthorPayout({ payoutId, authorPubkey, amountSat, heldAfterMsat, receiptsDigest, network })
          } catch (err) {
            throw toSweeperDriverError(err)
          }
          if (Effect.isEffect(out)) {
            throw new AuthorRoyaltySweeperError({
              code: "settlement_driver_failed",
              authorPubkey,
              message: "Effect driver requires sweepSettledRoyaltiesEffect; async sweeper requires Promise driver"
            })
          }
          try {
            driverResult = out instanceof Promise ? await out : out
          } catch (err) {
            throw toSweeperDriverError(err)
          }
        }
        assertTruthfulSettlementOutcome(driverResult, authorPubkey)
        const cleanCommitment = driverResult.realBitcoinMoved ? driverResult.settlementCommitment.trim().toLowerCase() : ""
        const cleanSettledAt = driverResult.realBitcoinMoved ? driverResult.settledAt : 0
        const validatedRoyalty = validateAuthorRoyaltyV1({ amount_sat: amountSat, author_pubkey: authorPubkey, leg: "author", network, period_id: periodId, real_bitcoin_moved: driverResult.realBitcoinMoved, receipt_digest: receiptsDigest, schema: AUTHOR_ROYALTY_V1_SCHEMA, settled_at: cleanSettledAt, settlement_commitment: cleanCommitment, verdict_digest: verdictDigest })
        const validatedPayout = validateCapabilityPayoutV1({ amount_sat: amountSat, author_pubkey: authorPubkey, held_after_msat: heldAfterMsat, network, payout_id: payoutId, real_bitcoin_moved: driverResult.realBitcoinMoved, receipts_digest: receiptsDigest, schema: CAPABILITY_PAYOUT_V1_SCHEMA, settled_at: cleanSettledAt, settlement_commitment: cleanCommitment })
        const settledEntry: SettledAuthorSweepEntry = { idempotencyKey, replayed: false, authorPubkey, amountSat, heldAfterMsat: validatedPayout.held_after_msat, receiptsDigest, authorRoyalty: validatedRoyalty, authorRoyaltyJcs: encodeAuthorRoyaltyV1Jcs(validatedRoyalty), capabilityPayout: validatedPayout, capabilityPayoutJcs: encodeCapabilityPayoutV1Jcs(validatedPayout) }
        this.settledByIdempotencyKey.set(idempotencyKey, settledEntry)
        this.authorRoyaltyLog.push(validatedRoyalty)
        this.capabilityPayoutLog.push(validatedPayout)
        entries.push(settledEntry)
        ok = true
      } finally {
        this.inFlightSweepKeys.delete(idempotencyKey)
        const nextReserved = Math.max(0, (this.inFlightReservedMsatByAuthor.get(authorPubkey) ?? 0) - reservedMsat)
        if (nextReserved === 0) this.inFlightReservedMsatByAuthor.delete(authorPubkey)
        else this.inFlightReservedMsatByAuthor.set(authorPubkey, nextReserved)
        if (!ok) {
          bucket.accruedMsat += reservedMsat
          bucket.pendingReceiptDigests.clear()
          for (const d of snapshotDigests) bucket.pendingReceiptDigests.add(d)
        }
      }
    }
    return { entries, heldSubSatoshiMsatByAuthor: this.getAllHeldMsatByAuthor() }
  }
}

function invokeSettlementDriverEffect(
  driver: AuthorPayoutSettlementDriver,
  req: AuthorPayoutDriverRequest
): Effect.Effect<AuthorPayoutDriverResult, AuthorRoyaltySweeperError> {
  const toSweeperError = (err: unknown): AuthorRoyaltySweeperError =>
    err instanceof AuthorRoyaltySweeperError
      ? err
      : new AuthorRoyaltySweeperError({
          code: "settlement_driver_failed",
          authorPubkey: req.authorPubkey,
          message: err instanceof Error ? err.message : String(err)
        })

  return Effect.suspend(() => {
    try {
      const out = driver.settleAuthorPayout(req)
      if (Effect.isEffect(out)) return out
      if (out instanceof Promise) {
        return Effect.tryPromise({ try: () => out, catch: toSweeperError })
      }
      return Effect.succeed(out)
    } catch (err) {
      return Effect.fail(toSweeperError(err))
    }
  })
}

// ============================================================================
// MM-06 (`openagents#15010`): LOCO-Weighted Multi-Cartridge & Transitive DAG
// Royalties (`BigInt` Hamilton Largest-Remainder, `0`-Dust, Two-Rail USD/Spark)
// ============================================================================

export type SweepModularStackRoyaltiesInput = ComputeLocoWeightedDagSplitsInput &
  SweepSettledRoyaltiesOptions & {
    readonly turnReceiptId: string
    readonly settledAtUnixSec?: number | undefined
    readonly outcome?: CapabilityReceiptV1["outcome"] | undefined
  }

export interface SweepModularStackRoyaltiesResult {
  readonly turnReceiptId: string
  readonly duplicate: boolean
  readonly outcome: CapabilityReceiptV1["outcome"]
  readonly split: LocoWeightedDagSplitResult
  readonly uiSummary: ModularRoyaltyUiSummary
  readonly sweep: SweepSettledRoyaltiesResult
}

const MODULAR_NODE_ID_RE = /^[a-z0-9][a-z0-9._:/-]{0,127}$/

function isValidModularNodeId(id: string): boolean {
  return (
    typeof id === "string" &&
    MODULAR_NODE_ID_RE.test(id) &&
    !id.includes("..") &&
    !SECRET_COMMITMENT_PREFIX_RE.test(id)
  )
}

function splitWeightedBigIntItems<T extends { readonly tieId: string; readonly tiePubkey: string; readonly weightBps: number }>(
  poolAmount: number,
  items: ReadonlyArray<T>
): ReadonlyArray<{ readonly item: T; readonly allocated: number }> {
  if (poolAmount <= 0 || items.length === 0) {
    return items.map((item) => ({ item, allocated: 0 }))
  }
  const rawWeightSum = items.reduce((acc, it) => acc + BigInt(Math.max(0, it.weightBps)), 0n)
  const useEqual = rawWeightSum === 0n
  const totalWeight = useEqual ? BigInt(items.length) : rawWeightSum
  const poolBig = BigInt(poolAmount)

  const quotients: Array<bigint> = []
  const rems: Array<{
    readonly index: number
    readonly rem: bigint
    readonly weightBps: number
    readonly tiePubkey: string
    readonly tieId: string
  }> = []
  let qSum = 0n
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i]!
    const w = useEqual ? 1n : BigInt(Math.max(0, it.weightBps))
    const prod = poolBig * w
    const q = prod / totalWeight
    const r = prod % totalWeight
    quotients.push(q)
    qSum += q
    rems.push({ index: i, rem: r, weightBps: it.weightBps, tiePubkey: it.tiePubkey, tieId: it.tieId })
  }
  const leftover = Number(poolBig - qSum)
  rems.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1
    if (b.weightBps !== a.weightBps) return b.weightBps - a.weightBps
    if (a.tiePubkey !== b.tiePubkey) return a.tiePubkey < b.tiePubkey ? -1 : 1
    return a.tieId < b.tieId ? -1 : a.tieId > b.tieId ? 1 : 0
  })
  for (let k = 0; k < leftover; k += 1) {
    const w = rems[k]
    if (w) quotients[w.index] = (quotients[w.index] ?? 0n) + 1n
  }
  return items.map((item, idx) => ({ item, allocated: Number(quotients[idx] ?? 0n) }))
}

function validateModularEdges(
  edges: ReadonlyArray<ModularDagDependencyEdge>,
  parentNodeId: string,
  rejectSelfLoop: boolean
): ReadonlyArray<ModularDagDependencyEdge> {
  let sumBps = 0
  const seen = new Set<string>()
  for (const edge of edges) {
    if (!isValidModularNodeId(edge.nodeId)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: `Invalid DAG nodeId "${String(edge.nodeId)}".` })
    }
    if (rejectSelfLoop && edge.nodeId === parentNodeId) {
      throw new AuthorRoyaltySweeperError({ code: "cyclic_dependency_dag", message: `Self-dependency on "${edge.nodeId}".` })
    }
    if (seen.has(edge.nodeId)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: `Duplicate dependency "${edge.nodeId}".` })
    }
    seen.add(edge.nodeId)
    if (!isNonZeroLowerHex64(edge.releaseDigest) || !isNonZeroLowerHex64(edge.authorPubkey)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: "DAG edge requires non-zero 64-hex digest and pubkey." })
    }
    if (!isSafeNonNegativeInt(edge.weightBps, PLUGIN_MAX_BPS)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: "Invalid DAG edge weightBps." })
    }
    sumBps += edge.weightBps
  }
  if (sumBps > PLUGIN_MAX_BPS) {
    throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: "DAG edge weightBps sum exceeds 10000." })
  }
  return edges
}
function buildCombinedModularDependencyGraph(
  cartridges: ReadonlyArray<ModularCartridgeRoyaltyInput>,
  graph: ReadonlyMap<string, ReadonlyArray<ModularDagDependencyEdge>> | undefined
): ReadonlyMap<string, ReadonlyArray<ModularDagDependencyEdge>> {
  const combined = new Map<string, ReadonlyArray<ModularDagDependencyEdge>>()
  if (graph) {
    for (const [k, v] of graph.entries()) {
      combined.set(k, v)
    }
  }
  for (const c of cartridges) {
    if (!c.dependencies || c.dependencies.length === 0) continue
    const vKey = makeNodeKey(c.cartridgeId, c.weightSha256)
    if (!combined.has(vKey)) {
      combined.set(vKey, c.dependencies)
    }
    if (!combined.has(c.cartridgeId)) {
      combined.set(c.cartridgeId, c.dependencies)
    }
  }
  return combined
}

function lookupGraphChildren(
  graph: ReadonlyMap<string, ReadonlyArray<ModularDagDependencyEdge>> | undefined,
  nodeId: string,
  releaseDigest: string
): ReadonlyArray<ModularDagDependencyEdge> {
  if (!graph) return []
  return graph.get(makeNodeKey(nodeId, releaseDigest)) ?? graph.get(nodeId) ?? []
}

function assertAcyclicModularDag(
  cartridges: ReadonlyArray<ModularCartridgeRoyaltyInput>,
  graph: ReadonlyMap<string, ReadonlyArray<ModularDagDependencyEdge>>
): void {
  const memoReachable = new Map<string, ReadonlySet<string>>()
  const visitingKeys = new Set<string>()
  const visitingIds = new Set<string>()

  const visit = (
    nodeId: string,
    releaseDigest: string,
    edges: ReadonlyArray<ModularDagDependencyEdge>
  ): ReadonlySet<string> => {
    const vKey = makeNodeKey(nodeId, releaseDigest)
    const validEdges = validateModularEdges(edges, nodeId, true)
    const reachableIds = new Set<string>()

    for (const edge of validEdges) {
      const cKey = makeNodeKey(edge.nodeId, edge.releaseDigest)
      if (visitingKeys.has(cKey) || visitingIds.has(edge.nodeId)) {
        throw new AuthorRoyaltySweeperError({
          code: "cyclic_dependency_dag",
          message: `Cycle detected in modular royalty DAG at "${edge.nodeId}".`
        })
      }
      const cached = memoReachable.get(cKey)
      if (cached !== undefined) {
        for (const rId of cached) {
          if (visitingIds.has(rId)) {
            throw new AuthorRoyaltySweeperError({
              code: "cyclic_dependency_dag",
              message: `Cycle detected in modular royalty DAG at "${rId}".`
            })
          }
          reachableIds.add(rId)
        }
        reachableIds.add(edge.nodeId)
        continue
      }
      visitingKeys.add(cKey)
      visitingIds.add(edge.nodeId)
      const childReach = visit(
        edge.nodeId,
        edge.releaseDigest,
        lookupGraphChildren(graph, edge.nodeId, edge.releaseDigest)
      )
      visitingKeys.delete(cKey)
      visitingIds.delete(edge.nodeId)
      reachableIds.add(edge.nodeId)
      for (const rId of childReach) {
        reachableIds.add(rId)
      }
    }

    memoReachable.set(vKey, reachableIds)
    return reachableIds
  }

  for (const c of cartridges) {
    if (!c.dependencies || c.dependencies.length === 0) continue
    const rootKey = makeNodeKey(c.cartridgeId, c.weightSha256)
    visitingKeys.clear()
    visitingIds.clear()
    visitingKeys.add(rootKey)
    visitingIds.add(c.cartridgeId)
    visit(c.cartridgeId, c.weightSha256, c.dependencies)
  }
}

function fanOutModularEdgesMsat(input: {
  readonly depMsat: number
  readonly rootNodeId: string
  readonly rootReleaseDigest: string
  readonly dependencies: ReadonlyArray<ModularDagDependencyEdge>
  readonly dependencyGraph: ReadonlyMap<string, ReadonlyArray<ModularDagDependencyEdge>> | undefined
  readonly rejectCycles: boolean
}): ReadonlyArray<ModularUpstreamRoyaltyLeg> {
  if (input.depMsat <= 0) return []
  const validatedRoot = validateModularEdges(input.dependencies, input.rootNodeId, input.rejectCycles)
  const acyclicRoot = validatedRoot.filter((e) => e.nodeId !== input.rootNodeId)
  if (acyclicRoot.length === 0) {
    throw new AuthorRoyaltySweeperError({
      code: "missing_dependencies_for_nonzero_dep_msat",
      message: `Cartridge "${input.rootNodeId}" has depMsat=${input.depMsat} > 0 with empty dependencies.`
    })
  }

  interface QueueItem {
    readonly edge: ModularDagDependencyEdge
    readonly hopDepth: number
    readonly poolMsat: number
    readonly visited: ReadonlySet<string>
  }

  const rootVisited = new Set<string>([
    input.rootNodeId,
    makeNodeKey(input.rootNodeId, input.rootReleaseDigest)
  ])
  const firstSplits = splitWeightedBigIntItems(
    input.depMsat,
    acyclicRoot.map((edge) => ({ edge, tieId: edge.nodeId, tiePubkey: edge.authorPubkey, weightBps: edge.weightBps }))
  )
  const queue: Array<QueueItem> = []
  for (const sp of firstSplits) {
    if (sp.allocated <= 0) continue
    const nextVis = new Set(rootVisited)
    nextVis.add(sp.item.edge.nodeId)
    nextVis.add(makeNodeKey(sp.item.edge.nodeId, sp.item.edge.releaseDigest))
    queue.push({ edge: sp.item.edge, hopDepth: 1, poolMsat: sp.allocated, visited: nextVis })
  }

  const legs: Array<ModularUpstreamRoyaltyLeg> = []
  let head = 0
  while (head < queue.length) {
    const cur = queue[head]!
    head += 1
    const rawChildren = lookupGraphChildren(input.dependencyGraph, cur.edge.nodeId, cur.edge.releaseDigest)
    const validChildren =
      rawChildren.length > 0 ? validateModularEdges(rawChildren, cur.edge.nodeId, input.rejectCycles) : []
    const acyclicChildren: Array<ModularDagDependencyEdge> = []
    for (const ch of validChildren) {
      const chKey = makeNodeKey(ch.nodeId, ch.releaseDigest)
      if (cur.visited.has(ch.nodeId) || cur.visited.has(chKey)) {
        if (input.rejectCycles) {
          throw new AuthorRoyaltySweeperError({ code: "cyclic_dependency_dag", message: `Cycle at "${ch.nodeId}".` })
        }
        continue
      }
      acyclicChildren.push(ch)
    }
    const fwdBps = Math.min(PLUGIN_MAX_BPS, acyclicChildren.reduce((a, c) => a + Math.max(0, c.weightBps), 0))
    if (acyclicChildren.length === 0 || fwdBps <= 0) {
      legs.push({
        nodeId: cur.edge.nodeId,
        releaseDigest: cur.edge.releaseDigest,
        authorPubkey: cur.edge.authorPubkey,
        role: cur.edge.role ?? "upstream_module",
        hopDepth: cur.hopDepth,
        allocatedMsat: cur.poolMsat
      })
      continue
    }
    const forwardedMsat = Number((BigInt(cur.poolMsat) * BigInt(fwdBps)) / 10_000n)
    const retainedMsat = cur.poolMsat - forwardedMsat
    if (retainedMsat > 0) {
      legs.push({
        nodeId: cur.edge.nodeId,
        releaseDigest: cur.edge.releaseDigest,
        authorPubkey: cur.edge.authorPubkey,
        role: cur.edge.role ?? "upstream_module",
        hopDepth: cur.hopDepth,
        allocatedMsat: retainedMsat
      })
    }
    if (forwardedMsat > 0) {
      const chSplits = splitWeightedBigIntItems(
        forwardedMsat,
        acyclicChildren.map((edge) => ({ edge, tieId: edge.nodeId, tiePubkey: edge.authorPubkey, weightBps: edge.weightBps }))
      )
      for (const cs of chSplits) {
        if (cs.allocated <= 0) continue
        const cv = new Set(cur.visited)
        cv.add(cs.item.edge.nodeId)
        cv.add(makeNodeKey(cs.item.edge.nodeId, cs.item.edge.releaseDigest))
        queue.push({ edge: cs.item.edge, hopDepth: cur.hopDepth + 1, poolMsat: cs.allocated, visited: cv })
      }
    }
  }
  return legs
}
/**
 * Builds the Two-Rail v1.0 UI-facing summary (`$X.XX` USD credits ONLY — zero `sats`,
 * `Bitcoin`, `Lightning`, `Spark`, or `Wallet` strings).
 */
export function buildModularRoyaltyUiSummary(
  split: Omit<LocoWeightedDagSplitResult, "uiSummary">,
  priceUsdMicros?: number | undefined
): ModularRoyaltyUiSummary {
  const safeTotalUsdMicros =
    priceUsdMicros !== undefined && isSafeNonNegativeInt(priceUsdMicros)
      ? priceUsdMicros
      : split.priceMsat <= 0
        ? 0
        : Math.floor(split.priceMsat / 1_000)

  let platformUsdMicros = 0
  let depUsdMicros = 0
  let authorUsdMicros = 0
  if (safeTotalUsdMicros > 0 && split.priceMsat > 0) {
    const legSplits = splitWeightedBigIntItems(safeTotalUsdMicros, [
      { key: "author" as const, tieId: "author", tiePubkey: "1", weightBps: split.authorMsat },
      { key: "dep" as const, tieId: "dep", tiePubkey: "2", weightBps: split.depMsat },
      { key: "platform" as const, tieId: "platform", tiePubkey: "3", weightBps: split.platformMsat }
    ])
    authorUsdMicros = legSplits[0]?.allocated ?? 0
    depUsdMicros = legSplits[1]?.allocated ?? 0
    platformUsdMicros = legSplits[2]?.allocated ?? 0
  }

  const distributableUsdMicros = authorUsdMicros + depUsdMicros
  const positiveCarts = split.cartridgeAllocations.filter((c) => !c.quarantined && c.attributionShareBps > 0)
  const cartUsdById = new Map<string, number>()
  if (distributableUsdMicros > 0 && positiveCarts.length > 0) {
    const cSplits = splitWeightedBigIntItems(
      distributableUsdMicros,
      positiveCarts.map((c) => ({
        cartridgeId: c.cartridgeId,
        tieId: c.cartridgeId,
        tiePubkey: c.authorPubkey,
        weightBps: c.attributionShareBps
      }))
    )
    for (const cs of cSplits) {
      cartUsdById.set(cs.item.cartridgeId, cs.allocated)
    }
  }

  return {
    totalFormattedUsd: formatUsdMicrosExact(safeTotalUsdMicros),
    authorPoolFormattedUsd: formatUsdMicrosExact(authorUsdMicros),
    upstreamDagFormattedUsd: formatUsdMicrosExact(depUsdMicros),
    platformFormattedUsd: formatUsdMicrosExact(platformUsdMicros),
    cartridgeShares: split.cartridgeAllocations.map((c) => ({
      cartridgeId: c.cartridgeId,
      attributionShareBps: c.attributionShareBps,
      formattedUsd: formatUsdMicrosExact(c.quarantined ? 0 : (cartUsdById.get(c.cartridgeId) ?? 0)),
      quarantined: c.quarantined
    }))
  }
}

export function computeLocoWeightedDagSplits(
  input: ComputeLocoWeightedDagSplitsInput
): LocoWeightedDagSplitResult {
  if (!isSafeNonNegativeInt(input.priceMsat, PLUGIN_MAX_MSAT)) {
    throw new ConservationViolationError({
      reason: "invalid_price_msat",
      priceMsat: input.priceMsat,
      computedMsat: 0,
      message: `Invalid priceMsat: ${String(input.priceMsat)}`
    })
  }
  const platformShareBps = input.platformShareBps ?? 0
  if (!isSafeNonNegativeInt(platformShareBps, PLUGIN_MAX_BPS)) {
    throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: "Invalid platformShareBps." })
  }

  const rejectCycles = input.rejectCycles !== false
  const seenCartIds = new Set<string>()
  const normalizedCarts = input.cartridges.map((c) => {
    if (!isValidModularNodeId(c.cartridgeId) || seenCartIds.has(c.cartridgeId)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: `Invalid or duplicate cartridgeId "${c.cartridgeId}".` })
    }
    seenCartIds.add(c.cartridgeId)
    if (!isNonZeroLowerHex64(c.weightSha256) || !isNonZeroLowerHex64(c.authorPubkey)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: "Cartridge requires non-zero 64-hex weightSha256 and authorPubkey." })
    }
    const quarantined = Boolean(c.quarantined)
    const rawBps = c.attributionShareBps ?? input.attributionShareBps?.[c.cartridgeId] ?? 0
    if (!isSafeNonNegativeInt(rawBps, PLUGIN_MAX_BPS) || (quarantined && rawBps > 0)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_loco_attribution_bps", message: `Invalid attributionShareBps (${String(rawBps)}) on "${c.cartridgeId}".` })
    }
    const depShareBps = c.depShareBps ?? 0
    if (!isSafeNonNegativeInt(depShareBps, PLUGIN_MAX_BPS)) {
      throw new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: "Invalid cartridge depShareBps." })
    }
    return { raw: c, quarantined, bps: quarantined ? 0 : rawBps, depShareBps }
  })

  const positiveCarts = normalizedCarts.filter((c) => c.bps > 0)
  const totalPositiveBps = positiveCarts.reduce((acc, c) => acc + c.bps, 0)
  if (positiveCarts.length > 0 && totalPositiveBps !== PLUGIN_MAX_BPS) {
    throw new AuthorRoyaltySweeperError({
      code: "invalid_loco_attribution_bps",
      message: `Surviving LOCO attributionShareBps sum (${totalPositiveBps}) must equal 10000.`
    })
  }
  const combinedGraph = buildCombinedModularDependencyGraph(input.cartridges, input.dependencyGraph)
  if (rejectCycles) {
    assertAcyclicModularDag(input.cartridges, combinedGraph)
  }

  return finishComputeLocoDagSplit(
    input,
    normalizedCarts,
    positiveCarts,
    platformShareBps,
    rejectCycles,
    combinedGraph
  )
}
function finishComputeLocoDagSplit(
  input: ComputeLocoWeightedDagSplitsInput,
  normalizedCarts: ReadonlyArray<{
    readonly raw: ModularCartridgeRoyaltyInput
    readonly quarantined: boolean
    readonly bps: number
    readonly depShareBps: number
  }>,
  positiveCarts: ReadonlyArray<{
    readonly raw: ModularCartridgeRoyaltyInput
    readonly quarantined: boolean
    readonly bps: number
    readonly depShareBps: number
  }>,
  platformShareBps: number,
  rejectCycles: boolean,
  combinedGraph: ReadonlyMap<string, ReadonlyArray<ModularDagDependencyEdge>>
): LocoWeightedDagSplitResult {
  const platformMsat = Number((BigInt(input.priceMsat) * BigInt(platformShareBps)) / 10_000n)
  const distributableMsat = input.priceMsat - platformMsat

  const poolByCartId = new Map<string, number>()
  let fallbackDirectMsat = 0
  if (distributableMsat > 0) {
    if (positiveCarts.length > 0) {
      const topSplits = splitWeightedBigIntItems(
        distributableMsat,
        positiveCarts.map((c) => ({
          cartridgeId: c.raw.cartridgeId,
          tieId: c.raw.cartridgeId,
          tiePubkey: c.raw.authorPubkey,
          weightBps: c.bps
        }))
      )
      for (const ts of topSplits) {
        poolByCartId.set(ts.item.cartridgeId, ts.allocated)
      }
    } else if (isNonZeroLowerHex64(input.fallbackAuthorPubkey)) {
      fallbackDirectMsat = distributableMsat
    } else {
      throw new AuthorRoyaltySweeperError({
        code: "invalid_loco_attribution_bps",
        message: "distributableMsat > 0 but zero lift-positive cartridges and no fallbackAuthorPubkey."
      })
    }
  }

  const msatByAuthor = new Map<string, number>()
  const credit = (pubkey: string, amount: number): void => {
    if (amount <= 0) return
    const clean = pubkey.trim().toLowerCase()
    msatByAuthor.set(clean, (msatByAuthor.get(clean) ?? 0) + amount)
  }

  if (fallbackDirectMsat > 0 && input.fallbackAuthorPubkey) {
    credit(input.fallbackAuthorPubkey, fallbackDirectMsat)
  }

  let authorMsat = fallbackDirectMsat
  let depMsat = 0
  const cartridgeAllocations: Array<CartridgeRoyaltyAllocation> = []

  for (const c of normalizedCarts) {
    const poolMsat = c.quarantined ? 0 : (poolByCartId.get(c.raw.cartridgeId) ?? 0)
    const upstreamDepMsat =
      poolMsat > 0 ? Number((BigInt(poolMsat) * BigInt(c.depShareBps)) / 10_000n) : 0
    const directAuthorMsat = poolMsat - upstreamDepMsat
    const upstreamLegs =
      upstreamDepMsat > 0
        ? fanOutModularEdgesMsat({
            depMsat: upstreamDepMsat,
            rootNodeId: c.raw.cartridgeId,
            rootReleaseDigest: c.raw.weightSha256,
            dependencies: c.raw.dependencies ?? [],
            dependencyGraph: combinedGraph,
            rejectCycles
          })
        : []

    credit(c.raw.authorPubkey, directAuthorMsat)
    for (const leg of upstreamLegs) {
      credit(leg.authorPubkey, leg.allocatedMsat)
    }
    authorMsat += directAuthorMsat
    depMsat += upstreamDepMsat
    cartridgeAllocations.push({
      cartridgeId: c.raw.cartridgeId,
      weightSha256: c.raw.weightSha256.trim().toLowerCase(),
      authorPubkey: c.raw.authorPubkey.trim().toLowerCase(),
      attributionShareBps: c.bps,
      quarantined: c.quarantined,
      poolMsat,
      directAuthorMsat,
      upstreamDepMsat,
      upstreamLegs
    })
  }

  let totalByAuthor = 0
  for (const v of msatByAuthor.values()) totalByAuthor += v
  if (
    authorMsat + depMsat + platformMsat !== input.priceMsat ||
    totalByAuthor !== authorMsat + depMsat
  ) {
    throw new ConservationViolationError({
      reason: "modular_loco_dag_conservation_violation",
      priceMsat: input.priceMsat,
      computedMsat: authorMsat + depMsat + platformMsat,
      message: "LOCO + DAG split failed exact msat conservation."
    })
  }

  const baseResult = {
    priceMsat: input.priceMsat,
    authorMsat,
    depMsat,
    platformMsat,
    cartridgeAllocations,
    msatByAuthorPubkey: msatByAuthor
  }
  return {
    ...baseResult,
    uiSummary: buildModularRoyaltyUiSummary(baseResult, input.priceUsdMicros)
  }
}

export const sweepModularStackRoyaltiesEffect = (
  sweeper: AuthorRoyaltySweeper,
  input: SweepModularStackRoyaltiesInput
): Effect.Effect<
  SweepModularStackRoyaltiesResult,
  AuthorRoyaltySweeperError | ConservationViolationError | PluginWireValidationError | NonConvertibleXpError
> =>
  Effect.gen(function* () {
    const accrued = yield* Effect.try({
      try: () => sweeper.accrueModularStackRoyalties(input),
      catch: (err) =>
        err instanceof AuthorRoyaltySweeperError ||
        err instanceof ConservationViolationError ||
        err instanceof PluginWireValidationError ||
        err instanceof NonConvertibleXpError
          ? err
          : new AuthorRoyaltySweeperError({ code: "invalid_modular_stack_split", message: String(err) })
    })
    const sweep = yield* sweeper.sweepSettledRoyaltiesEffect(input)
    return {
      turnReceiptId: accrued.turnReceiptId,
      duplicate: accrued.duplicate,
      outcome: accrued.outcome,
      split: accrued.split,
      uiSummary: accrued.uiSummary,
      sweep
    }
  })
