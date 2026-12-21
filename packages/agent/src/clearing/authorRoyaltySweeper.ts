/**
 * Stage 6 (`PLG-06`, `#14933`) — Cycle-Safe Transitive `dependencies[]` Royalty Fan-Out,
 * Sub-Satoshi Carry-Over Ledger & Coax-Exact Idempotent Payout Sweeper.
 *
 * Enforces (`SPEC.md` §2.7, `author-royalty-wire.coax`, `capability-payout-v1.json`):
 *   1. Topological cycle-safe BFS/DAG fan-out of `dep_msat` across direct & upstream transitive
 *      `dependencies[]` (including ATIF trace contributors) using `BigInt` Hamilton largest-remainder
 *      integer rounding so `sum(dependencyLegsMsat) === dep_msat` (`0` msat dust loss).
 *   2. Zero royalty accrual on `"refunded"` or `"failed_before_answer"` receipts.
 *   3. Sub-satoshi carry-over per `author_pubkey`: settles `amount_sat = Math.floor(accrued_msat / 1000)`
 *      only when `amount_sat >= 1` and carries `held_after_msat = accrued_msat % 1000` forward.
 *   4. Exact 11-key RFC 8785 JCS parity with `vendor/psionic/psionic/lib/peer/author-royalty-wire.coax`
 *      (`leg: "author"`) + 10-key `openagents.capability.payout.v1` idempotent by `(receipts_digest, author_pubkey)`
 *      (`0` double-payouts on retries).
 *   5. `real_bitcoin_moved === true` permitted ONLY when `settled_at > 0` AND `settlement_commitment`
 *      is a verified non-zero 64-hex preimage/txid (`settled_at === 0 && settlement_commitment === ""` otherwise).
 */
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
      "receipt_already_swept"
    ]),
    authorPubkey: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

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
