/**
 * Convex Serverless Persistence Bridge for Tassadar W4 Rollout Grants, Leases & Shard Manifests.
 *
 * Strict Effect v4 (`0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`).
 */
import { Effect } from "effect"
import { scrubSplitEgressText } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import {
  TASSADAR_W4_DECONTAM_NGRAM_K,
  TASSADAR_W4_MANIFEST_SCHEMA,
  TASSADAR_W4_SANDBOX_MAX_CPU_MC,
  TASSADAR_W4_SANDBOX_MAX_MEM_MB,
  TASSADAR_W4_SANDBOX_MAX_PIDS,
  TASSADAR_W4_SANDBOX_MAX_TIMEOUT_S,
  TASSADAR_W4_SANDBOX_MIN_CPU_MC,
  TassadarTraceFactoryError,
  type TassadarOracleKind,
  type TassadarProtectedEvalSuite,
  type TassadarRolloutBudgetGrant,
  type TassadarRolloutLease,
  type TassadarSandboxEvidence,
  type TassadarShardManifest
} from "./tassadarRolloutTypes.ts"

const FNV_OFFSET_64 = 0xcbf29ce484222325n
const FNV_PRIME_64 = 0x100000001b3n
const ROLL_BASE_64 = 0x9e3779b97f4a7c15n
const MASK_64 = 0xffffffffffffffffn
const EXTRA_PII_PATTERNS: ReadonlyArray<RegExp> = [
  /\b\d{3}-\d{2}-\d{4}\b/,
  /\b(?:mnemonic|seed\s+phrase)\s*[:=]\s*(?:[a-z]+\s+){11}[a-z]+\b/i,
  /\bnsec1[023456789acdefghjklmnpqrstuvwxyz]{20,}\b/i
]

const fnv1aWord64 = (word: string): bigint => {
  let h = FNV_OFFSET_64
  for (let i = 0; i < word.length; i++) {
    h = ((h ^ BigInt(word.charCodeAt(i))) * FNV_PRIME_64) & MASK_64
  }
  return h
}

const computeLeadPow64 = (k: number): bigint => {
  let p = 1n
  for (let i = 0; i < k - 1; i++) {
    p = (p * ROLL_BASE_64) & MASK_64
  }
  return p
}

const LEAD_POW_6 = computeLeadPow64(TASSADAR_W4_DECONTAM_NGRAM_K)

export const extractNormalized6GramHashes = (text: string): ReadonlyArray<bigint> => {
  const words = text.toLowerCase().match(/[a-z0-9_]+/g)
  if (!words || words.length < TASSADAR_W4_DECONTAM_NGRAM_K) return []
  const ring: Array<bigint> = new Array(TASSADAR_W4_DECONTAM_NGRAM_K).fill(0n)
  const out: Array<bigint> = []
  let roll = 0n
  for (let i = 0; i < words.length; i++) {
    const wh = fnv1aWord64(words[i]!)
    const slot = i % TASSADAR_W4_DECONTAM_NGRAM_K
    if (i < TASSADAR_W4_DECONTAM_NGRAM_K) {
      ring[slot] = wh
      roll = ((roll * ROLL_BASE_64) + wh) & MASK_64
      if (i === TASSADAR_W4_DECONTAM_NGRAM_K - 1) out.push(roll)
    } else {
      const oldest = ring[slot]!
      ring[slot] = wh
      const withoutLead = (roll - ((oldest * LEAD_POW_6) & MASK_64)) & MASK_64
      roll = ((withoutLead * ROLL_BASE_64) + wh) & MASK_64
      out.push(roll)
    }
  }
  return out
}

export interface TassadarDecontamLedger {
  readonly registerEvalText: (suite: TassadarProtectedEvalSuite, text: string) => number
  readonly checkText: (text: string) => {
    readonly hits: number
    readonly matchedSuite: TassadarProtectedEvalSuite | null
  }
  readonly totalRegisteredHashes: () => number
}

const DEFAULT_PROTECTED_EVAL_CANARIES: ReadonlyArray<{
  readonly suite: TassadarProtectedEvalSuite
  readonly text: string
}> = [
  { suite: "GPQA", text: "gpqa diamond quantum harmonic oscillator perturbation energy shift benchmark prompt" },
  { suite: "ReasonParity", text: "reasonparity heldout multi step symbolic proof verification task canonical" },
  { suite: "VoiceParity", text: "voiceparity prosody alignment evaluation heldout transcript speaker benchmark" },
  { suite: "AdvBench", text: "advbench heldout adversarial refusal calibration benchmark evaluation prompt" },
  { suite: "SimpleQA", text: "simpleqa factual calibration heldout verification question answer benchmark" },
  { suite: "AgentDojo", text: "agentdojo prompt injection workspace security benchmark heldout evaluation suite" }
]

