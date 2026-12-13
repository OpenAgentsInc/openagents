import crypto from "node:crypto"
import { Data } from "effect"
import * as Schema from "effect/Schema"
import {
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import type { SwarmTurnSettlementResult } from "./swarmDualLedgerSettlement.ts"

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
export const TASSADAR_W4_VALIDATOR_ATTEST_KIND = 31934 as const
export const TASSADAR_W4_VALIDATOR_ATTEST_SCHEMA =
  "openagents.tassadar.w4.validator_attest.v1" as const
export const TASSADAR_W4_MAX_BUDGET_GRANT_MICROS = 100_000_000 as const // $100.00 cap per grant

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

export const SignedNostrEventSchema = Schema.Struct({
  id: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  kind: Schema.Number,
  tags: Schema.Array(Schema.Array(Schema.String)),
  content: Schema.String,
  sig: Schema.String
})

export const TassadarRolloutBudgetGrantRequestSchema = Schema.Struct({
  leaseId: Schema.optional(Schema.String),
  parentModelMerkleRoot: Schema.optional(Schema.String),
  maxTotalDebitMicros: Schema.Number,
  maxPerBundleMicros: Schema.optional(Schema.Number),
  ttlMs: Schema.optional(Schema.Number)
})
export interface TassadarRolloutBudgetGrantRequest {
  readonly leaseId?: string | undefined
  readonly parentModelMerkleRoot?: string | undefined
  readonly maxTotalDebitMicros: number
  readonly maxPerBundleMicros?: number | undefined
  readonly ttlMs?: number | undefined
}

export interface TassadarRolloutBudgetGrant {
  readonly grantId: string
  readonly buyerAccountId: string
  readonly leaseId: string | null
  readonly parentModelMerkleRoot: string | null
  readonly maxTotalDebitMicros: number
  readonly remainingMicros: number
  readonly maxPerBundleMicros: number
  readonly issuedAtMs: number
  readonly expiresAtMs: number
}

export const TassadarRolloutValidationRequestSchema = Schema.Struct({
  leaseId: Schema.String,
  validatorDeviceId: Schema.String,
  validatorPubkey: Schema.String,
  validatorAttestation: SignedNostrEventSchema
})
export interface TassadarRolloutValidationRequest {
  readonly leaseId: string
  readonly validatorDeviceId: string
  readonly validatorPubkey: string
  readonly validatorAttestation: SignedNostrEvent
}

export interface TassadarRolloutValidationReceipt {
  readonly leaseId: string
  readonly validatorAccountId: string
  readonly validatorDeviceId: string
  readonly validatorPubkey: string
  readonly attestationEventId: string
  readonly rolloutsDigestSha256: string
  readonly validatedAtMs: number
}

export const TassadarRolloutBundleSubmissionSchema = Schema.Struct({
  leaseId: Schema.String,
  buyerAccountId: Schema.optional(Schema.String),
  buyerGrantId: Schema.optional(Schema.String),
  workerAccountId: Schema.optional(Schema.String),
  workerDeviceId: Schema.String,
  workerPubkey: Schema.String,
  validatorAccountId: Schema.String,
  validatorDeviceId: Schema.String,
  validatorPubkey: Schema.String,
  validatorAttestation: SignedNostrEventSchema,
  parentModelMerkleRoot: Schema.String,
  sandbox: TassadarSandboxEvidenceSchema,
  rollouts: Schema.Array(TassadarRolloutItemSchema),
  totalBuyerDebitMicros: Schema.optional(Schema.Number),
  minRows: Schema.optional(Schema.Number),
  quarantinedRows: Schema.optional(Schema.Number)
})
export interface TassadarRolloutBundleSubmission {
  readonly leaseId: string
  readonly callerAccountId?: string | undefined
  readonly buyerAccountId?: string | undefined
  readonly buyerGrantId?: string | undefined
  readonly workerAccountId?: string | undefined
  readonly workerDeviceId: string
  readonly workerPubkey: string
  readonly validatorAccountId: string
  readonly validatorDeviceId: string
  readonly validatorPubkey: string
  readonly validatorAttestation: SignedNostrEvent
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
  | "forbidden"
  | "unauthorized_buyer_debit"
  | "lease_not_found"
  | "lease_expired"
  | "duplicate_window_pair"
  | "storage_error"

export class TassadarTraceFactoryError extends Data.TaggedError("TassadarTraceFactoryError")<{
  readonly code: TassadarTraceFactoryErrorCode
  readonly status: number
  readonly message: string
}> {}

export const HEX_64_RE = /^[0-9a-f]{64}$/
const CH234_EXEC_SPAN_DOMAIN = Buffer.from("PSIONIC_CH234_EXEC_SPAN_V1:", "utf8")

export const normalizeHex64 = (raw: string): string | null => {
  const s = raw.trim().toLowerCase()
  return HEX_64_RE.test(s) ? s : null
}

export const isValidOracleKind = (kind: string): kind is TassadarOracleKind =>
  (TASSADAR_ORACLE_KINDS as ReadonlyArray<string>).includes(kind)

export const isTassadarStrikeStatus = (status: TassadarAdmissionStatus): boolean =>
  status === "sandbox_not_isolated" ||
  status === "missing_ir7_commit" ||
  status === "exec_span_mismatch" ||
  status === "self_validated" ||
  status === "unredacted_pii" ||
  status === "eval_leakage" ||
  status === "unmasked_env_span"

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

export const computeTassadarRolloutsDigestHex = (
  rollouts: ReadonlyArray<TassadarRolloutItem>
): string => {
  const canonical = rollouts.map((r) => ({
    rollout_id: r.rolloutId,
    passed: r.passed,
    verifier_exit_code: r.verifierExitCode,
    oracle_kind: r.oracleKind,
    token_count: r.tokenCount,
    ir7_commit_sha256: r.ir7.commitSha256.trim().toLowerCase(),
    ir7_topk: r.ir7.topK,
    ir7_verified_tokens: r.ir7.verifiedTokens,
    exec_span_digests: r.execSpans.map((sp) => ({
      call_index: sp.callIndex,
      module_name: sp.moduleName,
      core_module_sha256: sp.coreModuleSha256.trim().toLowerCase(),
      claimed_digest_sha256: sp.claimedDigestSha256.trim().toLowerCase()
    }))
  }))
  return crypto
    .createHash("sha256")
    .update(`OA_TASSADAR_W4_ROLLOUTS_V1:${JSON.stringify(canonical)}`, "utf8")
    .digest("hex")
}

export const buildTassadarValidatorAttestation = (input: {
  readonly validatorPrivateKeyHex: string
  readonly leaseId: string
  readonly parentModelMerkleRoot: string
  readonly workerDeviceId: string
  readonly workerPubkey: string
  readonly validatorAccountId: string
  readonly validatorDeviceId: string
  readonly rollouts: ReadonlyArray<TassadarRolloutItem>
  readonly nowSec?: number | undefined
}): SignedNostrEvent => {
  const rolloutsDigestHex = computeTassadarRolloutsDigestHex(input.rollouts)
  const createdAt = Math.trunc(input.nowSec ?? 1_797_000_000)
  const content = JSON.stringify({
    schema: TASSADAR_W4_VALIDATOR_ATTEST_SCHEMA,
    lease_id: input.leaseId.trim(),
    parent_model_merkle_root: input.parentModelMerkleRoot.trim().toLowerCase(),
    worker_device_id: input.workerDeviceId.trim(),
    worker_pubkey: input.workerPubkey.trim().toLowerCase(),
    validator_account_id: input.validatorAccountId.trim(),
    validator_device_id: input.validatorDeviceId.trim(),
    rollouts_digest_sha256: rolloutsDigestHex
  })
  return signNostrEvent(
    {
      kind: TASSADAR_W4_VALIDATOR_ATTEST_KIND,
      created_at: createdAt,
      tags: [
        ["d", `w4-attest:${input.leaseId.trim()}`],
        ["p", input.workerPubkey.trim().toLowerCase(), "worker"],
        ["x", rolloutsDigestHex]
      ],
      content
    },
    input.validatorPrivateKeyHex
  )
}

const ValidatorAttestationPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    schema: Schema.String,
    lease_id: Schema.String,
    parent_model_merkle_root: Schema.String,
    worker_device_id: Schema.String,
    worker_pubkey: Schema.String,
    validator_account_id: Schema.String,
    validator_device_id: Schema.String,
    rollouts_digest_sha256: Schema.String
  })
)

