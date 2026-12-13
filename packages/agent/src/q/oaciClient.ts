/**
 * Client-Side `OACI v1` / `PQ2` / `PQ3` Blind Inference Transport (`RFC-002`, `RFC-003` §6).
 *
 * Implements:
 *   - Canonical RFC 8785 JCS `RoutingAAD` builder & strict schema validation
 *   - Fail-closed pre-seal client policy gate (`min_tier`, mandatory Tier >= 2 HW-PSK,
 *     CNSA 2.0 `0x0202`, Orthogonal Multi-KEM `0x0301` (`X25519 + ML-KEM-1024 + HQC-256`),
 *     `OaciCryptoPolicy` family-ban / orthogonal floor, model/LoRA pinning, split-stage
 *     uniformity, and bounded anti-replay tracking)
 *   - Prompt body sealing with embedded `_oaci_bind` under `OA3E` (`0x0201` / `0x0202` / `0x0301`)
 *     + `OA3E_FLAG_HW_PSK` (`0x0004`), `OA3E_FLAG_HASH_SENDER_SIG` (`0x0008`),
 *     `OA3E_FLAG_OOB_PSK` (`0x0010`), and `OA3E_FLAG_PACED_STREAM` (`0x0020`)
 *   - Multi-algorithm `blind_usage` & `openagents.att.v2` signature verification matching
 *     `psionic/lib/oaci-sign.coax`: `0x00` (`P-256`), `0x01` (`SLH-DSA`), `0x02` (`SHRINCS`
 *     659B stateful + 4321B stateless), and `0x03` (`Hybrid P-256 + ML-DSA-87` 4691B),
 *     failing closed on classical / banned-family downgrade
 *   - `@blind` 3-hop PQ-Sphinx `/openagents/infer/1` SURB streaming (`psionic#1215`) via
 *     `openagents-host p2p infer-blind`, per-epoch return-token rotation, decoy chaff
 *     verification/discard, and SURB receipt verification.
 */

import { Data } from "effect"
import { computeAttBindingV2, type AttBindingV2Input } from "@openagentsinc/shared/att-verifier.ts"
import {
  MULTI_KEM_SUITE_MLKEM1024_HQC256, OA3E_FLAG_HASH_SENDER_SIG, OA3E_FLAG_HW_PSK,
  OA3E_FLAG_OOB_PSK, OA3E_FLAG_PACED_STREAM, OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_XCHACHA20, OA3E_SUITE_ORTHOGONAL_XCP, OACI_ATT_V2_CTX_BYTES,
  OACI_CELL_TYPE_DATA, OACI_CELL_TYPE_DECOY, OACI_CELL_TYPE_RECEIPT, OACI_ORTHO_XMH_PUB_BYTES,
  OACI_SIG_HASH_SHRINCS, OACI_SIG_HASH_SLHDSA_256S, OACI_SIG_HYBRID_P256_MLDSA87,
  OACI_SIG_P256_LEGACY, OACI_USAGE_CTX_BYTES,
  base64ToBytes, bytesToBase64, computeOaciBlindUsageDigest, constantTimeEqual,
  decodeOaciBlindReceiptFrame, deriveOaciBlindReturnToken, isValidOaciPadBucket,
  isValidP256PublicKey, oaciAdmitCryptoFamily, oaciAdmitReceiptSig, openOaciPacedResponseChunk,
  openOaciResponseChunk, randomBytes, sealOa3eHwPsk, unpadOaciChunk, verifyOaciDigest,
  zeroizeBytes, zeroizeOaciSubkeys,
  type Oa3eCryptoProvider, type Oa3eHashSenderSignature, type OaciCryptoPolicy,
  type OaciDerivedSubkeys, type OaciDigestVerifierKeys, type OaciSigAlgId
} from "@openagentsinc/shared/e2ee-v3.ts"
import { writeU64Be } from "@openagentsinc/shared/e2ee-v3-primitives.ts"
import { Sha256, bytesToHex, concatBytes, sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"

export const OACI_PROTOCOL_VERSION = "openagents.oaci.v1" as const
export const OACI_USAGE_SIGN_DOMAIN = "openagents.oaci.usage.v1" as const
export const OACI_REFUSAL_SIGN_DOMAIN = "openagents.oaci.refusal.v1" as const
export const OACI_DEFAULT_TTL_MS = 300_000 as const
export const OACI_DEFAULT_PAD_BUCKET_BYTES = 256 as const
export const OACI_DEFAULT_PACE_INTERVAL_MS = 50 as const

export {
  OACI_SIG_P256_LEGACY, OACI_SIG_HASH_SLHDSA_256S, OACI_SIG_HASH_SHRINCS, OACI_SIG_HYBRID_P256_MLDSA87,
  type OaciCryptoPolicy, type OaciDigestVerifierKeys, type OaciSigAlgId
}

// ---------------------------------------------------------------------------
// Normative Trust Ladder & Wire Types (RFC-002 §2, §5, §9 & RFC-003 §6)
// ---------------------------------------------------------------------------

export type OaciAtLevel = "open" | "hardened-os" | "measured-bare-metal" | "tee" | "tee-gpu" | "tee-cloud"

export const OACI_AT_LEVEL_RANK: Readonly<Record<OaciAtLevel, number>> = {
  open: 1, "hardened-os": 2, "measured-bare-metal": 3, tee: 4, "tee-gpu": 5, "tee-cloud": 6
}

export const isOaciAtLevel = (value: unknown): value is OaciAtLevel =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(OACI_AT_LEVEL_RANK, value)

export const oaciAtLevelRank = (level: OaciAtLevel): number => OACI_AT_LEVEL_RANK[level]

export const isOaciAtLevelSufficient = (verified: OaciAtLevel, minTier: OaciAtLevel): boolean =>
  oaciAtLevelRank(verified) >= oaciAtLevelRank(minTier)

export const requiresOaciHwPsk = (level: OaciAtLevel): boolean =>
  oaciAtLevelRank(level) >= OACI_AT_LEVEL_RANK["hardened-os"]

export type OaciSuiteId =
  | typeof OA3E_SUITE_MLKEM768_XCHACHA20
  | typeof OA3E_SUITE_MLKEM1024_XCHACHA20
  | typeof OA3E_SUITE_ORTHOGONAL_XCP

export interface OaciRoutingTraits {
  readonly tools: boolean
  readonly vision: boolean
  readonly reasoning: boolean
}

export type OaciCachePolicy = "memory_only" | "encrypted_l3" | "none"
export type OaciIsolationPolicy = "standard" | "single_tenant_batch"

export interface OaciRoutingCryptoPolicyWire {
  readonly require_orthogonal_pq: boolean
  readonly banned_family_mask: number
  readonly require_pq_receipt: boolean
}

export interface OaciRoutingAad {
  readonly v: typeof OACI_PROTOCOL_VERSION
  readonly request_id: string
  readonly session_id: string
  readonly min_tier: OaciAtLevel
  readonly model_merkle_root: string
  readonly lora_sha256: string | null
  readonly max_tokens: number
  readonly prompt_token_bound: number
  readonly traits: OaciRoutingTraits
  readonly cache_policy: OaciCachePolicy
  readonly isolation: OaciIsolationPolicy
  readonly pad_bucket_bytes: number
  readonly logit_audit_positions: ReadonlyArray<number>
  readonly zdr_required: boolean
  readonly issued_at_ms: number
  readonly expires_at_ms: number
  readonly crypto_policy?: OaciRoutingCryptoPolicyWire | undefined
}

export interface OaciInnerBind {
  readonly request_id: string
  readonly model_merkle_root: string
  readonly lora_sha256: string | null
  readonly max_tokens: number
  readonly cache_policy: OaciCachePolicy
}

export interface OaciSplitStageDescriptor {
  readonly endpointId: string
  readonly verifiedAtLevel: OaciAtLevel
}

export interface OaciEndpointDescriptor {
  readonly url: string
  readonly endpointId?: string | undefined
  readonly verifiedAtLevel: OaciAtLevel
  readonly oa3eKemPublicKey: Uint8Array
  readonly hwPskPublicKey?: Uint8Array | undefined
  readonly suiteId: OaciSuiteId
  readonly modelMerkleRoot: string
  readonly loraSha256: string | null
  readonly splitStages?: ReadonlyArray<OaciSplitStageDescriptor> | undefined
  readonly receiptVerifierKeys?: OaciDigestVerifierKeys | undefined
}

export interface OaciEncryptedUsagePayload {
  readonly finish_reason: string
  readonly stop_string?: string | null | undefined
  readonly prompt_tokens: number
  readonly completion_tokens: number
  readonly reasoning_tokens?: number | undefined
  readonly cached_tokens: number
  readonly logit_commit_payload?: string | null | undefined
}

export interface OaciBlindUsageReceipt {
  readonly request_id: string
  readonly routing_aad_sha256: string
  readonly at_level: OaciAtLevel
  readonly model_merkle_root: string
  readonly lora_sha256: string | null
  readonly prompt_tokens: number
  readonly completion_tokens: number
  readonly cached_tokens: number
  readonly finish_reason: string
  readonly chunk_count: number
  readonly frames_sha256: string
  readonly sealed_usage_sha256: string
  readonly logit_commit_sha256: string | null
  readonly issued_at_ms: number
}

export interface OaciBlindRefusalReceipt {
  readonly request_id: string
  readonly reason: string
  readonly routing_aad_sha256?: string | undefined
  readonly issued_at_ms?: number | undefined
}

export interface OaciReceiptVerifierConfig {
  readonly keys: OaciDigestVerifierKeys
  readonly defaultSigAlg?: OaciSigAlgId | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
}

export interface OaciBlindRouteConfig {
  readonly bridgeUrl: string
  readonly sessionSecret32?: Uint8Array | undefined
  readonly epoch?: bigint | number | undefined
  readonly turnIndex?: bigint | number | undefined
  readonly paceIntervalMs?: number | undefined
}

// ---------------------------------------------------------------------------
// Typed Fail-Closed Errors
// ---------------------------------------------------------------------------

export type OaciPolicyErrorCode =
  | "REFUSE_TIER_MISMATCH"
  | "REFUSE_SPLIT_STAGE_DOWNGRADE"
  | "REFUSE_MISSING_HW_PSK"
  | "REFUSE_INVALID_HW_PSK"
  | "REFUSE_SUITE_DOWNGRADE"
  | "REFUSE_BANNED_CRYPTO_FAMILY"
  | "REFUSE_MODEL_MISMATCH"
  | "REFUSE_LORA_MISMATCH"
  | "REFUSE_INVALID_ROUTING_AAD"
  | "REFUSE_REPLAY_DETECTED"

export class OaciPolicyError extends Data.TaggedError("OaciPolicyError")<{
  readonly code: OaciPolicyErrorCode
  readonly message: string
}> {
  constructor(code: OaciPolicyErrorCode, message: string) {
    super({ code, message })
  }
}

export class OaciBlindRefusalError extends Data.TaggedError("OaciBlindRefusalError")<{
  readonly code: string
  readonly status: number
  readonly requestId: string
  readonly refusal?: OaciBlindRefusalReceipt | undefined
  readonly signatureVerified: boolean
  readonly message: string
}> {
  constructor(input: {
    readonly code: string
    readonly status?: number | undefined
    readonly requestId: string
    readonly refusal?: OaciBlindRefusalReceipt | undefined
    readonly signatureVerified?: boolean | undefined
    readonly message?: string | undefined
  }) {
    super({
      code: input.code,
      status: input.status ?? 400,
      requestId: input.requestId,
      refusal: input.refusal,
      signatureVerified: input.signatureVerified ?? false,
      message: input.message ?? `OACI blind refusal (${input.code}) for request ${input.requestId}`
    })
  }
}

export type OaciStreamVerificationErrorCode =
  | "HTTP_ERROR"
  | "MALFORMED_STREAM_EVENT"
  | "CHUNK_SEQUENCE_MISMATCH"
  | "CHUNK_DECRYPT_FAILED"
  | "CHUNK_UNPAD_FAILED"
  | "DECOY_AUTHENTICATION_FAILED"
  | "MISSING_TERMINAL_USAGE"
  | "DUPLICATE_TERMINAL_USAGE"
  | "MISSING_BLIND_USAGE_RECEIPT"
  | "RECEIPT_BINDING_MISMATCH"
  | "FRAMES_SHA256_MISMATCH"
  | "SEALED_USAGE_SHA256_MISMATCH"
  | "USAGE_CONSISTENCY_MISMATCH"
  | "LOGIT_COMMIT_MISMATCH"
  | "RECEIPT_SIGNATURE_DOWNGRADE"
  | "RECEIPT_SIGNATURE_INVALID"

export class OaciStreamVerificationError extends Data.TaggedError("OaciStreamVerificationError")<{
  readonly code: OaciStreamVerificationErrorCode
  readonly message: string
  readonly status?: number | undefined
}> {
  constructor(code: OaciStreamVerificationErrorCode, message: string, status?: number | undefined) {
    super({ code, message, status })
  }
}

// ---------------------------------------------------------------------------
// Canonical RFC 8785 JCS Serialization & RoutingAAD Builder
// ---------------------------------------------------------------------------

const HEX64_RE = /^[0-9a-f]{64}$/
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true })