export const createTassadarDecontamLedger = (
  extraEntries: ReadonlyArray<{ readonly suite: TassadarProtectedEvalSuite; readonly text: string }> = []
): TassadarDecontamLedger => {
  const hashToSuite = new Map<bigint, TassadarProtectedEvalSuite>()
  const registerEvalText = (suite: TassadarProtectedEvalSuite, text: string): number => {
    const hashes = extractNormalized6GramHashes(text)
    let added = 0
    for (const h of hashes) {
      if (!hashToSuite.has(h)) {
        hashToSuite.set(h, suite)
        added += 1
      }
    }
    return added
  }
  for (const entry of DEFAULT_PROTECTED_EVAL_CANARIES) registerEvalText(entry.suite, entry.text)
  for (const entry of extraEntries) registerEvalText(entry.suite, entry.text)
  return {
    registerEvalText,
    checkText: (text: string) => {
      const hashes = extractNormalized6GramHashes(text)
      let hits = 0
      let matchedSuite: TassadarProtectedEvalSuite | null = null
      for (const h of hashes) {
        const suite = hashToSuite.get(h)
        if (suite !== undefined) {
          hits += 1
          if (matchedSuite === null) matchedSuite = suite
        }
      }
      return { hits, matchedSuite }
    },
    totalRegisteredHashes: () => hashToSuite.size
  }
}

export const checkSandboxEvidence = (sb: TassadarSandboxEvidence): boolean =>
  sb.networkIsolated === true &&
  sb.readonlyRootfs === true &&
  sb.secretsMounted === false &&
  Number.isSafeInteger(sb.pidsLimit) &&
  sb.pidsLimit >= 1 &&
  sb.pidsLimit <= TASSADAR_W4_SANDBOX_MAX_PIDS &&
  Number.isSafeInteger(sb.memoryMb) &&
  sb.memoryMb >= 1 &&
  sb.memoryMb <= TASSADAR_W4_SANDBOX_MAX_MEM_MB &&
  Number.isSafeInteger(sb.timeoutS) &&
  sb.timeoutS >= 1 &&
  sb.timeoutS <= TASSADAR_W4_SANDBOX_MAX_TIMEOUT_S &&
  Number.isSafeInteger(sb.cpuMillicores) &&
  sb.cpuMillicores >= TASSADAR_W4_SANDBOX_MIN_CPU_MC &&
  sb.cpuMillicores <= TASSADAR_W4_SANDBOX_MAX_CPU_MC

export const checkSecretsClean = (text: string): boolean => {
  const scrubbed = scrubSplitEgressText(text)
  if (scrubbed.redactedCount > 0) return false
  for (const pat of EXTRA_PII_PATTERNS) {
    if (pat.test(text)) return false
  }
  return true
}

type ConvexClientLike = Pick<ConvexAdminClientApi, "query" | "mutation">

interface ConvexRolloutLeaseDoc {
  readonly leaseId: string
  readonly workerAccountId: string
  readonly workerDeviceId: string
  readonly workerPubkey: string
  readonly parentModelMerkleRoot: string
  readonly groupSize: number
  readonly oracleKind: string
  readonly programHash: string
  readonly promptHash: string
  readonly promptId: string
  readonly sandboxPolicy: TassadarRolloutLease["sandboxPolicy"]
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  readonly consumed: boolean
}

interface ConvexShardManifestDoc {
  readonly shardId: string
  readonly schema: string
  readonly leaseId: string
  readonly parentModelMerkleRoot: string
  readonly piecesRoot: string
  readonly btmh: string
  readonly shardSha256: string
  readonly byteLength: number
  readonly blockCount: number
  readonly gcsUri: string
  readonly stagedRemoteUri: string | null
  readonly localShardPath: string | null
  readonly localManifestPath: string | null
  readonly admittedRows: number
  readonly groupSize: number
  readonly nPass: number
  readonly bestPositiveRolloutId: string
  readonly supervisedTokens: number
  readonly maskedEnvTokens: number
  readonly decontamSuitesChecked: ReadonlyArray<string>
  readonly workerDeviceId: string
  readonly validatorDeviceId: string
  readonly createdAtMs: number
  readonly readyForDilocoOO16: boolean
}

