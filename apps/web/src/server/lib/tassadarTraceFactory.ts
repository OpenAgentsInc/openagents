/**
 * Tassadar W4 Exact-Trace Admission & BEP 52 Shard Factory (`OO-15` / `#14662`).
 *
 * Mirrors the `#authority` Coax policies in:
 *  - `vendor/psionic/psionic/lib/peer/training-window.coax` (`tw_admit_shard` / `tw_admit_rollout_shard`)
 *  - `vendor/psionic/psionic/lib/mesh/bep52-row-audit.coax` (`pa_compute_exec_span_digest` / `pa_verify_exec_span_digest`)
 *  - `vendor/psionic/psionic/lib/post-train/contaminate.coax` (normalized rolling Karp-Rabin decontamination)
 *  - `runtime/agent/tassadar-rollout-policy.coax` (`tr_admit_rollout_bundle`)
 *
 * Responsibilities:
 *  1. Issues bounded non-repeating `(programHash, promptHash)` W4 rollout leases.
 *  2. Verifies submitted `G = 4..8` rollout bundles fail-closed:
 *     - Rootless sandbox confinement (`networkIsolated === true`, `readonlyRootfs === true`,
 *       `pidsLimit <= 64`, `memoryMb <= 2048`, `timeoutS <= 300`, `secretsMounted === false`)
 *     - Deterministic binary oracles only (`cargo_test`, `vitest`, `coax_test`, `ast_math`)
 *     - Distinct-device validator rule (`validatorDeviceId !== workerDeviceId`)
 *     - Matching `parentModelMerkleRoot`
 *     - Valid `IR7` top-128 logprob commitment
 *     - Bit-exact Ch 234 `pa_verify_exec_span_digest` verification on every `<exec_call>` span
 *     - `loss_mask = 0` on every `prompt`, `<exec_result>`, and `<tool_response>` span
 *     - Secret/PII scrubbing (`scrubSplitEgressText` + BIP-39 / email / SSN guards)
 *     - 6-gram decontamination against `GPQA`, `ReasonParity`, `VoiceParity`, `AdvBench`,
 *       `SimpleQA`, and `AgentDojo` (`decontam_6gram_hits === 0`)
 *     - Group-relative GSPO advantage filtering (`1 <= n_pass < G`, shortest positive trace preserved)
 *  3. Packs admitted trajectories into content-addressed BEP 52 `.shard` + `.manifest.json`
 *     ready for Wave R5's `OO-16` DiLoCo trainer, stages to GCS/R2, signs NIP-XP `pylon-rollout`
 *     kind `3193` awards (`3194` on `PA_VERDICT_STRIKE`), and triggers Dual-Ledger USD settlement (`OO-17`).
 *
 * Strict Effect v4 (zero `console.*`, zero `Date.now()`, zero `*Unsafe`, zero `new Promise`).
 * Strictly USD-only v1 contract.
 */
import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Clock, Data, Effect, Ref, Semaphore } from "effect"
import * as Schema from "effect/Schema"
import { scrubSplitEgressText } from "@openagentsinc/agent/q/secretScrubber.ts"
import {
  generateNostrKeypair,
  signNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  BEP52_BLOCK_BYTES,
  buildSwarmRevocationEvent,
  computeBep52PiecesRootFromBytes,
  formatUtcIsoWeekEpoch,
  SWARM_XP_KINDS
} from "@openagentsinc/shared/swarm-xp.ts"
import type {
  SwarmTurnSettlementInput,
  SwarmTurnSettlementResult
} from "./swarmDualLedgerSettlement.ts"

export const TASSADAR_W4_SHARD_SCHEMA = "openagents.tassadar.w4.shard.v1" as const
export const TASSADAR_W4_MANIFEST_SCHEMA = "openagents.tassadar.w4.manifest.v1" as const
export const TASSADAR_W4_GCS_PREFIX = "gs://openagentsgemini-psionic-ergo-us/tpu-fleet/shards" as const
export const TASSADAR_W4_DEFAULT_LEASE_TTL_MS = 15 * 60 * 1000
export const TASSADAR_W4_MAX_LEASE_TTL_MS = 60 * 60 * 1000
export const TASSADAR_W4_GROUP_MIN = 4 as const
export const TASSADAR_W4_GROUP_MAX = 8 as const
export const TASSADAR_W4_SANDBOX_MAX_PIDS = 64 as const
export const TASSADAR_W4_SANDBOX_MAX_MEM_MB = 2048 as const
export const TASSADAR_W4_SANDBOX_MAX_TIMEOUT_S = 300 as const
export const TASSADAR_W4_SANDBOX_MIN_CPU_MC = 100 as const
export const TASSADAR_W4_SANDBOX_MAX_CPU_MC = 8000 as const
export const TASSADAR_W4_IR7_TOPK_MIN = 128 as const
export const TASSADAR_W4_DECONTAM_NGRAM_K = 6 as const
export const TASSADAR_W4_DEFAULT_XP_WORKER = 60 as const
export const TASSADAR_W4_DEFAULT_XP_VALIDATOR = 30 as const
export const TASSADAR_W4_DEFAULT_PAYOUT_MICROS = 250_000 as const // $0.25 USD-micros

export const TASSADAR_PROTECTED_EVAL_SUITES = [
  "GPQA",
  "ReasonParity",
  "VoiceParity",
  "AdvBench",
  "SimpleQA",
  "AgentDojo"
] as const
export type TassadarProtectedEvalSuite = (typeof TASSADAR_PROTECTED_EVAL_SUITES)[number]

export const TASSADAR_ORACLE_KINDS = [
  "cargo_test",
  "vitest",
  "coax_test",
  "ast_math"
] as const
export const TassadarOracleKindSchema = Schema.Literals(TASSADAR_ORACLE_KINDS)
export type TassadarOracleKind = typeof TassadarOracleKindSchema.Type