const compareUtf16CodeUnits = (a: string, b: string): number => {
  const minLen = Math.min(a.length, b.length)
  for (let i = 0; i < minLen; i++) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i)
    if (diff !== 0) return diff
  }
  return a.length - b.length
}

export const canonicalizeOaciJcs = (value: unknown): string => {
  if (value === null) return "null"
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RangeError("JCS cannot serialize non-finite numbers")
    return Object.is(value, -0) ? "0" : JSON.stringify(value)
  }
  if (typeof value === "string") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalizeOaciJcs(item)).join(",")}]`
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort(compareUtf16CodeUnits)
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeOaciJcs(rec[k])}`).join(",")}}`
  }
  throw new TypeError(`Unsupported JCS value type: ${typeof value}`)
}

export const generateOaciRequestId = (nowMs: number = Date.now()): string => {
  const bytes = randomBytes(16), ts = BigInt(Math.max(0, Math.floor(nowMs)))
  for (let i = 0; i < 6; i++) bytes[i] = Number((ts >> BigInt((5 - i) * 8)) & 0xffn)
  bytes[6] = (bytes[6]! & 0x0f) | 0x70
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytesToHex(bytes)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export interface BuildOaciRoutingAadInput {
  readonly requestId?: string | undefined
  readonly sessionId?: string | undefined
  readonly minTier: OaciAtLevel
  readonly modelMerkleRoot: string
  readonly loraSha256?: string | null | undefined
  readonly maxTokens: number
  readonly promptTokenBound: number
  readonly traits?: Partial<OaciRoutingTraits> | undefined
  readonly cachePolicy?: OaciCachePolicy | undefined
  readonly isolation?: OaciIsolationPolicy | undefined
  readonly padBucketBytes?: number | undefined
  readonly logitAuditPositions?: ReadonlyArray<number> | undefined
  readonly zdrRequired?: boolean | undefined
  readonly issuedAtMs?: number | undefined
  readonly expiresAtMs?: number | undefined
  readonly ttlMs?: number | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
}

export interface BuiltOaciRoutingAad {
  readonly routingAad: OaciRoutingAad
  readonly canonicalJcs: string
  readonly aadBytes: Uint8Array
  readonly routingAadSha256: string
}

export const validateOaciRoutingAad = (aad: OaciRoutingAad): void => {
  if (aad.v !== OACI_PROTOCOL_VERSION) throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid OACI version: ${String(aad.v)}`)
  const ridBytes = utf8Encode(aad.request_id)
  if (ridBytes.length === 0 || ridBytes.length > 128) throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "request_id must be 1..128 UTF-8 bytes")
  if (!HEX64_RE.test(aad.session_id)) throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "session_id must be 64 lowercase hex chars")
  if (!isOaciAtLevel(aad.min_tier)) throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid min_tier: ${String(aad.min_tier)}`)
  if (!HEX64_RE.test(aad.model_merkle_root)) throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "model_merkle_root must be 64 lowercase hex chars")
  if (aad.lora_sha256 !== null && !HEX64_RE.test(aad.lora_sha256)) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "lora_sha256 must be null or 64 lowercase hex chars")
  }
  if (!Number.isInteger(aad.max_tokens) || aad.max_tokens <= 0) throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "max_tokens must be positive")
  if (!Number.isInteger(aad.prompt_token_bound) || aad.prompt_token_bound <= 0) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "prompt_token_bound must be positive")
  }
  if (aad.cache_policy !== "memory_only" && aad.cache_policy !== "encrypted_l3" && aad.cache_policy !== "none") {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid cache_policy: ${String(aad.cache_policy)}`)
  }
  if (aad.isolation !== "standard" && aad.isolation !== "single_tenant_batch") {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid isolation: ${String(aad.isolation)}`)
  }
  if (!isValidOaciPadBucket(aad.pad_bucket_bytes)) throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid pad_bucket_bytes: ${aad.pad_bucket_bytes}`)
  let prevPos = -1
  for (const pos of aad.logit_audit_positions) {
    if (!Number.isInteger(pos) || pos < 0 || pos >= aad.max_tokens || pos <= prevPos) {
      throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid logit_audit_positions entry ${pos}`)
    }
    prevPos = pos
  }
  if (!Number.isSafeInteger(aad.issued_at_ms) || !Number.isSafeInteger(aad.expires_at_ms) || aad.issued_at_ms <= 0 || aad.expires_at_ms <= aad.issued_at_ms) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "Invalid issued_at_ms / expires_at_ms")
  }
  if (aad.crypto_policy !== undefined) {
    if (
      typeof aad.crypto_policy.require_orthogonal_pq !== "boolean" ||
      typeof aad.crypto_policy.require_pq_receipt !== "boolean" ||
      !Number.isInteger(aad.crypto_policy.banned_family_mask) ||
      aad.crypto_policy.banned_family_mask < 0 ||
      (aad.crypto_policy.banned_family_mask & ~0x1f) !== 0
    ) {
      throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "Invalid crypto_policy in RoutingAAD")
    }
  }
}

export const buildOaciRoutingAad = (input: BuildOaciRoutingAadInput): BuiltOaciRoutingAad => {
  const issuedAtMs = input.issuedAtMs ?? Date.now()
  const expiresAtMs = input.expiresAtMs ?? issuedAtMs + (input.ttlMs ?? OACI_DEFAULT_TTL_MS)
  const routingAad: OaciRoutingAad = {
    v: OACI_PROTOCOL_VERSION,
    request_id: input.requestId ?? generateOaciRequestId(issuedAtMs),
    session_id: (input.sessionId ?? bytesToHex(randomBytes(32))).toLowerCase(),
    min_tier: input.minTier,
    model_merkle_root: input.modelMerkleRoot.toLowerCase(),
    lora_sha256: input.loraSha256 === undefined || input.loraSha256 === null ? null : input.loraSha256.toLowerCase(),
    max_tokens: input.maxTokens,
    prompt_token_bound: input.promptTokenBound,
    traits: {
      tools: input.traits?.tools ?? false,
      vision: input.traits?.vision ?? false,
      reasoning: input.traits?.reasoning ?? false
    },
    cache_policy: input.cachePolicy ?? "memory_only",
    isolation: input.isolation ?? "standard",
    pad_bucket_bytes: input.padBucketBytes ?? OACI_DEFAULT_PAD_BUCKET_BYTES,
    logit_audit_positions: [...(input.logitAuditPositions ?? [])].sort((a, b) => a - b),
    zdr_required: input.zdrRequired ?? true,
    issued_at_ms: issuedAtMs,
    expires_at_ms: expiresAtMs,
    ...(input.cryptoPolicy !== undefined
      ? {
          crypto_policy: {
            require_orthogonal_pq: input.cryptoPolicy.requireOrthogonalPq ?? false,
            banned_family_mask: (input.cryptoPolicy.bannedFamilyMask ?? 0) >>> 0,
            require_pq_receipt: input.cryptoPolicy.requirePqReceipt ?? false
          }
        }
      : {})
  }
  validateOaciRoutingAad(routingAad)
  const canonicalJcs = canonicalizeOaciJcs(routingAad), aadBytes = utf8Encode(canonicalJcs)
  return { routingAad, canonicalJcs, aadBytes, routingAadSha256: sha256Hex(aadBytes) }
}

export const buildOaciUsageSigningTranscript = (receipt: OaciBlindUsageReceipt): Uint8Array => {
  const jcsBytes = utf8Encode(canonicalizeOaciJcs(receipt))
  return concatBytes(utf8Encode(OACI_USAGE_SIGN_DOMAIN), writeU64Be(jcsBytes.length), jcsBytes)
}

export const buildOaciRefusalSigningTranscript = (refusal: OaciBlindRefusalReceipt): Uint8Array => {
  const jcsBytes = utf8Encode(canonicalizeOaciJcs(refusal))
  return concatBytes(utf8Encode(OACI_REFUSAL_SIGN_DOMAIN), writeU64Be(jcsBytes.length), jcsBytes)
}

export const parseOaciSigAlgId = (value: unknown): OaciSigAlgId | null => {
  if (
    value === OACI_SIG_P256_LEGACY || value === OACI_SIG_HASH_SLHDSA_256S ||
    value === OACI_SIG_HASH_SHRINCS || value === OACI_SIG_HYBRID_P256_MLDSA87
  ) {
    return value
  }
  if (typeof value === "string") {
    const clean = value.trim().toLowerCase()
    if (clean === "p256" || clean === "ecdsa-p256" || clean === "0x00") return OACI_SIG_P256_LEGACY
    if (clean === "slh-dsa" || clean === "slhdsa" || clean === "0x01") return OACI_SIG_HASH_SLHDSA_256S
    if (clean === "shrincs" || clean === "0x02") return OACI_SIG_HASH_SHRINCS
    if (clean === "hybrid-p256-mldsa87" || clean === "p256-mldsa87" || clean === "0x03") return OACI_SIG_HYBRID_P256_MLDSA87
  }
  return null
}

export const verifyOaciAttestationBindingSignature = (input: {
  readonly binding: AttBindingV2Input
  readonly atLevel: OaciAtLevel
  readonly sigAlg: OaciSigAlgId
  readonly signature: Uint8Array
  readonly keys: OaciDigestVerifierKeys
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
}): boolean => {
  if (!oaciAdmitReceiptSig(oaciAtLevelRank(input.atLevel), input.cryptoPolicy?.requirePqReceipt ?? false, input.cryptoPolicy?.bannedFamilyMask ?? 0, input.sigAlg)) {
    return false
  }
  const digest32 = computeAttBindingV2(input.binding)
  if (!digest32) return false
  return verifyOaciDigest(digest32, OACI_ATT_V2_CTX_BYTES, input.sigAlg, input.signature, input.keys)
}

// ---------------------------------------------------------------------------
// Pre-Seal Fail-Closed Client Policy Gate (RFC-002 §2.1, §4.1–§4.2 & RFC-003 §6.1)
// ---------------------------------------------------------------------------

export interface OaciClientPolicyCheckInput {
  readonly endpoint: OaciEndpointDescriptor
  readonly routingAad: OaciRoutingAad
  readonly requireCnsa?: boolean | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
  readonly hasOobPsk?: boolean | undefined
  readonly hasHashSenderSig?: boolean | undefined
  readonly pacedStream?: boolean | undefined
  readonly seenRequestIds?: ReadonlySet<string> | undefined
}

const resolveMergedCryptoPolicy = (aad: OaciRoutingAad, explicit?: OaciCryptoPolicy): OaciCryptoPolicy => ({
  requireOrthogonalPq: (explicit?.requireOrthogonalPq ?? false) || (aad.crypto_policy?.require_orthogonal_pq ?? false),
  bannedFamilyMask: ((explicit?.bannedFamilyMask ?? 0) | (aad.crypto_policy?.banned_family_mask ?? 0)) >>> 0,
  requirePqReceipt: (explicit?.requirePqReceipt ?? false) || (aad.crypto_policy?.require_pq_receipt ?? false)
})

export const assertOaciClientPolicy = (input: OaciClientPolicyCheckInput): void => {
  const { endpoint, routingAad } = input
  validateOaciRoutingAad(routingAad)

  if (input.seenRequestIds?.has(routingAad.request_id)) {
    throw new OaciPolicyError("REFUSE_REPLAY_DETECTED", `Duplicate OACI request_id rejected: ${routingAad.request_id}`)
  }
  if (!isOaciAtLevelSufficient(endpoint.verifiedAtLevel, routingAad.min_tier)) {
    throw new OaciPolicyError("REFUSE_TIER_MISMATCH", `Endpoint AtLevel=${endpoint.verifiedAtLevel} is below min_tier=${routingAad.min_tier}`)
  }
  if (endpoint.splitStages) {
    for (const stage of endpoint.splitStages) {
      if (!isOaciAtLevelSufficient(stage.verifiedAtLevel, routingAad.min_tier)) {
        throw new OaciPolicyError("REFUSE_SPLIT_STAGE_DOWNGRADE", `Split stage ${stage.endpointId} AtLevel=${stage.verifiedAtLevel} < ${routingAad.min_tier}`)
      }
    }
  }
  if (
    endpoint.suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
    endpoint.suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20 &&
    endpoint.suiteId !== OA3E_SUITE_ORTHOGONAL_XCP
  ) {
    throw new OaciPolicyError("REFUSE_SUITE_DOWNGRADE", `Unsupported OACI OA3E suite: 0x${Number(endpoint.suiteId).toString(16)}`)
  }
  const expectedPkBytes =
    endpoint.suiteId === OA3E_SUITE_ORTHOGONAL_XCP
      ? OACI_ORTHO_XMH_PUB_BYTES
      : endpoint.suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20
        ? 1600
        : 1216
  if (endpoint.oa3eKemPublicKey.length !== expectedPkBytes) {
    throw new OaciPolicyError("REFUSE_SUITE_DOWNGRADE", `Endpoint oa3eKemPublicKey length ${endpoint.oa3eKemPublicKey.length} != ${expectedPkBytes}`)
  }
  if (input.requireCnsa && endpoint.suiteId < OA3E_SUITE_MLKEM1024_XCHACHA20) {
    throw new OaciPolicyError("REFUSE_SUITE_DOWNGRADE", `CNSA 2.0 mode requires OA3E suite >= 0x0202`)
  }

  const hasHwPsk = endpoint.hwPskPublicKey !== undefined && endpoint.hwPskPublicKey.length > 0
  if (requiresOaciHwPsk(endpoint.verifiedAtLevel) && !hasHwPsk) {
    throw new OaciPolicyError("REFUSE_MISSING_HW_PSK", `Endpoint AtLevel=${endpoint.verifiedAtLevel} requires 65-byte P-256 hwPskPublicKey`)
  }
  if (hasHwPsk && !isValidP256PublicKey(endpoint.hwPskPublicKey!)) {
    throw new OaciPolicyError("REFUSE_INVALID_HW_PSK", "Endpoint hwPskPublicKey is not a valid 65-byte SEC1 P-256 point")
  }

  const mergedPolicy = resolveMergedCryptoPolicy(routingAad, input.cryptoPolicy)
  if (mergedPolicy.requireOrthogonalPq && endpoint.suiteId !== OA3E_SUITE_ORTHOGONAL_XCP) {
    throw new OaciPolicyError("REFUSE_SUITE_DOWNGRADE", `requireOrthogonalPq requires suite 0x0301`)
  }
  const flags =
    (hasHwPsk ? OA3E_FLAG_HW_PSK : 0) |
    (input.hasOobPsk ? OA3E_FLAG_OOB_PSK : 0) |
    (input.hasHashSenderSig ? OA3E_FLAG_HASH_SENDER_SIG : 0) |
    (input.pacedStream ? OA3E_FLAG_PACED_STREAM : 0)
  const mkSuiteId = endpoint.suiteId === OA3E_SUITE_ORTHOGONAL_XCP ? MULTI_KEM_SUITE_MLKEM1024_HQC256 : 0
  if (!oaciAdmitCryptoFamily(oaciAtLevelRank(endpoint.verifiedAtLevel), endpoint.suiteId, mkSuiteId, flags, mergedPolicy)) {
    throw new OaciPolicyError("REFUSE_BANNED_CRYPTO_FAMILY", `Endpoint suite 0x${endpoint.suiteId.toString(16)} rejected by OaciCryptoPolicy`)
  }
  if (endpoint.modelMerkleRoot.toLowerCase() !== routingAad.model_merkle_root) {
    throw new OaciPolicyError("REFUSE_MODEL_MISMATCH", `Endpoint model_merkle_root=${endpoint.modelMerkleRoot} != ${routingAad.model_merkle_root}`)
  }
  const epLora = endpoint.loraSha256 === null ? null : endpoint.loraSha256.toLowerCase()
  if (epLora !== routingAad.lora_sha256) {
    throw new OaciPolicyError("REFUSE_LORA_MISMATCH", `Endpoint lora_sha256=${String(epLora)} != ${String(routingAad.lora_sha256)}`)
  }
}

// ---------------------------------------------------------------------------
// Request Sealing & Response Streaming Client
// ---------------------------------------------------------------------------

export interface SealOaciRequestInput {
  readonly endpoint: OaciEndpointDescriptor
  readonly routingAadInput: BuildOaciRoutingAadInput
  readonly promptBody: Readonly<Record<string, unknown>>
  readonly requireCnsa?: boolean | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
  readonly oobPsk32?: Uint8Array | undefined
  readonly pacedStream?: boolean | undefined
  readonly signHashSender?: ((sigDigest32: Uint8Array) => Oa3eHashSenderSignature) | undefined
  readonly seenRequestIds?: ReadonlySet<string> | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
  readonly ephemeralKemSeed64?: Uint8Array | undefined
  readonly ephemeralOrthoRand112?: Uint8Array | undefined
  readonly ephemeralP256SecretKey?: Uint8Array | undefined
}

export interface SealedOaciRequest {
  readonly routingAad: OaciRoutingAad
  readonly canonicalJcs: string
  readonly routingAadSha256: string
  readonly envelope: Uint8Array
  readonly envelopeB64: string
  readonly usedHwPsk: boolean
  readonly usedOobPsk: boolean
  readonly pacedStream: boolean
  readonly subkeys: OaciDerivedSubkeys
  readonly dispose: () => void
}

export const sealOaciInferenceRequest = (input: SealOaciRequestInput): SealedOaciRequest => {
  const built = buildOaciRoutingAad(input.routingAadInput)
  const hasOobPsk = input.oobPsk32 !== undefined, pacedStream = Boolean(input.pacedStream)
  assertOaciClientPolicy({
    endpoint: input.endpoint, routingAad: built.routingAad, requireCnsa: input.requireCnsa,
    cryptoPolicy: input.cryptoPolicy, hasOobPsk, hasHashSenderSig: input.signHashSender !== undefined,
    pacedStream, seenRequestIds: input.seenRequestIds
  })
  const oaciBind: OaciInnerBind = {
    request_id: built.routingAad.request_id, model_merkle_root: built.routingAad.model_merkle_root,
    lora_sha256: built.routingAad.lora_sha256, max_tokens: built.routingAad.max_tokens, cache_policy: built.routingAad.cache_policy
  }
  const plaintext = utf8Encode(JSON.stringify({ ...input.promptBody, _oaci_bind: oaciBind }))
  const useHwPsk = input.endpoint.hwPskPublicKey !== undefined && input.endpoint.hwPskPublicKey.length > 0
  const sealed = sealOa3eHwPsk(plaintext, {
    suiteId: input.endpoint.suiteId, epochId: 1n, chunkSize: 4096, aad: built.aadBytes,
    recipientPublicKey: input.endpoint.oa3eKemPublicKey, hwPskPublicKey: useHwPsk ? input.endpoint.hwPskPublicKey : undefined,
    useHwPsk, oobPsk32: input.oobPsk32, pacedStream, signHashSender: input.signHashSender,
    ephemeralKemSeed64: input.ephemeralKemSeed64, ephemeralOrthoRand112: input.ephemeralOrthoRand112,
    ephemeralP256SecretKey: input.ephemeralP256SecretKey, provider: input.provider
  })
  zeroizeBytes(plaintext)
  zeroizeBytes(sealed.subkeys.kReq)
  return {
    routingAad: built.routingAad, canonicalJcs: built.canonicalJcs, routingAadSha256: built.routingAadSha256,
    envelope: sealed.envelope, envelopeB64: bytesToBase64(sealed.envelope),
    usedHwPsk: useHwPsk, usedOobPsk: hasOobPsk, pacedStream, subkeys: sealed.subkeys,
    dispose: () => zeroizeOaciSubkeys(sealed.subkeys)
  }
}

export interface OaciStreamChunkEvent {
  readonly index: number
  readonly bytes: Uint8Array
  readonly text: string
}

export type OaciReceiptSignatureVerifier = (input: {
  readonly transcript: Uint8Array
  readonly signature: Uint8Array | null
  readonly receipt: OaciBlindUsageReceipt
  readonly sigAlg?: OaciSigAlgId | undefined
}) => boolean | Promise<boolean>

export type OaciRefusalSignatureVerifier = (input: {
  readonly transcript: Uint8Array
  readonly signature: Uint8Array | null
  readonly refusal: OaciBlindRefusalReceipt
}) => boolean | Promise<boolean>

export interface OaciBlindInferenceRequest {
  readonly endpoint: OaciEndpointDescriptor
  readonly routingAadInput: BuildOaciRoutingAadInput
  readonly promptBody: Readonly<Record<string, unknown>>
  readonly requireCnsa?: boolean | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
  readonly oobPsk32?: Uint8Array | undefined
  readonly pacedStream?: boolean | undefined
  readonly signHashSender?: ((sigDigest32: Uint8Array) => Oa3eHashSenderSignature) | undefined
  readonly blindRoute?: OaciBlindRouteConfig | undefined
  readonly onChunk?: ((chunk: OaciStreamChunkEvent) => void | Promise<void>) | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly signal?: AbortSignal | undefined
  readonly receiptVerifier?: OaciReceiptVerifierConfig | undefined
  readonly verifyReceiptSignature?: OaciReceiptSignatureVerifier | undefined
  readonly verifyRefusalSignature?: OaciRefusalSignatureVerifier | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
}

export interface OaciBlindInferenceResult {
  readonly requestId: string
  readonly routingAad: OaciRoutingAad
  readonly routingAadSha256: string
  readonly usedHwPsk: boolean
  readonly usedBlindRoute: boolean
  readonly decoysDiscarded: number
  readonly returnTokenHex?: string | undefined
  readonly chunks: ReadonlyArray<OaciStreamChunkEvent>
  readonly text: string
  readonly encryptedUsage: OaciEncryptedUsagePayload
  readonly blindUsage: OaciBlindUsageReceipt
  readonly logitCommitBytes: Uint8Array | null
  readonly receiptSignatureVerified: boolean
  readonly receiptSigAlg?: OaciSigAlgId | undefined
}

const constantTimeHexEqual = (a: string, b: string): boolean =>
  a.length === b.length && constantTimeEqual(utf8Encode(a.toLowerCase()), utf8Encode(b.toLowerCase()))

const parseSseOrNdjsonLine = (line: string): Record<string, unknown> | null => {
  const clean = line.trim()
  if (
    clean.length === 0 ||
    clean.startsWith(":") ||
    clean.startsWith("event:") ||
    clean.startsWith("id:") ||
    clean.startsWith("retry:")
  ) {
    return null
  }
  const payload = clean.startsWith("data:") ? clean.slice(5).trim() : clean
  if (payload === "[DONE]" || payload.length === 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new OaciStreamVerificationError("MALFORMED_STREAM_EVENT", "Failed to parse OACI stream event JSON")
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new OaciStreamVerificationError("MALFORMED_STREAM_EVENT", "OACI stream event must be a JSON object")
  }
  return parsed as Record<string, unknown>
}

export const parseOaciStreamEvents = async function* (response: Response): AsyncGenerator<Record<string, unknown>> {
  const body = response.body
  if (!body) {
    for (const line of (await response.text()).split(/\r?\n/)) {
      const ev = parseSseOrNdjsonLine(line)
      if (ev) yield ev
    }
    return
  }
  const reader = body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true })
  let buffer = ""
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        const ev = parseSseOrNdjsonLine(line)
        if (ev) yield ev
      }
    }
    buffer += decoder.decode()
    const trailing = parseSseOrNdjsonLine(buffer)
    if (trailing) yield trailing
  } finally {
    reader.releaseLock()
  }
}

const handleRefusalObject = async (
  raw: Record<string, unknown>, requestId: string, status: number, verifyRefusalSignature?: OaciRefusalSignatureVerifier
): Promise<never> => {
  const nested =
    typeof raw["blind_refusal"] === "object" && raw["blind_refusal"] !== null
      ? (raw["blind_refusal"] as Record<string, unknown>)
      : typeof raw["refusal"] === "object" && raw["refusal"] !== null
        ? (raw["refusal"] as Record<string, unknown>)
        : raw
  const reason = typeof nested["reason"] === "string" && nested["reason"].length > 0 ? nested["reason"] : "content_unsupported"
  const refusalReceipt: OaciBlindRefusalReceipt = {
    request_id: typeof nested["request_id"] === "string" ? nested["request_id"] : requestId,
    reason,
    ...(typeof nested["routing_aad_sha256"] === "string" ? { routing_aad_sha256: nested["routing_aad_sha256"] } : {}),
    ...(typeof nested["issued_at_ms"] === "number" ? { issued_at_ms: nested["issued_at_ms"] } : {})
  }
  const sigB64 = typeof raw["signature_b64"] === "string" ? raw["signature_b64"] : typeof nested["signature_b64"] === "string" ? nested["signature_b64"] : undefined
  let signatureVerified = false
  if (verifyRefusalSignature) {
    signatureVerified = Boolean(
      await verifyRefusalSignature({
        transcript: buildOaciRefusalSigningTranscript(refusalReceipt),
        signature: sigB64 ? base64ToBytes(sigB64) : null,
        refusal: refusalReceipt
      })
    )
    if (!signatureVerified) {
      throw new OaciStreamVerificationError("RECEIPT_SIGNATURE_INVALID", `OACI blind_refusal signature verification failed for ${requestId}`)
    }
  }
  throw new OaciBlindRefusalError({ code: reason, status, requestId: refusalReceipt.request_id, refusal: refusalReceipt, signatureVerified })
}

const decodeRawResponseFrame = (event: Record<string, unknown>, nRespPrefix16: Uint8Array, k: number): Uint8Array => {
  if (typeof event["frame_b64"] === "string" && event["frame_b64"].length > 0) return base64ToBytes(event["frame_b64"])
  if (typeof event["ct_b64"] === "string" && event["ct_b64"].length > 0) {
    return concatBytes(nRespPrefix16, writeU64Be(k), base64ToBytes(event["ct_b64"]))
  }
  throw new OaciStreamVerificationError("MALFORMED_STREAM_EVENT", `OACI response chunk k=${k} missing frame_b64`)
}

export const streamOaciBlindInference = async (
  request: OaciBlindInferenceRequest, seenRequestIds?: Set<string>
): Promise<OaciBlindInferenceResult> => {
  const usedBlindRoute = request.blindRoute !== undefined
  const sealed = sealOaciInferenceRequest({
    endpoint: request.endpoint, routingAadInput: request.routingAadInput, promptBody: request.promptBody,
    requireCnsa: request.requireCnsa, cryptoPolicy: request.cryptoPolicy, oobPsk32: request.oobPsk32,
    pacedStream: Boolean(request.pacedStream) || usedBlindRoute, signHashSender: request.signHashSender,
    seenRequestIds, provider: request.provider
  })
  if (seenRequestIds) {
    if (seenRequestIds.size >= 4096) {
      const oldest = seenRequestIds.values().next().value
      if (oldest !== undefined) seenRequestIds.delete(oldest)
    }
    seenRequestIds.add(sealed.routingAad.request_id)
  }

  const fetchFn = request.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== "function") {
    sealed.dispose()
    throw new Error("OACI client requires a fetch implementation")
  }

  let returnTokenHex: string | undefined
  if (usedBlindRoute) {
    const sessSecret = request.blindRoute!.sessionSecret32 ?? randomBytes(32)
    try {
      const tok = deriveOaciBlindReturnToken(sessSecret, request.blindRoute!.epoch ?? 1n, request.blindRoute!.turnIndex ?? 0n)
      returnTokenHex = bytesToHex(tok)
      zeroizeBytes(tok)
    } finally {
      if (!request.blindRoute!.sessionSecret32) zeroizeBytes(sessSecret)
    }
  }

  const targetUrl = usedBlindRoute ? request.blindRoute!.bridgeUrl : request.endpoint.url
  const wireBody = usedBlindRoute
    ? {
        routing_aad: sealed.routingAad, routing_aad_jcs: sealed.canonicalJcs, oa3e_envelope_b64: sealed.envelopeB64,
        return_token_hex: returnTokenHex, pace_interval_ms: request.blindRoute!.paceIntervalMs ?? OACI_DEFAULT_PACE_INTERVAL_MS
      }
    : { routing_aad: sealed.routingAad, routing_aad_jcs: sealed.canonicalJcs, oa3e_envelope_b64: sealed.envelopeB64 }

  try {
    const response = await fetchFn(targetUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream, application/x-ndjson, application/json",
        "x-oaci-version": OACI_PROTOCOL_VERSION,
        "x-oaci-request-id": sealed.routingAad.request_id,
        ...(usedBlindRoute ? { "x-oaci-blind-route": "pq-sphinx-v1" } : {}),
        ...request.headers
      },
      body: JSON.stringify(wireBody),
      ...(request.signal ? { signal: request.signal } : {})
    })

    if (!response.ok) {
      const rawText = await response.text()
      let parsedErr: Record<string, unknown> | null = null
      try {
        const cand = JSON.parse(rawText)
        if (typeof cand === "object" && cand !== null && !Array.isArray(cand)) parsedErr = cand as Record<string, unknown>
      } catch {
        parsedErr = null
      }
      if (parsedErr && (parsedErr["type"] === "blind_refusal" || parsedErr["blind_refusal"] !== undefined || parsedErr["reason"] === "content_unsupported")) {
        await handleRefusalObject(parsedErr, sealed.routingAad.request_id, response.status, request.verifyRefusalSignature)
      }
      const errCode = typeof parsedErr?.["error"] === "string" ? parsedErr["error"] : typeof parsedErr?.["code"] === "string" ? parsedErr["code"] : `http_${response.status}`
      throw new OaciStreamVerificationError("HTTP_ERROR", `OACI endpoint rejected request (${response.status} ${errCode})`, response.status)
    }

    const framesHasher = new Sha256(), chunks: Array<OaciStreamChunkEvent> = []
    let expectedK = 0, decoysDiscarded = 0
    let encryptedUsage: OaciEncryptedUsagePayload | null = null, computedSealedUsageSha256: string | null = null
    let blindUsage: OaciBlindUsageReceipt | null = null, blindUsageSigB64: string | undefined
    let blindUsageSigAlgRaw: unknown, blindReceiptFrameB64: string | undefined
    let ir7CommitSha256: string | null = null

    for await (const event of parseOaciStreamEvents(response)) {
      const evType = typeof event["type"] === "string" ? event["type"] : ""
      if (evType === "blind_refusal" || event["blind_refusal"] !== undefined) {
        await handleRefusalObject(event, sealed.routingAad.request_id, 400, request.verifyRefusalSignature)
      }

      if (evType === "ir7_commit") {
        const cand = event["logit_commit_sha256"] ?? event["ir7_commit_sha256"] ?? event["root_sha256"]
        if (typeof cand === "string" && HEX64_RE.test(cand.toLowerCase())) {
          ir7CommitSha256 = cand.toLowerCase()
        } else {
          throw new OaciStreamVerificationError("LOGIT_COMMIT_MISMATCH", "Malformed ir7_commit SSE frame")
        }
        continue
      }

      if (evType === "decoy" || event["cell_type"] === OACI_CELL_TYPE_DECOY) {
        if (typeof event["frame_b64"] === "string" && event["frame_b64"].length > 0) {
          const decoyIdx = typeof event["pace_idx"] === "number" ? event["pace_idx"] : typeof event["k"] === "number" ? event["k"] : expectedK
          try {
            openOaciPacedResponseChunk({
              kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
              requestId: sealed.routingAad.request_id, chunkIndex: decoyIdx, isFinal: false,
              cellType: OACI_CELL_TYPE_DECOY, bucket: sealed.routingAad.pad_bucket_bytes,
              frame: base64ToBytes(event["frame_b64"])
            })
          } catch (err) {
            throw new OaciStreamVerificationError("DECOY_AUTHENTICATION_FAILED", `Failed to authenticate OACI decoy cell: ${err instanceof Error ? err.message : String(err)}`)
          }
        } else if (event["surb_authenticated"] !== true) {
          throw new OaciStreamVerificationError("DECOY_AUTHENTICATION_FAILED", "Unauthenticated decoy event rejected")
        }
        decoysDiscarded += 1
        continue
      }

      if (evType === "blind_usage" || event["cell_type"] === OACI_CELL_TYPE_RECEIPT) {
        let resolvedEvent = event
        if (typeof event["sealed_receipt_frame_b64"] === "string") {
          const receiptIdx = typeof event["k"] === "number" ? event["k"] : expectedK + 1
          let unpaddedReceipt: Uint8Array
          try {
            unpaddedReceipt = openOaciPacedResponseChunk({
              kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
              requestId: sealed.routingAad.request_id, chunkIndex: receiptIdx, isFinal: true,
              cellType: OACI_CELL_TYPE_RECEIPT, bucket: sealed.routingAad.pad_bucket_bytes,
              frame: base64ToBytes(event["sealed_receipt_frame_b64"])
            })
          } catch (err) {
            throw new OaciStreamVerificationError("CHUNK_DECRYPT_FAILED", `Failed to unseal SURB receipt cell: ${err instanceof Error ? err.message : String(err)}`)
          }
          try {
            resolvedEvent = JSON.parse(UTF8_DECODER.decode(unpaddedReceipt)) as Record<string, unknown>
          } catch {
            throw new OaciStreamVerificationError("MALFORMED_STREAM_EVENT", "Failed to decode sealed SURB receipt JSON")
          }
        }
        const rec = typeof resolvedEvent["receipt"] === "object" && resolvedEvent["receipt"] !== null
          ? (resolvedEvent["receipt"] as Record<string, unknown>)
          : resolvedEvent
        blindUsage = rec as unknown as OaciBlindUsageReceipt
        blindUsageSigB64 = typeof resolvedEvent["signature_b64"] === "string"
          ? resolvedEvent["signature_b64"]
          : typeof rec["signature_b64"] === "string"
            ? rec["signature_b64"]
            : undefined
        blindUsageSigAlgRaw = resolvedEvent["sig_alg"] !== undefined ? resolvedEvent["sig_alg"] : rec["sig_alg"]
        blindReceiptFrameB64 = typeof resolvedEvent["receipt_frame_b64"] === "string" ? resolvedEvent["receipt_frame_b64"] : undefined
        continue
      }

      if (evType === "chunk" || evType === "encrypted_usage") {
        const k = event["k"]
        if (typeof k !== "number" || !Number.isInteger(k) || k !== expectedK) {
          throw new OaciStreamVerificationError("CHUNK_SEQUENCE_MISMATCH", `Expected OACI chunk index k=${expectedK}, received k=${String(k)}`)
        }
        const isFinal = evType === "encrypted_usage" || event["is_final"] === true
        if (encryptedUsage !== null) {
          throw new OaciStreamVerificationError("DUPLICATE_TERMINAL_USAGE", `Received unexpected OACI frame k=${k} after terminal encrypted_usage`)
        }
        const rawFrame = decodeRawResponseFrame(event, sealed.subkeys.nRespPrefix, k)
        let unpadded: Uint8Array
        if (event["paced_aad"] === true) {
          try {
            unpadded = openOaciPacedResponseChunk({
              kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
              requestId: sealed.routingAad.request_id, chunkIndex: k, isFinal,
              cellType: OACI_CELL_TYPE_DATA, bucket: sealed.routingAad.pad_bucket_bytes, frame: rawFrame
            })
          } catch (err) {
            throw new OaciStreamVerificationError("CHUNK_DECRYPT_FAILED", `Failed to unseal paced OACI response chunk k=${k}: ${err instanceof Error ? err.message : String(err)}`)
          }
        } else {
          let paddedPlaintext: Uint8Array
          try {
            paddedPlaintext = openOaciResponseChunk({
              kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
              requestId: sealed.routingAad.request_id, chunkIndex: k, isFinal, frame: rawFrame
            })
          } catch (err) {
            throw new OaciStreamVerificationError("CHUNK_DECRYPT_FAILED", `Failed to unseal OACI response chunk k=${k}: ${err instanceof Error ? err.message : String(err)}`)
          }
          try {
            unpadded = unpadOaciChunk(paddedPlaintext, sealed.routingAad.pad_bucket_bytes)
          } catch (err) {
            throw new OaciStreamVerificationError("CHUNK_UNPAD_FAILED", `Failed to unpad OACI response chunk k=${k}: ${err instanceof Error ? err.message : String(err)}`)
          }
        }

        if (isFinal) {
          computedSealedUsageSha256 = sha256Hex(rawFrame)
          let parsedUsage: unknown
          try {
            parsedUsage = JSON.parse(UTF8_DECODER.decode(unpadded))
          } catch {
            throw new OaciStreamVerificationError("MALFORMED_STREAM_EVENT", "Failed to decode terminal encrypted_usage JSON")
          }
          if (typeof parsedUsage !== "object" || parsedUsage === null || Array.isArray(parsedUsage)) {
            throw new OaciStreamVerificationError("MALFORMED_STREAM_EVENT", "Terminal encrypted_usage must be JSON object")
          }
          encryptedUsage = parsedUsage as OaciEncryptedUsagePayload
        } else {
          framesHasher.update(rawFrame)
          const chunkEvent: OaciStreamChunkEvent = { index: k, bytes: unpadded, text: UTF8_DECODER.decode(unpadded) }
          chunks.push(chunkEvent)
          expectedK += 1
          if (request.onChunk) await request.onChunk(chunkEvent)
        }
        continue
      }

      throw new OaciStreamVerificationError("MALFORMED_STREAM_EVENT", `Unknown OACI stream event type: ${String(evType)}`)
    }

    if (encryptedUsage === null || computedSealedUsageSha256 === null) {
      throw new OaciStreamVerificationError("MISSING_TERMINAL_USAGE", `OACI stream ended without terminal encrypted_usage`)
    }
    if (blindUsage === null) {
      throw new OaciStreamVerificationError("MISSING_BLIND_USAGE_RECEIPT", `OACI stream ended without blind_usage receipt`)
    }

    if (
      blindUsage.request_id !== sealed.routingAad.request_id ||
      !constantTimeHexEqual(blindUsage.routing_aad_sha256, sealed.routingAadSha256) ||
      !constantTimeHexEqual(blindUsage.model_merkle_root, sealed.routingAad.model_merkle_root) ||
      (blindUsage.lora_sha256 ?? null) !== sealed.routingAad.lora_sha256 ||
      blindUsage.at_level !== request.endpoint.verifiedAtLevel ||
      !isOaciAtLevelSufficient(blindUsage.at_level, sealed.routingAad.min_tier) ||
      blindUsage.chunk_count !== expectedK
    ) {
      throw new OaciStreamVerificationError("RECEIPT_BINDING_MISMATCH", `OACI blind_usage receipt binding mismatch`)
    }

    const computedFramesSha256 = framesHasher.digestHex()
    if (!HEX64_RE.test(blindUsage.frames_sha256.toLowerCase()) || !constantTimeHexEqual(blindUsage.frames_sha256, computedFramesSha256)) {
      throw new OaciStreamVerificationError("FRAMES_SHA256_MISMATCH", `OACI frames_sha256 mismatch`)
    }
    if (!HEX64_RE.test(blindUsage.sealed_usage_sha256.toLowerCase()) || !constantTimeHexEqual(blindUsage.sealed_usage_sha256, computedSealedUsageSha256)) {
      throw new OaciStreamVerificationError("SEALED_USAGE_SHA256_MISMATCH", `OACI sealed_usage_sha256 mismatch`)
    }
    if (
      blindUsage.prompt_tokens !== encryptedUsage.prompt_tokens ||
      blindUsage.completion_tokens !== encryptedUsage.completion_tokens ||
      blindUsage.cached_tokens !== encryptedUsage.cached_tokens ||
      blindUsage.finish_reason !== encryptedUsage.finish_reason
    ) {
      throw new OaciStreamVerificationError("USAGE_CONSISTENCY_MISMATCH", "OACI blind_usage disagrees with encrypted_usage")
    }

    let logitCommitBytes: Uint8Array | null = null
    if (sealed.routingAad.logit_audit_positions.length > 0 || blindUsage.logit_commit_sha256 !== null || ir7CommitSha256 !== null) {
      if (typeof blindUsage.logit_commit_sha256 !== "string" || !HEX64_RE.test(blindUsage.logit_commit_sha256.toLowerCase())) {
        throw new OaciStreamVerificationError("LOGIT_COMMIT_MISMATCH", "Missing or malformed blind_usage.logit_commit_sha256")
      }
      if (ir7CommitSha256 !== null && !constantTimeHexEqual(ir7CommitSha256, blindUsage.logit_commit_sha256)) {
        throw new OaciStreamVerificationError("LOGIT_COMMIT_MISMATCH", "OACI ir7_commit disagrees with blind_usage.logit_commit_sha256")
      }
      if (typeof encryptedUsage.logit_commit_payload === "string" && encryptedUsage.logit_commit_payload.length > 0) {
        logitCommitBytes = base64ToBytes(encryptedUsage.logit_commit_payload)
        if (!constantTimeHexEqual(sha256Hex(logitCommitBytes), blindUsage.logit_commit_sha256)) {
          throw new OaciStreamVerificationError("LOGIT_COMMIT_MISMATCH", "OACI logit_commit_sha256 mismatch")
        }
      } else if (sealed.routingAad.logit_audit_positions.length > 0) {
        throw new OaciStreamVerificationError("LOGIT_COMMIT_MISMATCH", "Missing encrypted_usage.logit_commit_payload")
      }
    }

    let receiptSignatureVerified = false, resolvedSigAlg: OaciSigAlgId | undefined
    const effectiveVerifierKeys = request.receiptVerifier?.keys ?? request.endpoint.receiptVerifierKeys
    const mergedPolicy = resolveMergedCryptoPolicy(sealed.routingAad, request.receiptVerifier?.cryptoPolicy ?? request.cryptoPolicy)
    let sigBytes: Uint8Array | null = blindUsageSigB64 ? base64ToBytes(blindUsageSigB64) : null
    if (blindReceiptFrameB64) {
      try {
        const decodedFrame = decodeOaciBlindReceiptFrame(base64ToBytes(blindReceiptFrameB64), 65_535)
        resolvedSigAlg = decodedFrame.sigAlg
        sigBytes = decodedFrame.signature
      } catch (err) {
        throw new OaciStreamVerificationError("RECEIPT_SIGNATURE_INVALID", `Invalid OACI blind receipt frame: ${err instanceof Error ? err.message : String(err)}`)
      }
    } else if (blindUsageSigAlgRaw !== undefined) {
      const parsedAlg = parseOaciSigAlgId(blindUsageSigAlgRaw)
      if (parsedAlg === null) {
        throw new OaciStreamVerificationError("RECEIPT_SIGNATURE_DOWNGRADE", `Unknown OACI receipt sig_alg: ${String(blindUsageSigAlgRaw)}`)
      }
      resolvedSigAlg = parsedAlg
    } else if (request.receiptVerifier?.defaultSigAlg !== undefined) {
      resolvedSigAlg = request.receiptVerifier.defaultSigAlg
    }

    if (effectiveVerifierKeys !== undefined || mergedPolicy.requirePqReceipt) {
      if (resolvedSigAlg === undefined || sigBytes === null) {
        throw new OaciStreamVerificationError("RECEIPT_SIGNATURE_INVALID", `OACI PQ receipt verification requires sig_alg and signature`)
      }
      if (!oaciAdmitReceiptSig(oaciAtLevelRank(blindUsage.at_level), mergedPolicy.requirePqReceipt ?? false, mergedPolicy.bannedFamilyMask ?? 0, resolvedSigAlg)) {
        throw new OaciStreamVerificationError("RECEIPT_SIGNATURE_DOWNGRADE", `OACI receipt sig_alg=0x${resolvedSigAlg.toString(16)} refused by policy floor`)
      }
      if (effectiveVerifierKeys !== undefined) {
        receiptSignatureVerified = verifyOaciDigest(
          computeOaciBlindUsageDigest(blindUsage), OACI_USAGE_CTX_BYTES, resolvedSigAlg, sigBytes, effectiveVerifierKeys
        )
        if (!receiptSignatureVerified) {
          throw new OaciStreamVerificationError("RECEIPT_SIGNATURE_INVALID", `OACI PQ receipt signature verification failed`)
        }
      }
    }

    if (request.verifyReceiptSignature) {
      receiptSignatureVerified = Boolean(
        await request.verifyReceiptSignature({
          transcript: buildOaciUsageSigningTranscript(blindUsage),
          signature: sigBytes,
          receipt: blindUsage,
          sigAlg: resolvedSigAlg
        })
      )
      if (!receiptSignatureVerified) {
        throw new OaciStreamVerificationError("RECEIPT_SIGNATURE_INVALID", "OACI blind_usage receipt signature verification failed")
      }
    }

    return {
      requestId: sealed.routingAad.request_id, routingAad: sealed.routingAad, routingAadSha256: sealed.routingAadSha256,
      usedHwPsk: sealed.usedHwPsk, usedBlindRoute, decoysDiscarded,
      ...(returnTokenHex !== undefined ? { returnTokenHex } : {}),
      chunks, text: chunks.map((c) => c.text).join(""), encryptedUsage, blindUsage, logitCommitBytes,
      receiptSignatureVerified, ...(resolvedSigAlg !== undefined ? { receiptSigAlg: resolvedSigAlg } : {})
    }
  } finally {
    sealed.dispose()
  }
}

export interface OaciClientOptions {
  readonly defaultRequireCnsa?: boolean | undefined
  readonly defaultCryptoPolicy?: OaciCryptoPolicy | undefined
  readonly defaultBlindRoute?: OaciBlindRouteConfig | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly receiptVerifier?: OaciReceiptVerifierConfig | undefined
  readonly verifyReceiptSignature?: OaciReceiptSignatureVerifier | undefined
  readonly verifyRefusalSignature?: OaciRefusalSignatureVerifier | undefined
}

export class OaciClient {
  private readonly seenRequestIds = new Set<string>()
  private readonly options: OaciClientOptions

  constructor(options: OaciClientOptions = {}) {
    this.options = options
  }

  hasSeenRequestId(requestId: string): boolean {
    return this.seenRequestIds.has(requestId)
  }

  sealRequest(input: Omit<SealOaciRequestInput, "seenRequestIds">): SealedOaciRequest {
    return sealOaciInferenceRequest({
      ...input,
      requireCnsa: input.requireCnsa ?? this.options.defaultRequireCnsa,
      cryptoPolicy: input.cryptoPolicy ?? this.options.defaultCryptoPolicy,
      provider: input.provider ?? this.options.provider,
      seenRequestIds: this.seenRequestIds
    })
  }

  async infer(
    request: Omit<OaciBlindInferenceRequest, "fetchImpl"> & { readonly fetchImpl?: typeof globalThis.fetch | undefined }
  ): Promise<OaciBlindInferenceResult> {
    return streamOaciBlindInference(
      {
        ...request,
        requireCnsa: request.requireCnsa ?? this.options.defaultRequireCnsa,
        cryptoPolicy: request.cryptoPolicy ?? this.options.defaultCryptoPolicy,
        blindRoute: request.blindRoute ?? this.options.defaultBlindRoute,
        provider: request.provider ?? this.options.provider,
        fetchImpl: request.fetchImpl ?? this.options.fetchImpl,
        receiptVerifier: request.receiptVerifier ?? this.options.receiptVerifier,
        verifyReceiptSignature: request.verifyReceiptSignature ?? this.options.verifyReceiptSignature,
        verifyRefusalSignature: request.verifyRefusalSignature ?? this.options.verifyRefusalSignature
      },
      this.seenRequestIds
    )
  }
}