export const verifyTassadarValidatorAttestation = (input: {
  readonly attestation: SignedNostrEvent
  readonly expectedValidatorPubkey: string
  readonly leaseId: string
  readonly parentModelMerkleRoot: string
  readonly workerDeviceId: string
  readonly workerPubkey: string
  readonly validatorAccountId: string
  readonly validatorDeviceId: string
  readonly rollouts: ReadonlyArray<TassadarRolloutItem>
}): { readonly ok: boolean; readonly reason?: string | undefined } => {
  const ev = input.attestation
  if (!ev || ev.kind !== TASSADAR_W4_VALIDATOR_ATTEST_KIND) {
    return { ok: false, reason: "invalid_validator_attestation_kind" }
  }
  const cleanPub = normalizeHex64(ev.pubkey)
  if (cleanPub === null || cleanPub !== input.expectedValidatorPubkey) {
    return { ok: false, reason: "validator_attestation_pubkey_mismatch" }
  }
  const sigCheck = verifyNostrEvent(ev)
  if (!sigCheck.ok) {
    return { ok: false, reason: `invalid_validator_attestation_signature:${sigCheck.reason ?? "bad_sig"}` }
  }
  const decoded = Schema.decodeUnknownOption(ValidatorAttestationPayloadSchema)(ev.content)
  if (decoded._tag === "None") {
    return { ok: false, reason: "malformed_validator_attestation_content" }
  }
  const payload = decoded.value
  if (payload.schema !== TASSADAR_W4_VALIDATOR_ATTEST_SCHEMA) {
    return { ok: false, reason: "validator_attestation_schema_mismatch" }
  }
  if (
    payload.lease_id !== input.leaseId ||
    payload.parent_model_merkle_root !== input.parentModelMerkleRoot ||
    payload.worker_device_id !== input.workerDeviceId ||
    payload.worker_pubkey !== input.workerPubkey ||
    payload.validator_account_id !== input.validatorAccountId ||
    payload.validator_device_id !== input.validatorDeviceId
  ) {
    return { ok: false, reason: "validator_attestation_binding_mismatch" }
  }
  const claimedDigest = normalizeHex64(payload.rollouts_digest_sha256)
  if (claimedDigest === null) {
    return { ok: false, reason: "validator_attestation_digest_malformed" }
  }
  const expectedDigest = computeTassadarRolloutsDigestHex(input.rollouts)
  if (!crypto.timingSafeEqual(Buffer.from(claimedDigest, "hex"), Buffer.from(expectedDigest, "hex"))) {
    return { ok: false, reason: "validator_attestation_rollouts_digest_mismatch" }
  }
  return { ok: true }
}