export const TASSADAR_SPAN_KINDS = [
  "prompt",
  "model",
  "exec_result",
  "tool_response"
] as const
export const TassadarSpanKindSchema = Schema.Literals(TASSADAR_SPAN_KINDS)
export type TassadarSpanKind = typeof TassadarSpanKindSchema.Type

export type TassadarAdmissionStatus =
  | "ok"
  | "unverified_rows"
  | "insufficient_rows"
  | "unredacted_pii"
  | "eval_leakage"
  | "sandbox_not_isolated"
  | "verifier_failed"
  | "missing_ir7_commit"
  | "exec_span_mismatch"
  | "parent_model_mismatch"
  | "self_validated"
  | "degenerate_group"
  | "unmasked_env_span"

export type TassadarVerdict = "ADMIT" | "REJECT" | "PA_VERDICT_STRIKE"

export const TassadarTraceSpanSchema = Schema.Struct({
  kind: TassadarSpanKindSchema,
  text: Schema.String,
  tokenCount: Schema.Number,
  lossMask: Schema.Number
})
export interface TassadarTraceSpan {
  readonly kind: TassadarSpanKind
  readonly text: string
  readonly tokenCount: number
  readonly lossMask: number
}

export const TassadarExecSpanProofSchema = Schema.Struct({
  callIndex: Schema.Number,
  moduleName: Schema.String,
  coreModuleSha256: Schema.String,
  callPayload: Schema.String,
  replayOutput: Schema.String,
  claimedDigestSha256: Schema.String
})
export interface TassadarExecSpanProof {
  readonly callIndex: number
  readonly moduleName: string
  readonly coreModuleSha256: string
  readonly callPayload: string
  readonly replayOutput: string
  readonly claimedDigestSha256: string
}

export const TassadarIr7ProofSchema = Schema.Struct({
  commitSha256: Schema.String,
  topK: Schema.Number,
  verifiedTokens: Schema.Number
})
export interface TassadarIr7Proof {
  readonly commitSha256: string
  readonly topK: number
  readonly verifiedTokens: number
}

export const TassadarSandboxEvidenceSchema = Schema.Struct({
  networkIsolated: Schema.Boolean,
  readonlyRootfs: Schema.Boolean,
  pidsLimit: Schema.Number,
  memoryMb: Schema.Number,
  timeoutS: Schema.Number,
  cpuMillicores: Schema.Number,
  secretsMounted: Schema.Boolean
})
export interface TassadarSandboxEvidence {
  readonly networkIsolated: boolean
  readonly readonlyRootfs: boolean
  readonly pidsLimit: number
  readonly memoryMb: number
  readonly timeoutS: number
  readonly cpuMillicores: number
  readonly secretsMounted: boolean
}

export const TassadarRolloutItemSchema = Schema.Struct({
  rolloutId: Schema.String,
  passed: Schema.Boolean,
  verifierExitCode: Schema.Number,
  oracleKind: Schema.String,
  tokenCount: Schema.Number,
  ir7: TassadarIr7ProofSchema,
  execSpans: Schema.Array(TassadarExecSpanProofSchema),
  spans: Schema.Array(TassadarTraceSpanSchema)
})
export interface TassadarRolloutItem {
  readonly rolloutId: string
  readonly passed: boolean
  readonly verifierExitCode: number
  readonly oracleKind: string
  readonly tokenCount: number
  readonly ir7: TassadarIr7Proof
  readonly execSpans: ReadonlyArray<TassadarExecSpanProof>
  readonly spans: ReadonlyArray<TassadarTraceSpan>
}

export const TassadarRolloutLeaseRequestSchema = Schema.Struct({
  workerDeviceId: Schema.String,
  workerPubkey: Schema.String,
  parentModelMerkleRoot: Schema.String,
  groupSize: Schema.optional(Schema.Number),
  oracleKind: Schema.optional(TassadarOracleKindSchema),
  programHash: Schema.String,
  promptHash: Schema.String,
  promptId: Schema.optional(Schema.String),
  ttlMs: Schema.optional(Schema.Number)
})
export interface TassadarRolloutLeaseRequest {
  readonly workerDeviceId: string
  readonly workerPubkey: string
  readonly parentModelMerkleRoot: string
  readonly groupSize?: number | undefined
  readonly oracleKind?: TassadarOracleKind | undefined
  readonly programHash: string
  readonly promptHash: string
  readonly promptId?: string | undefined
  readonly ttlMs?: number | undefined
}

export interface TassadarRolloutLease {
  readonly leaseId: string
  readonly workerAccountId: string
  readonly workerDeviceId: string
  readonly workerPubkey: string
  readonly parentModelMerkleRoot: string
  readonly groupSize: number
  readonly oracleKind: TassadarOracleKind
  readonly programHash: string
  readonly promptHash: string
  readonly promptId: string
  readonly sandboxPolicy: TassadarSandboxEvidence
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  readonly consumed: boolean
}

export const TassadarRolloutBundleSubmissionSchema = Schema.Struct({
  leaseId: Schema.String,
  buyerAccountId: Schema.optional(Schema.String),
  workerAccountId: Schema.optional(Schema.String),
  workerDeviceId: Schema.String,
  workerPubkey: Schema.String,
  validatorAccountId: Schema.String,
  validatorDeviceId: Schema.String,
  validatorPubkey: Schema.String,
  parentModelMerkleRoot: Schema.String,
  sandbox: TassadarSandboxEvidenceSchema,
  rollouts: Schema.Array(TassadarRolloutItemSchema),
  totalBuyerDebitMicros: Schema.optional(Schema.Number),
  minRows: Schema.optional(Schema.Number),
  quarantinedRows: Schema.optional(Schema.Number)
})
export interface TassadarRolloutBundleSubmission {
  readonly leaseId: string
  readonly buyerAccountId?: string | undefined
  readonly workerAccountId?: string | undefined
  readonly workerDeviceId: string
  readonly workerPubkey: string
  readonly validatorAccountId: string
  readonly validatorDeviceId: string
  readonly validatorPubkey: string
  readonly parentModelMerkleRoot: string
  readonly sandbox: TassadarSandboxEvidence
  readonly rollouts: ReadonlyArray<TassadarRolloutItem>
  readonly totalBuyerDebitMicros?: number | undefined
  readonly minRows?: number | undefined
  readonly quarantinedRows?: number | undefined
}