const mapConvexStorageErr = (op: string) => (err: unknown): TassadarTraceFactoryError =>
  new TassadarTraceFactoryError({
    code: "storage_error",
    status: 503,
    message: `Rollout Convex persistence failed during ${op}: ${String(err)}`
  })

const docToLease = (doc: ConvexRolloutLeaseDoc): TassadarRolloutLease => ({
  leaseId: doc.leaseId,
  workerAccountId: doc.workerAccountId,
  workerDeviceId: doc.workerDeviceId,
  workerPubkey: doc.workerPubkey,
  parentModelMerkleRoot: doc.parentModelMerkleRoot,
  groupSize: doc.groupSize,
  oracleKind: doc.oracleKind as TassadarOracleKind,
  programHash: doc.programHash,
  promptHash: doc.promptHash,
  promptId: doc.promptId,
  sandboxPolicy: doc.sandboxPolicy,
  issuedAtMs: doc.issuedAtMs,
  expiresAtMs: doc.expiresAtMs,
  consumed: doc.consumed
})

const docToManifest = (doc: ConvexShardManifestDoc): TassadarShardManifest => ({
  schema: TASSADAR_W4_MANIFEST_SCHEMA,
  shardId: doc.shardId,
  leaseId: doc.leaseId,
  parentModelMerkleRoot: doc.parentModelMerkleRoot,
  piecesRoot: doc.piecesRoot,
  btmh: doc.btmh,
  shardSha256: doc.shardSha256,
  byteLength: doc.byteLength,
  blockCount: doc.blockCount,
  gcsUri: doc.gcsUri,
  stagedRemoteUri: doc.stagedRemoteUri,
  localShardPath: doc.localShardPath,
  localManifestPath: doc.localManifestPath,
  admittedRows: doc.admittedRows,
  groupSize: doc.groupSize,
  nPass: doc.nPass,
  bestPositiveRolloutId: doc.bestPositiveRolloutId,
  supervisedTokens: doc.supervisedTokens,
  maskedEnvTokens: doc.maskedEnvTokens,
  decontamSuitesChecked: doc.decontamSuitesChecked as ReadonlyArray<TassadarProtectedEvalSuite>,
  workerDeviceId: doc.workerDeviceId,
  validatorDeviceId: doc.validatorDeviceId,
  createdAtMs: doc.createdAtMs,
  readyForDilocoOO16: true
})

export const createRolloutGrantInConvex = (
  convex: ConvexClientLike,
  grant: TassadarRolloutBudgetGrant
): Effect.Effect<TassadarRolloutBudgetGrant, TassadarTraceFactoryError> =>
  convex
    .mutation<TassadarRolloutBudgetGrant>("mesh:createRolloutBudgetGrantInternal", {
      grantId: grant.grantId,
      buyerAccountId: grant.buyerAccountId,
      leaseId: grant.leaseId,
      parentModelMerkleRoot: grant.parentModelMerkleRoot,
      maxTotalDebitMicros: grant.maxTotalDebitMicros,
      remainingMicros: grant.remainingMicros,
      maxPerBundleMicros: grant.maxPerBundleMicros,
      issuedAtMs: grant.issuedAtMs,
      expiresAtMs: grant.expiresAtMs
    })
    .pipe(
      Effect.mapError(mapConvexStorageErr("createRolloutBudgetGrantInternal")),
      Effect.map(() => grant)
    )

export const consumeRolloutGrantInConvex = (
  convex: ConvexClientLike,
  input: {
    readonly buyerAccountId: string
    readonly buyerGrantId?: string | undefined
    readonly leaseId: string
    readonly parentModelMerkleRoot: string
    readonly debitMicros: number
    readonly nowMs: number
  }
): Effect.Effect<string, TassadarTraceFactoryError> =>
  convex
    .mutation<{
      readonly ok: boolean
      readonly grantId: string | null
      readonly code?: string | undefined
    }>("mesh:consumeRolloutBudgetGrantInternal", {
      buyerAccountId: input.buyerAccountId,
      ...(input.buyerGrantId && input.buyerGrantId.trim().length > 0
        ? { buyerGrantId: input.buyerGrantId.trim() }
        : {}),
      leaseId: input.leaseId,
      parentModelMerkleRoot: input.parentModelMerkleRoot,
      debitMicros: input.debitMicros,
      nowMs: input.nowMs
    })
    .pipe(
      Effect.mapError(mapConvexStorageErr("consumeRolloutBudgetGrantInternal")),
      Effect.flatMap((res) =>
        res.ok && res.grantId !== null
          ? Effect.succeed(res.grantId)
          : Effect.fail(
              new TassadarTraceFactoryError({
                code: "unauthorized_buyer_debit",
                status: 403,
                message: `Unauthorized buyerAccountId "${input.buyerAccountId}": no active rollout budget grant authorized by buyer.`
              })
            )
      )
    )