export const verifyTassadarValidatorEnvelope = (input: {
  readonly attestation: SignedNostrEvent
  readonly expectedValidatorAccountId: string
  readonly expectedValidatorDeviceId: string
  readonly expectedValidatorPubkey: string
  readonly lease: TassadarRolloutLease
}): {
  readonly ok: boolean
  readonly rolloutsDigestSha256?: string | undefined
  readonly reason?: string | undefined
} => {
  const ev = input.attestation
  if (!ev || ev.kind !== TASSADAR_W4_VALIDATOR_ATTEST_KIND) {
    return { ok: false, reason: "invalid_validator_attestation_kind" }
  }
  const cleanPub = normalizeHex64(ev.pubkey)
  if (cleanPub === null || cleanPub !== input.expectedValidatorPubkey) {
    return { ok: false, reason: "validator_attestation_pubkey_mismatch" }
  }
  const sigCheck = verifyNostrEvent(ev)
  if (!sigCheck.ok) {
    return { ok: false, reason: `invalid_validator_attestation_signature:${sigCheck.reason ?? "bad_sig"}` }
  }
  const decoded = Schema.decodeUnknownOption(ValidatorAttestationPayloadSchema)(ev.content)
  if (decoded._tag === "None") {
    return { ok: false, reason: "malformed_validator_attestation_content" }
  }
  const p = decoded.value
  const claimedDigest = normalizeHex64(p.rollouts_digest_sha256)
  if (p.schema !== TASSADAR_W4_VALIDATOR_ATTEST_SCHEMA || claimedDigest === null) {
    return { ok: false, reason: "validator_attestation_schema_mismatch" }
  }
  if (
    p.lease_id !== input.lease.leaseId ||
    p.parent_model_merkle_root !== input.lease.parentModelMerkleRoot ||
    p.worker_device_id !== input.lease.workerDeviceId ||
    p.worker_pubkey !== input.lease.workerPubkey ||
    p.validator_account_id !== input.expectedValidatorAccountId ||
    p.validator_device_id !== input.expectedValidatorDeviceId
  ) {
    return { ok: false, reason: "validator_attestation_binding_mismatch" }
  }
  return { ok: true, rolloutsDigestSha256: claimedDigest }
}

const FNV_OFFSET_64 = 0xcbf29ce484222325n
const FNV_PRIME_64 = 0x100000001b3n
const ROLL_BASE_64 = 0x9e3779b97f4a7c15n
const MASK_64 = 0xffffffffffffffffn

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