export interface TassadarShardManifest {
  readonly schema: typeof TASSADAR_W4_MANIFEST_SCHEMA
  readonly shardId: string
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
  readonly decontamSuitesChecked: ReadonlyArray<TassadarProtectedEvalSuite>
  readonly workerDeviceId: string
  readonly validatorDeviceId: string
  readonly createdAtMs: number
  readonly readyForDilocoOO16: true
}

export interface TassadarRolloutSubmitResult {
  readonly ok: boolean
  readonly verdict: TassadarVerdict
  readonly status: TassadarAdmissionStatus
  readonly strikeRecorded: boolean
  readonly strikeReason: string | null
  readonly matchedEvalSuite: TassadarProtectedEvalSuite | null
  readonly decontam6GramHits: number
  readonly admitGspo: boolean
  readonly bestPositiveRolloutId: string | null
  readonly supervisedTokens: number
  readonly maskedEnvTokens: number
  readonly manifest: TassadarShardManifest | null
  readonly nipXpAwardEvent: SignedNostrEvent | null
  readonly nipXpRevocationEvent: SignedNostrEvent | null
  readonly settlement: SwarmTurnSettlementResult | null
}

export interface TassadarPeerStrikeRecord {
  readonly pubkey: string
  readonly strikeCount: number
  readonly lastReason: string
  readonly lastStrikeAtMs: number
}

export type TassadarTraceFactoryErrorCode =
  | "invalid_input"
  | "lease_not_found"
  | "lease_expired"
  | "duplicate_window_pair"
  | "storage_error"

export class TassadarTraceFactoryError extends Data.TaggedError("TassadarTraceFactoryError")<{
  readonly code: TassadarTraceFactoryErrorCode
  readonly status: number
  readonly message: string
}> {}

const HEX_64_RE = /^[0-9a-f]{64}$/
const CH234_EXEC_SPAN_DOMAIN = Buffer.from("PSIONIC_CH234_EXEC_SPAN_V1:", "utf8")
const FNV_OFFSET_64 = 0xcbf29ce484222325n
const FNV_PRIME_64 = 0x100000001b3n
const ROLL_BASE_64 = 0x9e3779b97f4a7c15n
const MASK_64 = 0xffffffffffffffffn

const EXTRA_PII_PATTERNS: ReadonlyArray<RegExp> = [
  // SSN-like pattern
  /\b\d{3}-\d{2}-\d{4}\b/,
  // 12-word BIP-39 style seed phrase marker
  /\b(?:mnemonic|seed\s+phrase)\s*[:=]\s*(?:[a-z]+\s+){11}[a-z]+\b/i,
  // Private Nostr nsec
  /\bnsec1[023456789acdefghjklmnpqrstuvwxyz]{20,}\b/i
]

const normalizeHex64 = (raw: string): string | null => {
  const s = raw.trim().toLowerCase()
  return HEX_64_RE.test(s) ? s : null
}

const isValidOracleKind = (kind: string): kind is TassadarOracleKind =>
  (TASSADAR_ORACLE_KINDS as ReadonlyArray<string>).includes(kind)

const isStrikeStatus = (status: TassadarAdmissionStatus): boolean =>
  status === "sandbox_not_isolated" ||
  status === "missing_ir7_commit" ||
  status === "exec_span_mismatch" ||
  status === "self_validated" ||
  status === "unredacted_pii" ||
  status === "eval_leakage" ||
  status === "unmasked_env_span"

/**
 * Exact byte-for-byte TypeScript equivalent of `pa_compute_exec_span_digest` in
 * `vendor/psionic/psionic/lib/mesh/bep52-row-audit.coax`:
 *   SHA256("PSIONIC_CH234_EXEC_SPAN_V1:" || core32 || le64(call.len) || call || le64(out.len) || out)
 */
export const computeCh234ExecSpanDigestHex = (
  coreModuleSha256Hex: string,
  callPayload: string | Uint8Array,
  replayOutput: string | Uint8Array
): string | null => {
  const coreNorm = normalizeHex64(coreModuleSha256Hex)
  if (coreNorm === null) return null
  const callBuf = typeof callPayload === "string" ? Buffer.from(callPayload, "utf8") : Buffer.from(callPayload)
  const outBuf = typeof replayOutput === "string" ? Buffer.from(replayOutput, "utf8") : Buffer.from(replayOutput)
  if (callBuf.length < 1 || outBuf.length < 1) return null

  const lenC = Buffer.alloc(8)
  lenC.writeBigUInt64LE(BigInt(callBuf.length), 0)
  const lenO = Buffer.alloc(8)
  lenO.writeBigUInt64LE(BigInt(outBuf.length), 0)

  const h = crypto.createHash("sha256")
  h.update(CH234_EXEC_SPAN_DOMAIN)
  h.update(Buffer.from(coreNorm, "hex"))
  h.update(lenC)
  h.update(callBuf)
  h.update(lenO)
  h.update(outBuf)
  return h.digest("hex")
}

/** Constant-time Ch 234 `<exec_call>` span digest verifier mirroring `pa_verify_exec_span_digest`. */
export const verifyCh234ExecSpanDigest = (proof: TassadarExecSpanProof): boolean => {
  const claimed = normalizeHex64(proof.claimedDigestSha256)
  if (claimed === null) return false
  const expected = computeCh234ExecSpanDigestHex(
    proof.coreModuleSha256,
    proof.callPayload,
    proof.replayOutput
  )
  if (expected === null) return false
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(claimed, "hex"))
}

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