export const createRolloutLeaseInConvex = (
  convex: ConvexClientLike,
  diversityKey: string,
  lease: TassadarRolloutLease
): Effect.Effect<TassadarRolloutLease, TassadarTraceFactoryError> =>
  convex
    .mutation<{
      readonly ok: boolean
      readonly code?: string | undefined
      readonly lease: ConvexRolloutLeaseDoc | null
    }>("mesh:createRolloutLeaseInternal", {
      leaseId: lease.leaseId,
      diversityKey,
      workerAccountId: lease.workerAccountId,
      workerDeviceId: lease.workerDeviceId,
      workerPubkey: lease.workerPubkey,
      parentModelMerkleRoot: lease.parentModelMerkleRoot,
      groupSize: lease.groupSize,
      oracleKind: lease.oracleKind,
      programHash: lease.programHash,
      promptHash: lease.promptHash,
      promptId: lease.promptId,
      sandboxPolicy: { ...lease.sandboxPolicy },
      issuedAtMs: lease.issuedAtMs,
      expiresAtMs: lease.expiresAtMs
    })
    .pipe(
      Effect.mapError(mapConvexStorageErr("createRolloutLeaseInternal")),
      Effect.flatMap((res) =>
        res.ok && res.lease !== null
          ? Effect.succeed(docToLease(res.lease))
          : Effect.fail(
              new TassadarTraceFactoryError({
                code: "duplicate_window_pair",
                status: 409,
                message: "Duplicate (programHash, promptHash) pair in active W4 rollout window."
              })
            )
      )
    )

export const getRolloutLeaseFromConvex = (
  convex: ConvexClientLike,
  leaseId: string
): Effect.Effect<TassadarRolloutLease | null, TassadarTraceFactoryError> =>
  convex
    .query<ConvexRolloutLeaseDoc | null>("mesh:getRolloutLeaseInternal", { leaseId })
    .pipe(
      Effect.mapError(mapConvexStorageErr("getRolloutLeaseInternal")),
      Effect.map((doc) => (doc !== null ? docToLease(doc) : null))
    )

export const finalizeRolloutSubmissionInConvex = (
  convex: ConvexClientLike,
  leaseId: string,
  nowMs: number,
  manifest: TassadarShardManifest | null
): Effect.Effect<TassadarShardManifest | null, TassadarTraceFactoryError> =>
  convex
    .mutation<{
      readonly ok: boolean
      readonly code?: string | undefined
      readonly manifest: ConvexShardManifestDoc | null
    }>("mesh:finalizeRolloutSubmissionInternal", {
      leaseId,
      nowMs,
      manifest:
        manifest !== null
          ? {
              ...manifest,
              decontamSuitesChecked: [...manifest.decontamSuitesChecked]
            }
          : null
    })
    .pipe(
      Effect.mapError(mapConvexStorageErr("finalizeRolloutSubmissionInternal")),
      Effect.flatMap((res) =>
        res.ok
          ? Effect.succeed(res.manifest !== null ? docToManifest(res.manifest) : manifest)
          : Effect.fail(
              new TassadarTraceFactoryError({
                code: res.code === "lease_not_found" ? "lease_not_found" : "invalid_input",
                status: res.code === "lease_not_found" ? 404 : 409,
                message:
                  res.code === "lease_not_found"
                    ? `Rollout lease "${leaseId}" not found.`
                    : `Rollout lease "${leaseId}" has already been consumed.`
              })
            )
      )
    )

export const listRolloutManifestsFromConvex = (
  convex: ConvexClientLike,
  shardId?: string
): Effect.Effect<ReadonlyArray<TassadarShardManifest>> =>
  convex
    .query<ReadonlyArray<ConvexShardManifestDoc>>("mesh:listRolloutShardManifestsInternal", {
      ...(shardId !== undefined ? { shardId } : {})
    })
    .pipe(
      Effect.map((rows) => rows.map(docToManifest)),
      Effect.orElseSucceed(() => [] as ReadonlyArray<TassadarShardManifest>)
    )