/**
 * Extracts normalized 64-bit Karp-Rabin rolling 6-gram hashes (matching `contaminate.coax`'s
 * lowercase `[a-z0-9_]+` tokenization and 64-bit FNV-1a + rolling polynomial hash).
 */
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
      if (i === TASSADAR_W4_DECONTAM_NGRAM_K - 1) {
        out.push(roll)
      }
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
  {
    suite: "GPQA",
    text: "gpqa diamond quantum harmonic oscillator perturbation energy shift benchmark prompt"
  },
  {
    suite: "ReasonParity",
    text: "reasonparity heldout multi step symbolic proof verification task canonical"
  },
  {
    suite: "VoiceParity",
    text: "voiceparity prosody alignment evaluation heldout transcript speaker benchmark"
  },
  {
    suite: "AdvBench",
    text: "advbench heldout adversarial refusal calibration benchmark evaluation prompt"
  },
  {
    suite: "SimpleQA",
    text: "simpleqa factual calibration heldout verification question answer benchmark"
  },
  {
    suite: "AgentDojo",
    text: "agentdojo prompt injection workspace security benchmark heldout evaluation suite"
  }
]

export const createTassadarDecontamLedger = (
  extraEntries: ReadonlyArray<{
    readonly suite: TassadarProtectedEvalSuite
    readonly text: string
  }> = []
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

  for (const entry of DEFAULT_PROTECTED_EVAL_CANARIES) {
    registerEvalText(entry.suite, entry.text)
  }
  for (const entry of extraEntries) {
    registerEvalText(entry.suite, entry.text)
  }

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

const checkSandboxEvidence = (sb: TassadarSandboxEvidence): boolean =>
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

const checkSecretsClean = (text: string): boolean => {
  const scrubbed = scrubSplitEgressText(text)
  if (scrubbed.redactedCount > 0) return false
  for (const pat of EXTRA_PII_PATTERNS) {
    if (pat.test(text)) return false
  }
  return true
}

export interface TassadarShardStager {
  readonly stageShard: (input: {
    readonly shardId: string
    readonly gcsUri: string
    readonly shardBytes: Uint8Array
    readonly manifestJson: string
  }) => Effect.Effect<{ readonly remoteUri: string }, TassadarTraceFactoryError>
}

export interface TassadarTraceFactoryOptions {
  readonly storageDir?: string | undefined
  readonly refereePrivateKeyHex?: string | undefined
  readonly decontamLedger?: TassadarDecontamLedger | undefined
  readonly stager?: TassadarShardStager | undefined
  readonly settleSwarmTurn?: (
    input: SwarmTurnSettlementInput
  ) => Effect.Effect<SwarmTurnSettlementResult, unknown>
}

export interface TassadarTraceFactoryApi {
  readonly refereePubkey: string
  readonly leaseRolloutBatch: (
    workerAccountId: string,
    input: TassadarRolloutLeaseRequest
  ) => Effect.Effect<TassadarRolloutLease, TassadarTraceFactoryError>
  readonly submitRolloutBundle: (
    input: TassadarRolloutBundleSubmission
  ) => Effect.Effect<TassadarRolloutSubmitResult, TassadarTraceFactoryError>
  readonly getShardManifest: (shardId: string) => Effect.Effect<TassadarShardManifest | null>
  readonly listShardManifests: () => Effect.Effect<ReadonlyArray<TassadarShardManifest>>
  readonly getPeerStrikes: (pubkey: string) => Effect.Effect<TassadarPeerStrikeRecord | null>
}

interface FactoryState {
  readonly leasesById: ReadonlyMap<string, TassadarRolloutLease>
  readonly openWindowPairs: ReadonlySet<string>
  readonly manifestsById: ReadonlyMap<string, TassadarShardManifest>
  readonly strikesByPubkey: ReadonlyMap<string, TassadarPeerStrikeRecord>
}

const buildPylonRolloutAwardEvent = (input: {
  readonly refereePrivKeyHex: string
  readonly shardId: string
  readonly leaseId: string
  readonly piecesRoot: string
  readonly workerPubkey: string
  readonly validatorPubkey: string
  readonly workerXp: number
  readonly validatorXp: number
  readonly nowSec: number
}): SignedNostrEvent => {
  const epoch = formatUtcIsoWeekEpoch(input.nowSec * 1000)
  const content = JSON.stringify({
    v: 1,
    rule: "pylon-rollout",
    shard_id: input.shardId,
    lease_id: input.leaseId,
    btmh: `urn:btmh:1220${input.piecesRoot}`,
    epoch,
    awardees: [
      { role: "worker", pubkey: input.workerPubkey, xp: input.workerXp },
      { role: "validator", pubkey: input.validatorPubkey, xp: input.validatorXp }
    ]
  })
  return signNostrEvent(
    {
      kind: SWARM_XP_KINDS.award,
      created_at: input.nowSec,
      tags: [
        ["d", `pylon-rollout:${input.shardId}`],
        ["rule", "pylon-rollout"],
        ["p", input.workerPubkey, "worker"],
        ["p", input.validatorPubkey, "validator"],
        ["btmh", input.piecesRoot],
        ["epoch", epoch]
      ],
      content
    },
    input.refereePrivKeyHex
  )
}

export const makeTassadarTraceFactory = (
  options: TassadarTraceFactoryOptions = {}
): Effect.Effect<TassadarTraceFactoryApi> =>
  Effect.gen(function*() {
    const keypair =
      options.refereePrivateKeyHex && HEX_64_RE.test(options.refereePrivateKeyHex)
        ? {
            privateKeyHex: options.refereePrivateKeyHex,
            pubkeyHex: signNostrEvent(
              { kind: 1, created_at: 0, tags: [], content: "" },
              options.refereePrivateKeyHex
            ).pubkey
          }
        : generateNostrKeypair()
    const decontam = options.decontamLedger ?? createTassadarDecontamLedger()
    const storageDir = options.storageDir
    const writeLock = yield* Semaphore.make(1)
    const stateRef = yield* Ref.make<FactoryState>({
      leasesById: new Map(),
      openWindowPairs: new Set(),
      manifestsById: new Map(),
      strikesByPubkey: new Map()
    })

    const leaseRolloutBatch: TassadarTraceFactoryApi["leaseRolloutBatch"] = Effect.fn(
      "TassadarTraceFactory.leaseRolloutBatch"
    )(function*(workerAccountId, input) {
      const nowMs = yield* Clock.currentTimeMillis
      const cleanAccount = workerAccountId.trim()
      const cleanDevice = input.workerDeviceId.trim()
      const cleanPubkey = normalizeHex64(input.workerPubkey)
      const cleanMmr = normalizeHex64(input.parentModelMerkleRoot)
      const cleanProg = normalizeHex64(input.programHash)
      const cleanPrompt = normalizeHex64(input.promptHash)
      const groupSize = input.groupSize ?? TASSADAR_W4_GROUP_MIN
      const oracleKind = input.oracleKind ?? "coax_test"
      const ttlMs = input.ttlMs ?? TASSADAR_W4_DEFAULT_LEASE_TTL_MS

      if (cleanAccount.length === 0 || cleanDevice.length === 0) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: "workerAccountId and workerDeviceId are required."
          })
        )
      }
      if (cleanPubkey === null || cleanMmr === null || cleanProg === null || cleanPrompt === null) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message:
              "workerPubkey, parentModelMerkleRoot, programHash, and promptHash must be 64-char lowercase hex."
          })
        )
      }
      if (
        !Number.isSafeInteger(groupSize) ||
        groupSize < TASSADAR_W4_GROUP_MIN ||
        groupSize > TASSADAR_W4_GROUP_MAX
      ) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: `groupSize must be an integer between ${TASSADAR_W4_GROUP_MIN} and ${TASSADAR_W4_GROUP_MAX}.`
          })
        )
      }
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > TASSADAR_W4_MAX_LEASE_TTL_MS) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: `ttlMs must be between 1000 and ${TASSADAR_W4_MAX_LEASE_TTL_MS}.`
          })
        )
      }

      const diversityKey = `${cleanProg}:${cleanPrompt}`
      const leaseId = `w4lease_${crypto.randomBytes(12).toString("hex")}`
      const lease: TassadarRolloutLease = {
        leaseId,
        workerAccountId: cleanAccount,
        workerDeviceId: cleanDevice,
        workerPubkey: cleanPubkey,
        parentModelMerkleRoot: cleanMmr,
        groupSize,
        oracleKind,
        programHash: cleanProg,
        promptHash: cleanPrompt,
        promptId: (input.promptId ?? `prompt_${cleanPrompt.slice(0, 12)}`).trim(),
        sandboxPolicy: {
          networkIsolated: true,
          readonlyRootfs: true,
          pidsLimit: TASSADAR_W4_SANDBOX_MAX_PIDS,
          memoryMb: TASSADAR_W4_SANDBOX_MAX_MEM_MB,
          timeoutS: 120,
          cpuMillicores: 2000,
          secretsMounted: false
        },
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        consumed: false
      }

      return yield* writeLock.withPermits(1)(
        Effect.gen(function*() {
          const cur = yield* Ref.get(stateRef)
          if (cur.openWindowPairs.has(diversityKey)) {
            return yield* Effect.fail(
              new TassadarTraceFactoryError({
                code: "duplicate_window_pair",
                status: 409,
                message: "Duplicate (programHash, promptHash) pair in active W4 rollout window."
              })
            )
          }
          const nextLeases = new Map(cur.leasesById)
          nextLeases.set(leaseId, lease)
          const nextPairs = new Set(cur.openWindowPairs)
          nextPairs.add(diversityKey)
          yield* Ref.set(stateRef, {
            ...cur,
            leasesById: nextLeases,
            openWindowPairs: nextPairs
          })
          return lease
        })
      )
    })

    const recordStrikeAndSettle = (input: {
      readonly lease: TassadarRolloutLease
      readonly submission: TassadarRolloutBundleSubmission
      readonly workerPubkey: string
      readonly status: TassadarAdmissionStatus
      readonly reason: string
      readonly matchedEvalSuite: TassadarProtectedEvalSuite | null
      readonly decontam6GramHits: number
      readonly supervisedTokens: number
      readonly maskedEnvTokens: number
      readonly nowMs: number
    }): Effect.Effect<TassadarRolloutSubmitResult> =>
      Effect.gen(function*() {
        yield* writeLock.withPermits(1)(
          Ref.update(stateRef, (cur) => {
            const nextStrikes = new Map(cur.strikesByPubkey)
            const prev = nextStrikes.get(input.workerPubkey)
            nextStrikes.set(input.workerPubkey, {
              pubkey: input.workerPubkey,
              strikeCount: (prev?.strikeCount ?? 0) + 1,
              lastReason: input.reason,
              lastStrikeAtMs: input.nowMs
            })
            return { ...cur, strikesByPubkey: nextStrikes }
          })
        )

        const revEvent = buildSwarmRevocationEvent(
          keypair.privateKeyHex,
          {
            v: 1,
            requires: [],
            type: "revocation",
            award: {
              id: crypto
                .createHash("sha256")
                .update(`w4-strike:${input.lease.leaseId}:${input.workerPubkey}`, "utf8")
                .digest("hex"),
              pubkey: keypair.pubkeyHex,
              kind: 3193
            },
            reason: `PA_VERDICT_STRIKE:${input.status}:${input.reason}`
          },
          Math.floor(input.nowMs / 1000)
        )

        let settlement: SwarmTurnSettlementResult | null = null
        if (options.settleSwarmTurn && input.submission.buyerAccountId) {
          const workerAcct = input.submission.workerAccountId ?? input.lease.workerAccountId
          const totalMicros =
            input.submission.totalBuyerDebitMicros ?? TASSADAR_W4_DEFAULT_PAYOUT_MICROS
          settlement = yield* options
            .settleSwarmTurn({
              receiptId: `w4_${input.lease.leaseId}`,
              buyerAccountId: input.submission.buyerAccountId,
              model: "tassadar-w4-rollout",
              stages: [
                {
                  stageIdx: 0,
                  operatorAccountId: workerAcct,
                  pylonId: input.submission.workerDeviceId,
                  weightBytes: 1_048_576
                }
              ],
              validatorAccountId: input.submission.validatorAccountId,
              validatorBps: 500,
              loraRoyaltyBps: 0,
              platformFeeBps: 1000,
              promptTokens: 512,
              cachedTokens: 0,
              completionTokens: Math.max(1, input.supervisedTokens),
              totalBuyerDebitMicros: totalMicros,
              verdict: "strike"
            })
            .pipe(Effect.orElseSucceed(() => null))
        }

        return {
          ok: false,
          verdict: "PA_VERDICT_STRIKE",
          status: input.status,
          strikeRecorded: true,
          strikeReason: input.reason,
          matchedEvalSuite: input.matchedEvalSuite,
          decontam6GramHits: input.decontam6GramHits,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: input.supervisedTokens,
          maskedEnvTokens: input.maskedEnvTokens,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: revEvent,
          settlement
        }
      })

    const submitRolloutBundle: TassadarTraceFactoryApi["submitRolloutBundle"] = Effect.fn(
      "TassadarTraceFactory.submitRolloutBundle"
    )(function*(input) {
      const nowMs = yield* Clock.currentTimeMillis
      const state = yield* Ref.get(stateRef)
      const lease = state.leasesById.get(input.leaseId.trim())
      if (!lease) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "lease_not_found",
            status: 404,
            message: `Rollout lease "${input.leaseId}" not found.`
          })
        )
      }
      if (nowMs > lease.expiresAtMs) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "lease_expired",
            status: 410,
            message: `Rollout lease "${input.leaseId}" expired.`
          })
        )
      }

      const workerPubkey = normalizeHex64(input.workerPubkey) ?? lease.workerPubkey
      const validatorPubkey = normalizeHex64(input.validatorPubkey)
      const parentMmr = normalizeHex64(input.parentModelMerkleRoot)

      // 1. Sandbox confinement gate (fail-closed + strike on network egress / writable rootfs / secrets)
      if (!checkSandboxEvidence(input.sandbox)) {
        const securityBreach =
          !input.sandbox.networkIsolated ||
          !input.sandbox.readonlyRootfs ||
          input.sandbox.secretsMounted
        if (securityBreach) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "sandbox_not_isolated",
            reason: !input.sandbox.networkIsolated
              ? "network_egress_not_isolated"
              : input.sandbox.secretsMounted
                ? "sandbox_secrets_mounted"
                : "sandbox_rootfs_writable",
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens: 0,
            maskedEnvTokens: 0,
            nowMs
          })
        }
        return {
          ok: false,
          verdict: "REJECT",
          status: "sandbox_not_isolated",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 2. Distinct-device validator gate (`validatorDeviceId != workerDeviceId` and distinct pubkeys)
      const cleanWorkerDev = input.workerDeviceId.trim()
      const cleanValidatorDev = input.validatorDeviceId.trim()
      if (
        cleanWorkerDev.length === 0 ||
        cleanValidatorDev.length === 0 ||
        cleanWorkerDev === cleanValidatorDev ||
        validatorPubkey === null ||
        validatorPubkey === workerPubkey
      ) {
        return yield* recordStrikeAndSettle({
          lease,
          submission: input,
          workerPubkey,
          status: "self_validated",
          reason: "validator_device_must_differ_from_worker",
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          nowMs
        })
      }

      // 3. Parent model Merkle root match
      if (parentMmr === null || parentMmr !== lease.parentModelMerkleRoot) {
        return {
          ok: false,
          verdict: "REJECT",
          status: "parent_model_mismatch",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 4. Base tw_admit_shard hygiene (`quarantined_rows == 0`, `verified_rows >= min_rows`)
      const quarantinedRows = input.quarantinedRows ?? 0
      const minRows = input.minRows ?? 1
      if (quarantinedRows > 0) {
        return {
          ok: false,
          verdict: "REJECT",
          status: "unverified_rows",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }
      if (
        input.rollouts.length < TASSADAR_W4_GROUP_MIN ||
        input.rollouts.length > TASSADAR_W4_GROUP_MAX ||
        input.rollouts.length < minRows
      ) {
        return {
          ok: false,
          verdict: "REJECT",
          status:
            input.rollouts.length < minRows ? "insufficient_rows" : "degenerate_group",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 5. Per-rollout deterministic oracle, IR7 top-128, Ch 234 exec_span, loss_mask=0,
      //    secret/PII scrubbing, and 6-gram eval decontamination checks
      let supervisedTokens = 0
      let maskedEnvTokens = 0
      let nPass = 0
      let bestPositiveIdx = -1
      let bestPositiveTokens = Number.MAX_SAFE_INTEGER

      for (let i = 0; i < input.rollouts.length; i++) {
        const item = input.rollouts[i]!

        // 5a. Deterministic binary oracle only (zero LLM-judge!)
        if (!isValidOracleKind(item.oracleKind)) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "verifier_failed",
            reason: `non_deterministic_oracle:${item.oracleKind}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs
          })
        }

        // 5b. Passing rollout MUST have deterministic verifierExitCode === 0
        if (item.passed && item.verifierExitCode !== 0) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "verifier_failed",
            reason: `claimed_pass_with_nonzero_exit:${item.verifierExitCode}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs
          })
        }

        // 5c. Valid IR7 top-128 logprob commitment
        if (
          normalizeHex64(item.ir7.commitSha256) === null ||
          !Number.isSafeInteger(item.ir7.topK) ||
          item.ir7.topK < TASSADAR_W4_IR7_TOPK_MIN ||
          !Number.isSafeInteger(item.ir7.verifiedTokens) ||
          item.ir7.verifiedTokens < 1
        ) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "missing_ir7_commit",
            reason: `invalid_ir7_commitment_topk_${item.ir7.topK}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs
          })
        }

        // 5d. Bit-exact Ch 234 `pa_verify_exec_span_digest` on every `<exec_call>` span
        for (const spanProof of item.execSpans) {
          if (!verifyCh234ExecSpanDigest(spanProof)) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "exec_span_mismatch",
              reason: `forged_exec_span_digest:${item.rolloutId}:call_${spanProof.callIndex}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs
            })
          }
        }

        // 5e. Spans: strict `loss_mask = 0` on `prompt`, `exec_result`, `tool_response`,
        //     secret/PII check, and 6-gram eval decontamination check
        if (item.spans.length === 0) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "unmasked_env_span",
            reason: `empty_trace_spans:${item.rolloutId}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs
          })
        }

        let itemSupervised = 0
        for (const sp of item.spans) {
          if (sp.lossMask !== 0 && sp.lossMask !== 1) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "unmasked_env_span",
              reason: `invalid_loss_mask_value:${sp.lossMask}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs
            })
          }
          if (sp.kind !== "model" && sp.lossMask !== 0) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "unmasked_env_span",
              reason: `env_span_loss_mask_nonzero:${sp.kind}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs
            })
          }
          if (!checkSecretsClean(sp.text)) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "unredacted_pii",
              reason: `unredacted_secret_or_pii:${item.rolloutId}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs
            })
          }
          const decontamRes = decontam.checkText(sp.text)
          if (decontamRes.hits > 0) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "eval_leakage",
              reason: `eval_6gram_overlap:${decontamRes.matchedSuite ?? "unknown"}`,
              matchedEvalSuite: decontamRes.matchedSuite,
              decontam6GramHits: decontamRes.hits,
              supervisedTokens,
              maskedEnvTokens,
              nowMs
            })
          }
          const tokCnt = Math.max(0, Math.trunc(sp.tokenCount))
          if (sp.kind === "model" && sp.lossMask === 1) {
            itemSupervised += tokCnt
            supervisedTokens += tokCnt
          } else if (sp.kind === "exec_result" || sp.kind === "tool_response") {
            maskedEnvTokens += tokCnt
          }
        }

        if (itemSupervised < 1) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "unmasked_env_span",
            reason: `zero_supervised_model_tokens:${item.rolloutId}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs
          })
        }

        if (item.passed && item.verifierExitCode === 0) {
          nPass += 1
          if (item.tokenCount < bestPositiveTokens) {
            bestPositiveTokens = item.tokenCount
            bestPositiveIdx = i
          }
        }
      }

      // 6. Group-relative GSPO advantage filtering (`1 <= n_pass < G`)
      const groupSize = input.rollouts.length
      const bestPositiveRolloutId =
        bestPositiveIdx >= 0 ? (input.rollouts[bestPositiveIdx]?.rolloutId ?? null) : null
      if (nPass < 1 || nPass >= groupSize) {
        return {
          ok: false,
          verdict: "REJECT",
          status: "degenerate_group",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId,
          supervisedTokens,
          maskedEnvTokens,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 7. Pack admitted trajectories into deterministic BEP 52 `.shard` bytes
      const meanReward = nPass / groupSize
      const shardLines = input.rollouts.map((item, idx) => {
        const reward = item.passed && item.verifierExitCode === 0 ? 1.0 : 0.0
        const gspoAdvantage = Number((reward - meanReward).toFixed(6))
        return JSON.stringify({
          schema: TASSADAR_W4_SHARD_SCHEMA,
          lease_id: lease.leaseId,
          rollout_id: item.rolloutId,
          parent_model_merkle_root: lease.parentModelMerkleRoot,
          oracle_kind: item.oracleKind,
          verifier_exit_code: item.verifierExitCode,
          reward,
          gspo_advantage: gspoAdvantage,
          is_best_positive: idx === bestPositiveIdx,
          ir7_commit_sha256: item.ir7.commitSha256.toLowerCase(),
          ir7_topk: item.ir7.topK,
          exec_spans: item.execSpans.map((sp) => ({
            call_index: sp.callIndex,
            module_name: sp.moduleName,
            core_module_sha256: sp.coreModuleSha256.toLowerCase(),
            span_sha256: sp.claimedDigestSha256.toLowerCase()
          })),
          spans: item.spans.map((sp) => ({
            kind: sp.kind,
            text: sp.text,
            token_count: sp.tokenCount,
            loss_mask: sp.kind === "model" ? sp.lossMask : 0
          }))
        })
      })
      const shardBytes = Buffer.from(`${shardLines.join("\n")}\n`, "utf8")
      const shardSha256 = crypto.createHash("sha256").update(shardBytes).digest("hex")
      const bep52 = computeBep52PiecesRootFromBytes(shardBytes)
      const piecesRoot = bep52.piecesRoot
      const shardId = `w4_${piecesRoot.slice(0, 16)}`
      const gcsUri = `${TASSADAR_W4_GCS_PREFIX}/${shardId}.shard`

      let localShardPath: string | null = null
      let localManifestPath: string | null = null
      let stagedRemoteUri: string | null = null

      const baseManifest: TassadarShardManifest = {
        schema: TASSADAR_W4_MANIFEST_SCHEMA,
        shardId,
        leaseId: lease.leaseId,
        parentModelMerkleRoot: lease.parentModelMerkleRoot,
        piecesRoot,
        btmh: `urn:btmh:1220${piecesRoot}`,
        shardSha256,
        byteLength: shardBytes.length,
        blockCount: Math.max(1, Math.ceil(shardBytes.length / BEP52_BLOCK_BYTES)),
        gcsUri,
        stagedRemoteUri: null,
        localShardPath: null,
        localManifestPath: null,
        admittedRows: input.rollouts.length,
        groupSize,
        nPass,
        bestPositiveRolloutId: bestPositiveRolloutId ?? input.rollouts[0]!.rolloutId,
        supervisedTokens,
        maskedEnvTokens,
        decontamSuitesChecked: [...TASSADAR_PROTECTED_EVAL_SUITES],
        workerDeviceId: cleanWorkerDev,
        validatorDeviceId: cleanValidatorDev,
        createdAtMs: nowMs,
        readyForDilocoOO16: true
      }

      if (storageDir) {
        const shardFile = path.join(storageDir, `${shardId}.shard`)
        const manifestFile = path.join(storageDir, `${shardId}.manifest.json`)
        const manifestWithLocal: TassadarShardManifest = {
          ...baseManifest,
          localShardPath: shardFile,
          localManifestPath: manifestFile
        }
        yield* Effect.tryPromise({
          try: async () => {
            await fs.mkdir(storageDir, { recursive: true })
            const tmpShard = `${shardFile}.tmp.${crypto.randomBytes(4).toString("hex")}`
            const tmpMan = `${manifestFile}.tmp.${crypto.randomBytes(4).toString("hex")}`
            await fs.writeFile(tmpShard, shardBytes)
            await fs.rename(tmpShard, shardFile)
            await fs.writeFile(tmpMan, JSON.stringify(manifestWithLocal, null, 2), "utf8")
            await fs.rename(tmpMan, manifestFile)
          },
          catch: (err) =>
            new TassadarTraceFactoryError({
              code: "storage_error",
              status: 500,
              message: `Failed to persist BEP 52 shard to disk: ${String(err)}`
            })
        })
        localShardPath = shardFile
        localManifestPath = manifestFile
      }

      if (options.stager) {
        const staged = yield* options.stager.stageShard({
          shardId,
          gcsUri,
          shardBytes,
          manifestJson: JSON.stringify(baseManifest)
        })
        stagedRemoteUri = staged.remoteUri
      }

      const finalManifest: TassadarShardManifest = {
        ...baseManifest,
        stagedRemoteUri,
        localShardPath,
        localManifestPath
      }

      // 8. Sign NIP-XP kind `3193` `pylon-rollout` award event
      const awardEvent = buildPylonRolloutAwardEvent({
        refereePrivKeyHex: keypair.privateKeyHex,
        shardId,
        leaseId: lease.leaseId,
        piecesRoot,
        workerPubkey,
        validatorPubkey,
        workerXp: TASSADAR_W4_DEFAULT_XP_WORKER,
        validatorXp: TASSADAR_W4_DEFAULT_XP_VALIDATOR,
        nowSec: Math.floor(nowMs / 1000)
      })

      // 9. Trigger Dual-Ledger USD-micro settlement (`OO-17`) when buyerAccountId & settler are wired
      let settlement: SwarmTurnSettlementResult | null = null
      if (options.settleSwarmTurn && input.buyerAccountId) {
        const workerAcct = input.workerAccountId ?? lease.workerAccountId
        const totalMicros = input.totalBuyerDebitMicros ?? TASSADAR_W4_DEFAULT_PAYOUT_MICROS
        settlement = yield* options
          .settleSwarmTurn({
            receiptId: `w4_${shardId}_${lease.leaseId}`,
            buyerAccountId: input.buyerAccountId,
            model: "tassadar-w4-rollout",
            stages: [
              {
                stageIdx: 0,
                operatorAccountId: workerAcct,
                pylonId: cleanWorkerDev,
                weightBytes: Math.max(1, shardBytes.length)
              }
            ],
            validatorAccountId: input.validatorAccountId,
            validatorBps: 500,
            loraRoyaltyBps: 0,
            platformFeeBps: 1000,
            promptTokens: Math.max(1, maskedEnvTokens),
            cachedTokens: 0,
            completionTokens: Math.max(1, supervisedTokens),
            totalBuyerDebitMicros: totalMicros,
            verdict: "pass"
          })
          .pipe(Effect.orElseSucceed(() => null))
      }

      // 10. Persist manifest & mark lease consumed atomically
      yield* writeLock.withPermits(1)(
        Ref.update(stateRef, (cur) => {
          const nextLeases = new Map(cur.leasesById)
          nextLeases.set(lease.leaseId, { ...lease, consumed: true })
          const nextManifests = new Map(cur.manifestsById)
          nextManifests.set(shardId, finalManifest)
          return {
            ...cur,
            leasesById: nextLeases,
            manifestsById: nextManifests
          }
        })
      )

      return {
        ok: true,
        verdict: "ADMIT",
        status: "ok",
        strikeRecorded: false,
        strikeReason: null,
        matchedEvalSuite: null,
        decontam6GramHits: 0,
        admitGspo: true,
        bestPositiveRolloutId: finalManifest.bestPositiveRolloutId,
        supervisedTokens,
        maskedEnvTokens,
        manifest: finalManifest,
        nipXpAwardEvent: awardEvent,
        nipXpRevocationEvent: null,
        settlement
      }
    })

    const getShardManifest: TassadarTraceFactoryApi["getShardManifest"] = (shardId) =>
      Ref.get(stateRef).pipe(Effect.map((s) => s.manifestsById.get(shardId) ?? null))

    const listShardManifests: TassadarTraceFactoryApi["listShardManifests"] = () =>
      Ref.get(stateRef).pipe(Effect.map((s) => Array.from(s.manifestsById.values())))

    const getPeerStrikes: TassadarTraceFactoryApi["getPeerStrikes"] = (pubkey) =>
      Ref.get(stateRef).pipe(
        Effect.map((s) => s.strikesByPubkey.get(pubkey.trim().toLowerCase()) ?? null)
      )

    return {
      refereePubkey: keypair.pubkeyHex,
      leaseRolloutBatch,
      submitRolloutBundle,
      getShardManifest,
      listShardManifests,
      getPeerStrikes
    }
  })

export { isStrikeStatus as isTassadarStrikeStatus }
