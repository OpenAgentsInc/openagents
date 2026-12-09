/**
 * Client-Side `OACI v1` Blind Inference Transport (`RFC-002` §2, §4–§5, §9).
 *
 * Implements:
 *   - Canonical RFC 8785 JCS `RoutingAAD` builder & strict schema validation
 *   - Fail-closed pre-seal client policy gate (`min_tier`, mandatory Tier >= 2 HW-PSK,
 *     CNSA 2.0 `0x0202` suite enforcement, model/LoRA pinning, split-stage uniformity,
 *     and bounded anti-replay tracking)
 *   - Prompt body sealing with embedded `_oaci_bind` under `OA3E` (`0x0201` / `0x0202`)
 *     + `OA3E_FLAG_HW_PSK` (`0x0004`)
 *   - Streaming SSE / NDJSON response unsealing (`N_resp_prefix || be64(k)`,
 *     AAD `"OACI_RESP_V1" || request_id || be64(k) || u8(is_final)`), deterministic
 *     bucket unpadding, running `frames_sha256` + `sealed_usage_sha256` +
 *     `logit_commit_sha256` verification, and typed `OaciBlindRefusalError` handling.
 */

import { Data } from "effect"
import {
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  base64ToBytes,
  bytesToBase64,
  constantTimeEqual,
  isValidOaciPadBucket,
  isValidP256PublicKey,
  openOaciResponseChunk,
  randomBytes,
  sealOa3eHwPsk,
  unpadOaciChunk,
  zeroizeBytes,
  zeroizeOaciSubkeys,
  type Oa3eCryptoProvider,
  type OaciDerivedSubkeys
} from "@openagentsinc/shared/e2ee-v3.ts"
import { writeU64Be } from "@openagentsinc/shared/e2ee-v3-primitives.ts"
import { Sha256, bytesToHex, concatBytes, sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"

export const OACI_PROTOCOL_VERSION = "openagents.oaci.v1" as const
export const OACI_USAGE_SIGN_DOMAIN = "openagents.oaci.usage.v1" as const
export const OACI_REFUSAL_SIGN_DOMAIN = "openagents.oaci.refusal.v1" as const
export const OACI_DEFAULT_TTL_MS = 300_000 as const
export const OACI_DEFAULT_PAD_BUCKET_BYTES = 256 as const

// ---------------------------------------------------------------------------
// Normative 4-Tier Trust Ladder (RFC-002 §2)
// ---------------------------------------------------------------------------

export type OaciAtLevel =
  | "open"
  | "hardened-os"
  | "measured-bare-metal"
  | "tee"
  | "tee-gpu"
  | "tee-cloud"

export const OACI_AT_LEVEL_RANK: Readonly<Record<OaciAtLevel, number>> = {
  open: 1,
  "hardened-os": 2,
  "measured-bare-metal": 3,
  tee: 4,
  "tee-gpu": 5,
  "tee-cloud": 6
}

export const isOaciAtLevel = (value: unknown): value is OaciAtLevel =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(OACI_AT_LEVEL_RANK, value)

export const oaciAtLevelRank = (level: OaciAtLevel): number => OACI_AT_LEVEL_RANK[level]

export const isOaciAtLevelSufficient = (verified: OaciAtLevel, minTier: OaciAtLevel): boolean =>
  oaciAtLevelRank(verified) >= oaciAtLevelRank(minTier)

/** Hardware-Bound PSK (`OA3E_FLAG_HW_PSK = 0x0004`) is mandatory on Tiers 2, 3, and 4. */
export const requiresOaciHwPsk = (level: OaciAtLevel): boolean =>
  oaciAtLevelRank(level) >= OACI_AT_LEVEL_RANK["hardened-os"]

// ---------------------------------------------------------------------------
// Wire Types (RFC-002 §5 & §9)
// ---------------------------------------------------------------------------

export type OaciSuiteId =
  | typeof OA3E_SUITE_MLKEM768_XCHACHA20
  | typeof OA3E_SUITE_MLKEM1024_XCHACHA20

export interface OaciRoutingTraits {
  readonly tools: boolean
  readonly vision: boolean
  readonly reasoning: boolean
}

export type OaciCachePolicy = "memory_only" | "encrypted_l3" | "none"
export type OaciIsolationPolicy = "standard" | "single_tenant_batch"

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
  /** Concatenated hybrid KEM public key: X25519[32] || ML-KEM-{768|1024}_ek */
  readonly oa3eKemPublicKey: Uint8Array
  /** Attested 65-byte uncompressed SEC1 P-256 hardware PSK public key (mandatory for Tier >= 2). */
  readonly hwPskPublicKey?: Uint8Array | undefined
  readonly suiteId: OaciSuiteId
  readonly modelMerkleRoot: string
  readonly loraSha256: string | null
  /** Optional multi-stage pipeline workers; every stage must independently satisfy `min_tier`. */
  readonly splitStages?: ReadonlyArray<OaciSplitStageDescriptor> | undefined
}

export interface OaciEncryptedUsagePayload {
  readonly finish_reason: string
  readonly stop_string?: string | null | undefined
  readonly prompt_tokens: number
  readonly completion_tokens: number
  readonly reasoning_tokens?: number | undefined
  readonly cached_tokens: number
  /** Base64-encoded canonical top-128 `(token_id, fp16_logit)` bytes when `logit_audit_positions` is non-empty. */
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

// ---------------------------------------------------------------------------
// Typed Fail-Closed Errors
// ---------------------------------------------------------------------------

export type OaciPolicyErrorCode =
  | "REFUSE_TIER_MISMATCH"
  | "REFUSE_SPLIT_STAGE_DOWNGRADE"
  | "REFUSE_MISSING_HW_PSK"
  | "REFUSE_INVALID_HW_PSK"
  | "REFUSE_SUITE_DOWNGRADE"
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
      message:
        input.message ??
        `OACI blind refusal (${input.code}) for request ${input.requestId}`
    })
  }
}

export type OaciStreamVerificationErrorCode =
  | "HTTP_ERROR"
  | "MALFORMED_STREAM_EVENT"
  | "CHUNK_SEQUENCE_MISMATCH"
  | "CHUNK_DECRYPT_FAILED"
  | "CHUNK_UNPAD_FAILED"
  | "MISSING_TERMINAL_USAGE"
  | "DUPLICATE_TERMINAL_USAGE"
  | "MISSING_BLIND_USAGE_RECEIPT"
  | "RECEIPT_BINDING_MISMATCH"
  | "FRAMES_SHA256_MISMATCH"
  | "SEALED_USAGE_SHA256_MISMATCH"
  | "USAGE_CONSISTENCY_MISMATCH"
  | "LOGIT_COMMIT_MISMATCH"
  | "RECEIPT_SIGNATURE_INVALID"

export class OaciStreamVerificationError extends Data.TaggedError("OaciStreamVerificationError")<{
  readonly code: OaciStreamVerificationErrorCode
  readonly message: string
  readonly status?: number | undefined
}> {
  constructor(
    code: OaciStreamVerificationErrorCode,
    message: string,
    status?: number | undefined
  ) {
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

/** Deterministic RFC 8785 JSON Canonicalization Scheme (JCS) serializer. */
export const canonicalizeOaciJcs = (value: unknown): string => {
  if (value === null) return "null"
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new RangeError("JCS cannot serialize non-finite numbers (NaN/Infinity)")
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value)
  }
  if (typeof value === "string") return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeOaciJcs(item)).join(",")}]`
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort(compareUtf16CodeUnits)
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeOaciJcs(rec[k])}`).join(",")}}`
  }
  throw new TypeError(`Unsupported JCS value type: ${typeof value}`)
}

/** Generates an RFC 9562 UUIDv7 string for `RoutingAAD.request_id`. */
export const generateOaciRequestId = (nowMs: number = Date.now()): string => {
  const bytes = randomBytes(16)
  const ts = BigInt(Math.max(0, Math.floor(nowMs)))
  bytes[0] = Number((ts >> 40n) & 0xffn)
  bytes[1] = Number((ts >> 32n) & 0xffn)
  bytes[2] = Number((ts >> 24n) & 0xffn)
  bytes[3] = Number((ts >> 16n) & 0xffn)
  bytes[4] = Number((ts >> 8n) & 0xffn)
  bytes[5] = Number(ts & 0xffn)
  bytes[6] = (bytes[6]! & 0x0f) | 0x70 // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // RFC 4122 variant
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
}

export interface BuiltOaciRoutingAad {
  readonly routingAad: OaciRoutingAad
  readonly canonicalJcs: string
  readonly aadBytes: Uint8Array
  readonly routingAadSha256: string
}

export const validateOaciRoutingAad = (aad: OaciRoutingAad): void => {
  if (aad.v !== OACI_PROTOCOL_VERSION) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid OACI version: ${String(aad.v)}`)
  }
  const ridBytes = utf8Encode(aad.request_id)
  if (ridBytes.length === 0 || ridBytes.length > 128) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "request_id must be 1..128 UTF-8 bytes")
  }
  if (!HEX64_RE.test(aad.session_id)) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "session_id must be 64 lowercase hex chars")
  }
  if (!isOaciAtLevel(aad.min_tier)) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", `Invalid min_tier: ${String(aad.min_tier)}`)
  }
  if (!HEX64_RE.test(aad.model_merkle_root)) {
    throw new OaciPolicyError(
      "REFUSE_INVALID_ROUTING_AAD",
      "model_merkle_root must be 64 lowercase hex chars"
    )
  }
  if (aad.lora_sha256 !== null && !HEX64_RE.test(aad.lora_sha256)) {
    throw new OaciPolicyError(
      "REFUSE_INVALID_ROUTING_AAD",
      "lora_sha256 must be null or 64 lowercase hex chars"
    )
  }
  if (!Number.isInteger(aad.max_tokens) || aad.max_tokens <= 0) {
    throw new OaciPolicyError("REFUSE_INVALID_ROUTING_AAD", "max_tokens must be a positive integer")
  }
  if (!Number.isInteger(aad.prompt_token_bound) || aad.prompt_token_bound <= 0) {
    throw new OaciPolicyError(
      "REFUSE_INVALID_ROUTING_AAD",
      "prompt_token_bound must be a positive integer"
    )
  }
  if (
    aad.cache_policy !== "memory_only" &&
    aad.cache_policy !== "encrypted_l3" &&
    aad.cache_policy !== "none"
  ) {
    throw new OaciPolicyError(
      "REFUSE_INVALID_ROUTING_AAD",
      `Invalid cache_policy: ${String(aad.cache_policy)}`
    )
  }
  if (aad.isolation !== "standard" && aad.isolation !== "single_tenant_batch") {
    throw new OaciPolicyError(
      "REFUSE_INVALID_ROUTING_AAD",
      `Invalid isolation policy: ${String(aad.isolation)}`
    )
  }
  if (!isValidOaciPadBucket(aad.pad_bucket_bytes)) {
    throw new OaciPolicyError(
      "REFUSE_INVALID_ROUTING_AAD",
      `Invalid pad_bucket_bytes: ${aad.pad_bucket_bytes}`
    )
  }
  let prevPos = -1
  for (const pos of aad.logit_audit_positions) {
    if (!Number.isInteger(pos) || pos < 0 || pos >= aad.max_tokens || pos <= prevPos) {
      throw new OaciPolicyError(
        "REFUSE_INVALID_ROUTING_AAD",
        `Invalid logit_audit_positions entry ${pos} (must be strictly ascending integers in 0..<max_tokens)`
      )
    }
    prevPos = pos
  }
  if (
    !Number.isSafeInteger(aad.issued_at_ms) ||
    !Number.isSafeInteger(aad.expires_at_ms) ||
    aad.issued_at_ms <= 0 ||
    aad.expires_at_ms <= aad.issued_at_ms
  ) {
    throw new OaciPolicyError(
      "REFUSE_INVALID_ROUTING_AAD",
      "issued_at_ms and expires_at_ms must be valid timestamps with expires_at_ms > issued_at_ms"
    )
  }
}

export const buildOaciRoutingAad = (input: BuildOaciRoutingAadInput): BuiltOaciRoutingAad => {
  const issuedAtMs = input.issuedAtMs ?? Date.now()
  const ttlMs = input.ttlMs ?? OACI_DEFAULT_TTL_MS
  const expiresAtMs = input.expiresAtMs ?? issuedAtMs + ttlMs
  const requestId = input.requestId ?? generateOaciRequestId(issuedAtMs)
  const sessionId = (input.sessionId ?? bytesToHex(randomBytes(32))).toLowerCase()
  const modelMerkleRoot = input.modelMerkleRoot.toLowerCase()
  const loraSha256 = input.loraSha256 === undefined || input.loraSha256 === null
    ? null
    : input.loraSha256.toLowerCase()
  const logitPositions = [...(input.logitAuditPositions ?? [])].sort((a, b) => a - b)

  const routingAad: OaciRoutingAad = {
    v: OACI_PROTOCOL_VERSION,
    request_id: requestId,
    session_id: sessionId,
    min_tier: input.minTier,
    model_merkle_root: modelMerkleRoot,
    lora_sha256: loraSha256,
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
    logit_audit_positions: logitPositions,
    zdr_required: input.zdrRequired ?? true,
    issued_at_ms: issuedAtMs,
    expires_at_ms: expiresAtMs
  }

  validateOaciRoutingAad(routingAad)
  const canonicalJcs = canonicalizeOaciJcs(routingAad)
  const aadBytes = utf8Encode(canonicalJcs)
  const routingAadSha256 = sha256Hex(aadBytes)
  return { routingAad, canonicalJcs, aadBytes, routingAadSha256 }
}

/** Length-prefixed canonical transcript signed by the provider for `blind_usage` receipts (RFC-002 §5.3). */
export const buildOaciUsageSigningTranscript = (receipt: OaciBlindUsageReceipt): Uint8Array => {
  const jcsBytes = utf8Encode(canonicalizeOaciJcs(receipt))
  return concatBytes(utf8Encode(OACI_USAGE_SIGN_DOMAIN), writeU64Be(jcsBytes.length), jcsBytes)
}

/** Length-prefixed canonical transcript signed by the provider for `blind_refusal` receipts. */
export const buildOaciRefusalSigningTranscript = (refusal: OaciBlindRefusalReceipt): Uint8Array => {
  const jcsBytes = utf8Encode(canonicalizeOaciJcs(refusal))
  return concatBytes(utf8Encode(OACI_REFUSAL_SIGN_DOMAIN), writeU64Be(jcsBytes.length), jcsBytes)
}

// ---------------------------------------------------------------------------
// Pre-Seal Fail-Closed Client Policy Gate (RFC-002 §2.1, §4.1, §4.2)
// ---------------------------------------------------------------------------

export interface OaciClientPolicyCheckInput {
  readonly endpoint: OaciEndpointDescriptor
  readonly routingAad: OaciRoutingAad
  readonly requireCnsa?: boolean | undefined
  readonly seenRequestIds?: ReadonlySet<string> | undefined
}

export const assertOaciClientPolicy = (input: OaciClientPolicyCheckInput): void => {
  const { endpoint, routingAad } = input
  validateOaciRoutingAad(routingAad)

  if (input.seenRequestIds?.has(routingAad.request_id)) {
    throw new OaciPolicyError(
      "REFUSE_REPLAY_DETECTED",
      `Duplicate OACI request_id rejected before sealing: ${routingAad.request_id}`
    )
  }

  // 1. Trust tier floor (silent downgrade strictly forbidden, RFC-002 §2.1)
  if (!isOaciAtLevelSufficient(endpoint.verifiedAtLevel, routingAad.min_tier)) {
    throw new OaciPolicyError(
      "REFUSE_TIER_MISMATCH",
      `Endpoint verified AtLevel=${endpoint.verifiedAtLevel} is below required min_tier=${routingAad.min_tier}`
    )
  }

  // 2. Uniform split-stage tier enforcement (RFC-002 §2.1)
  if (endpoint.splitStages) {
    for (const stage of endpoint.splitStages) {
      if (!isOaciAtLevelSufficient(stage.verifiedAtLevel, routingAad.min_tier)) {
        throw new OaciPolicyError(
          "REFUSE_SPLIT_STAGE_DOWNGRADE",
          `Split stage ${stage.endpointId} verified AtLevel=${stage.verifiedAtLevel} is below required min_tier=${routingAad.min_tier}`
        )
      }
    }
  }

  // 3. Suite admission & CNSA 2.0 enforcement (RFC-002 §4.1)
  if (
    endpoint.suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
    endpoint.suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20
  ) {
    throw new OaciPolicyError(
      "REFUSE_SUITE_DOWNGRADE",
      `Unsupported OACI OA3E suite: 0x${Number(endpoint.suiteId).toString(16)}`
    )
  }
  if (input.requireCnsa && endpoint.suiteId < OA3E_SUITE_MLKEM1024_XCHACHA20) {
    throw new OaciPolicyError(
      "REFUSE_SUITE_DOWNGRADE",
      `CNSA 2.0 mode requires OA3E suite >= 0x0202 (got 0x${endpoint.suiteId.toString(16)})`
    )
  }

  // 4. Mandatory HW-PSK (0x0004) for Tier >= 2 (hardened-os, measured-bare-metal, tee*)
  if (requiresOaciHwPsk(endpoint.verifiedAtLevel)) {
    if (!endpoint.hwPskPublicKey || endpoint.hwPskPublicKey.length === 0) {
      throw new OaciPolicyError(
        "REFUSE_MISSING_HW_PSK",
        `Endpoint AtLevel=${endpoint.verifiedAtLevel} requires an attested 65-byte P-256 hwPskPublicKey (OA3E_FLAG_HW_PSK)`
      )
    }
  }
  if (endpoint.hwPskPublicKey !== undefined && endpoint.hwPskPublicKey.length > 0) {
    if (!isValidP256PublicKey(endpoint.hwPskPublicKey)) {
      throw new OaciPolicyError(
        "REFUSE_INVALID_HW_PSK",
        "Endpoint hwPskPublicKey is not a valid 65-byte uncompressed SEC1 point on NIST P-256"
      )
    }
  }

  // 5. Attested model Merkle root & Surgical LoRA pinning (RFC-002 §4.3)
  if (endpoint.modelMerkleRoot.toLowerCase() !== routingAad.model_merkle_root) {
    throw new OaciPolicyError(
      "REFUSE_MODEL_MISMATCH",
      `Endpoint attested model_merkle_root=${endpoint.modelMerkleRoot} does not match requested ${routingAad.model_merkle_root}`
    )
  }
  const epLora = endpoint.loraSha256 === null ? null : endpoint.loraSha256.toLowerCase()
  if (epLora !== routingAad.lora_sha256) {
    throw new OaciPolicyError(
      "REFUSE_LORA_MISMATCH",
      `Endpoint attested lora_sha256=${String(epLora)} does not match requested ${String(routingAad.lora_sha256)}`
    )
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
  readonly seenRequestIds?: ReadonlySet<string> | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
  readonly ephemeralKemSeed64?: Uint8Array | undefined
  readonly ephemeralP256SecretKey?: Uint8Array | undefined
}

export interface SealedOaciRequest {
  readonly routingAad: OaciRoutingAad
  readonly canonicalJcs: string
  readonly routingAadSha256: string
  readonly envelope: Uint8Array
  readonly envelopeB64: string
  readonly usedHwPsk: boolean
  readonly subkeys: OaciDerivedSubkeys
  readonly dispose: () => void
}

/**
 * Validates client policy fail-closed, embeds `_oaci_bind` inside the encrypted prompt body,
 * and seals the request with `OA3E` + `HW-PSK` (`0x0004` whenever `hwPskPublicKey` is present).
 */
export const sealOaciInferenceRequest = (input: SealOaciRequestInput): SealedOaciRequest => {
  const built = buildOaciRoutingAad(input.routingAadInput)
  assertOaciClientPolicy({
    endpoint: input.endpoint,
    routingAad: built.routingAad,
    requireCnsa: input.requireCnsa,
    seenRequestIds: input.seenRequestIds
  })

  const oaciBind: OaciInnerBind = {
    request_id: built.routingAad.request_id,
    model_merkle_root: built.routingAad.model_merkle_root,
    lora_sha256: built.routingAad.lora_sha256,
    max_tokens: built.routingAad.max_tokens,
    cache_policy: built.routingAad.cache_policy
  }
  const boundBody = {
    ...input.promptBody,
    _oaci_bind: oaciBind
  }
  const plaintext = utf8Encode(JSON.stringify(boundBody))

  const useHwPsk =
    input.endpoint.hwPskPublicKey !== undefined && input.endpoint.hwPskPublicKey.length > 0

  const sealed = sealOa3eHwPsk(plaintext, {
    suiteId: input.endpoint.suiteId,
    epochId: 1n,
    chunkSize: 4096,
    aad: built.aadBytes,
    recipientPublicKey: input.endpoint.oa3eKemPublicKey,
    hwPskPublicKey: useHwPsk ? input.endpoint.hwPskPublicKey : undefined,
    useHwPsk,
    ephemeralKemSeed64: input.ephemeralKemSeed64,
    ephemeralP256SecretKey: input.ephemeralP256SecretKey,
    provider: input.provider
  })
  zeroizeBytes(plaintext)
  // Client never needs K_req again after sealing the request payload
  zeroizeBytes(sealed.subkeys.kReq)

  return {
    routingAad: built.routingAad,
    canonicalJcs: built.canonicalJcs,
    routingAadSha256: built.routingAadSha256,
    envelope: sealed.envelope,
    envelopeB64: bytesToBase64(sealed.envelope),
    usedHwPsk: useHwPsk,
    subkeys: sealed.subkeys,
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
  readonly onChunk?: ((chunk: OaciStreamChunkEvent) => void | Promise<void>) | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly signal?: AbortSignal | undefined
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
  readonly chunks: ReadonlyArray<OaciStreamChunkEvent>
  readonly text: string
  readonly encryptedUsage: OaciEncryptedUsagePayload
  readonly blindUsage: OaciBlindUsageReceipt
  readonly logitCommitBytes: Uint8Array | null
  readonly receiptSignatureVerified: boolean
}

const constantTimeHexEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false
  return constantTimeEqual(utf8Encode(a.toLowerCase()), utf8Encode(b.toLowerCase()))
}

const parseStreamEvents = async function* (
  response: Response
): AsyncGenerator<Record<string, unknown>> {
  const body = response.body
  if (!body) {
    const text = await response.text()
    const trimmed = text.trim()
    if (trimmed.length === 0) return
    for (const line of trimmed.split(/\r?\n/)) {
      const clean = line.trim()
      if (clean.length === 0 || clean.startsWith(":")) continue
      const payload = clean.startsWith("data:") ? clean.slice(5).trim() : clean
      if (payload === "[DONE]" || payload.length === 0) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(payload)
      } catch {
        throw new OaciStreamVerificationError(
          "MALFORMED_STREAM_EVENT",
          "Failed to parse OACI stream event JSON"
        )
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new OaciStreamVerificationError(
          "MALFORMED_STREAM_EVENT",
          "OACI stream event must be a JSON object"
        )
      }
      yield parsed as Record<string, unknown>
    }
    return
  }

  const reader = body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let buffer = ""
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        const clean = line.trim()
        if (clean.length === 0 || clean.startsWith(":")) continue
        const payload = clean.startsWith("data:") ? clean.slice(5).trim() : clean
        if (payload === "[DONE]" || payload.length === 0) continue
        let parsed: unknown
        try {
          parsed = JSON.parse(payload)
        } catch {
          throw new OaciStreamVerificationError(
            "MALFORMED_STREAM_EVENT",
            "Failed to parse OACI SSE/NDJSON event JSON"
          )
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new OaciStreamVerificationError(
            "MALFORMED_STREAM_EVENT",
            "OACI stream event must be a JSON object"
          )
        }
        yield parsed as Record<string, unknown>
      }
    }
    buffer += decoder.decode()
    const trailing = buffer.trim()
    if (trailing.length > 0 && !trailing.startsWith(":")) {
      const payload = trailing.startsWith("data:") ? trailing.slice(5).trim() : trailing
      if (payload !== "[DONE]" && payload.length > 0) {
        let parsed: unknown
        try {
          parsed = JSON.parse(payload)
        } catch {
          throw new OaciStreamVerificationError(
            "MALFORMED_STREAM_EVENT",
            "Failed to parse trailing OACI stream event JSON"
          )
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new OaciStreamVerificationError(
            "MALFORMED_STREAM_EVENT",
            "OACI trailing stream event must be a JSON object"
          )
        }
        yield parsed as Record<string, unknown>
      }
    }
  } finally {
    reader.releaseLock()
  }
}

const handleRefusalObject = async (
  raw: Record<string, unknown>,
  requestId: string,
  status: number,
  verifyRefusalSignature?: OaciRefusalSignatureVerifier
): Promise<never> => {
  const nested =
    typeof raw["blind_refusal"] === "object" && raw["blind_refusal"] !== null
      ? (raw["blind_refusal"] as Record<string, unknown>)
      : typeof raw["refusal"] === "object" && raw["refusal"] !== null
        ? (raw["refusal"] as Record<string, unknown>)
        : raw
  const reason =
    typeof nested["reason"] === "string" && nested["reason"].length > 0
      ? nested["reason"]
      : "content_unsupported"
  const refusalReceipt: OaciBlindRefusalReceipt = {
    request_id: typeof nested["request_id"] === "string" ? nested["request_id"] : requestId,
    reason,
    ...(typeof nested["routing_aad_sha256"] === "string"
      ? { routing_aad_sha256: nested["routing_aad_sha256"] }
      : {}),
    ...(typeof nested["issued_at_ms"] === "number" ? { issued_at_ms: nested["issued_at_ms"] } : {})
  }
  const sigB64 =
    typeof raw["signature_b64"] === "string"
      ? raw["signature_b64"]
      : typeof nested["signature_b64"] === "string"
        ? nested["signature_b64"]
        : undefined
  let signatureVerified = false
  if (verifyRefusalSignature) {
    const transcript = buildOaciRefusalSigningTranscript(refusalReceipt)
    const sigBytes = sigB64 ? base64ToBytes(sigB64) : null
    signatureVerified = Boolean(
      await verifyRefusalSignature({ transcript, signature: sigBytes, refusal: refusalReceipt })
    )
    if (!signatureVerified) {
      throw new OaciStreamVerificationError(
        "RECEIPT_SIGNATURE_INVALID",
        `OACI blind_refusal signature verification failed for request ${requestId}`
      )
    }
  }
  throw new OaciBlindRefusalError({
    code: reason,
    status,
    requestId: refusalReceipt.request_id,
    refusal: refusalReceipt,
    signatureVerified
  })
}

const decodeRawResponseFrame = (
  event: Record<string, unknown>,
  nRespPrefix16: Uint8Array,
  k: number
): Uint8Array => {
  if (typeof event["frame_b64"] === "string" && event["frame_b64"].length > 0) {
    return base64ToBytes(event["frame_b64"])
  }
  if (typeof event["ct_b64"] === "string" && event["ct_b64"].length > 0) {
    return concatBytes(nRespPrefix16, writeU64Be(k), base64ToBytes(event["ct_b64"]))
  }
  throw new OaciStreamVerificationError(
    "MALFORMED_STREAM_EVENT",
    `OACI response chunk k=${k} missing frame_b64`
  )
}

/**
 * Executes a full blind `OACI v1` inference request over HTTP (SSE or NDJSON),
 * enforcing all pre-seal policies, per-chunk AEAD + deterministic bucket unpadding,
 * running `frames_sha256`, terminal `sealed_usage_sha256`, optional `logit_commit_sha256`,
 * and `blind_usage` receipt consistency.
 */
export const streamOaciBlindInference = async (
  request: OaciBlindInferenceRequest,
  seenRequestIds?: Set<string>
): Promise<OaciBlindInferenceResult> => {
  const sealed = sealOaciInferenceRequest({
    endpoint: request.endpoint,
    routingAadInput: request.routingAadInput,
    promptBody: request.promptBody,
    requireCnsa: request.requireCnsa,
    seenRequestIds,
    provider: request.provider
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

  try {
    const response = await fetchFn(request.endpoint.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream, application/x-ndjson, application/json",
        "x-oaci-version": OACI_PROTOCOL_VERSION,
        "x-oaci-request-id": sealed.routingAad.request_id,
        ...request.headers
      },
      body: JSON.stringify({
        routing_aad: sealed.routingAad,
        routing_aad_jcs: sealed.canonicalJcs,
        oa3e_envelope_b64: sealed.envelopeB64
      }),
      ...(request.signal ? { signal: request.signal } : {})
    })

    if (!response.ok) {
      const rawText = await response.text()
      let parsedErr: Record<string, unknown> | null = null
      try {
        const candidate = JSON.parse(rawText)
        if (typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)) {
          parsedErr = candidate as Record<string, unknown>
        }
      } catch {
        parsedErr = null
      }
      if (
        parsedErr &&
        (parsedErr["type"] === "blind_refusal" ||
          parsedErr["blind_refusal"] !== undefined ||
          parsedErr["reason"] === "content_unsupported")
      ) {
        await handleRefusalObject(
          parsedErr,
          sealed.routingAad.request_id,
          response.status,
          request.verifyRefusalSignature
        )
      }
      const errCode =
        typeof parsedErr?.["error"] === "string"
          ? parsedErr["error"]
          : typeof parsedErr?.["code"] === "string"
            ? parsedErr["code"]
            : `http_${response.status}`
      throw new OaciStreamVerificationError(
        "HTTP_ERROR",
        `OACI endpoint rejected request (${response.status} ${errCode})`,
        response.status
      )
    }

    const framesHasher = new Sha256()
    const chunks: Array<OaciStreamChunkEvent> = []
    let expectedK = 0
    let encryptedUsage: OaciEncryptedUsagePayload | null = null
    let computedSealedUsageSha256: string | null = null
    let blindUsage: OaciBlindUsageReceipt | null = null
    let blindUsageSigB64: string | undefined = undefined

    for await (const event of parseStreamEvents(response)) {
      const evType = typeof event["type"] === "string" ? event["type"] : ""

      if (evType === "blind_refusal" || event["blind_refusal"] !== undefined) {
        await handleRefusalObject(
          event,
          sealed.routingAad.request_id,
          400,
          request.verifyRefusalSignature
        )
      }

      if (evType === "blind_usage") {
        const rec =
          typeof event["receipt"] === "object" && event["receipt"] !== null
            ? (event["receipt"] as Record<string, unknown>)
            : event
        blindUsage = rec as unknown as OaciBlindUsageReceipt
        blindUsageSigB64 =
          typeof event["signature_b64"] === "string" ? event["signature_b64"] : undefined
        continue
      }

      if (evType === "chunk" || evType === "encrypted_usage") {
        const k = event["k"]
        if (typeof k !== "number" || !Number.isInteger(k) || k !== expectedK) {
          throw new OaciStreamVerificationError(
            "CHUNK_SEQUENCE_MISMATCH",
            `Expected OACI chunk index k=${expectedK}, received k=${String(k)}`
          )
        }
        const isFinal = evType === "encrypted_usage" || event["is_final"] === true
        if (encryptedUsage !== null) {
          throw new OaciStreamVerificationError(
            "DUPLICATE_TERMINAL_USAGE",
            `Received unexpected OACI frame k=${k} after terminal encrypted_usage`
          )
        }

        const rawFrame = decodeRawResponseFrame(event, sealed.subkeys.nRespPrefix, k)

        let paddedPlaintext: Uint8Array
        try {
          paddedPlaintext = openOaciResponseChunk({
            kResp32: sealed.subkeys.kResp,
            nRespPrefix16: sealed.subkeys.nRespPrefix,
            requestId: sealed.routingAad.request_id,
            chunkIndex: k,
            isFinal,
            frame: rawFrame
          })
        } catch (err) {
          throw new OaciStreamVerificationError(
            "CHUNK_DECRYPT_FAILED",
            `Failed to unseal OACI response chunk k=${k} (is_final=${String(isFinal)}): ${
              err instanceof Error ? err.message : String(err)
            }`
          )
        }

        let unpadded: Uint8Array
        try {
          unpadded = unpadOaciChunk(paddedPlaintext, sealed.routingAad.pad_bucket_bytes)
        } catch (err) {
          throw new OaciStreamVerificationError(
            "CHUNK_UNPAD_FAILED",
            `Failed to unpad OACI response chunk k=${k}: ${
              err instanceof Error ? err.message : String(err)
            }`
          )
        }

        if (isFinal) {
          computedSealedUsageSha256 = sha256Hex(rawFrame)
          let parsedUsage: unknown
          try {
            parsedUsage = JSON.parse(UTF8_DECODER.decode(unpadded))
          } catch {
            throw new OaciStreamVerificationError(
              "MALFORMED_STREAM_EVENT",
              "Failed to decode terminal encrypted_usage JSON payload"
            )
          }
          if (typeof parsedUsage !== "object" || parsedUsage === null || Array.isArray(parsedUsage)) {
            throw new OaciStreamVerificationError(
              "MALFORMED_STREAM_EVENT",
              "Terminal encrypted_usage payload must be a JSON object"
            )
          }
          encryptedUsage = parsedUsage as OaciEncryptedUsagePayload
        } else {
          framesHasher.update(rawFrame)
          const text = UTF8_DECODER.decode(unpadded)
          const chunkEvent: OaciStreamChunkEvent = { index: k, bytes: unpadded, text }
          chunks.push(chunkEvent)
          expectedK += 1
          if (request.onChunk) {
            await request.onChunk(chunkEvent)
          }
        }
        continue
      }

      throw new OaciStreamVerificationError(
        "MALFORMED_STREAM_EVENT",
        `Unknown OACI stream event type: ${String(evType)}`
      )
    }

    if (encryptedUsage === null || computedSealedUsageSha256 === null) {
      throw new OaciStreamVerificationError(
        "MISSING_TERMINAL_USAGE",
        `OACI stream for ${sealed.routingAad.request_id} ended without terminal encrypted_usage frame`
      )
    }
    if (blindUsage === null) {
      throw new OaciStreamVerificationError(
        "MISSING_BLIND_USAGE_RECEIPT",
        `OACI stream for ${sealed.routingAad.request_id} ended without clear blind_usage receipt`
      )
    }

    // Verify receipt bindings against RoutingAAD & endpoint descriptor
    if (
      blindUsage.request_id !== sealed.routingAad.request_id ||
      !constantTimeHexEqual(blindUsage.routing_aad_sha256, sealed.routingAadSha256) ||
      !constantTimeHexEqual(blindUsage.model_merkle_root, sealed.routingAad.model_merkle_root) ||
      (blindUsage.lora_sha256 ?? null) !== sealed.routingAad.lora_sha256 ||
      blindUsage.at_level !== request.endpoint.verifiedAtLevel ||
      !isOaciAtLevelSufficient(blindUsage.at_level, sealed.routingAad.min_tier) ||
      blindUsage.chunk_count !== expectedK
    ) {
      throw new OaciStreamVerificationError(
        "RECEIPT_BINDING_MISMATCH",
        `OACI blind_usage receipt binding mismatch for request ${sealed.routingAad.request_id}`
      )
    }

    // Verify running frames_sha256 over all raw nonce||ct||tag content frames in order
    const computedFramesSha256 = framesHasher.digestHex()
    if (!HEX64_RE.test(blindUsage.frames_sha256.toLowerCase()) || !constantTimeHexEqual(blindUsage.frames_sha256, computedFramesSha256)) {
      throw new OaciStreamVerificationError(
        "FRAMES_SHA256_MISMATCH",
        `OACI frames_sha256 mismatch: expected ${computedFramesSha256}, receipt reported ${blindUsage.frames_sha256}`
      )
    }

    // Verify sealed_usage_sha256 over terminal encrypted_usage raw frame
    if (
      !HEX64_RE.test(blindUsage.sealed_usage_sha256.toLowerCase()) ||
      !constantTimeHexEqual(blindUsage.sealed_usage_sha256, computedSealedUsageSha256)
    ) {
      throw new OaciStreamVerificationError(
        "SEALED_USAGE_SHA256_MISMATCH",
        `OACI sealed_usage_sha256 mismatch: expected ${computedSealedUsageSha256}, receipt reported ${blindUsage.sealed_usage_sha256}`
      )
    }

    // Verify clear blind_usage counts match decrypted encrypted_usage payload
    if (
      blindUsage.prompt_tokens !== encryptedUsage.prompt_tokens ||
      blindUsage.completion_tokens !== encryptedUsage.completion_tokens ||
      blindUsage.cached_tokens !== encryptedUsage.cached_tokens ||
      blindUsage.finish_reason !== encryptedUsage.finish_reason
    ) {
      throw new OaciStreamVerificationError(
        "USAGE_CONSISTENCY_MISMATCH",
        "OACI clear blind_usage receipt disagrees with decrypted encrypted_usage payload"
      )
    }

    // Verify optional encrypted logit_commit_payload against blind_usage.logit_commit_sha256 (RFC-002 §9)
    let logitCommitBytes: Uint8Array | null = null
    const auditRequested = sealed.routingAad.logit_audit_positions.length > 0
    if (auditRequested || blindUsage.logit_commit_sha256 !== null) {
      if (
        typeof blindUsage.logit_commit_sha256 !== "string" ||
        !HEX64_RE.test(blindUsage.logit_commit_sha256.toLowerCase())
      ) {
        throw new OaciStreamVerificationError(
          "LOGIT_COMMIT_MISMATCH",
          "OACI logit audit requested but blind_usage.logit_commit_sha256 is missing or malformed"
        )
      }
      if (
        typeof encryptedUsage.logit_commit_payload !== "string" ||
        encryptedUsage.logit_commit_payload.length === 0
      ) {
        throw new OaciStreamVerificationError(
          "LOGIT_COMMIT_MISMATCH",
          "OACI logit audit requested but encrypted_usage.logit_commit_payload is missing"
        )
      }
      logitCommitBytes = base64ToBytes(encryptedUsage.logit_commit_payload)
      const computedLogitSha256 = sha256Hex(logitCommitBytes)
      if (!constantTimeHexEqual(computedLogitSha256, blindUsage.logit_commit_sha256)) {
        throw new OaciStreamVerificationError(
          "LOGIT_COMMIT_MISMATCH",
          `OACI logit_commit_sha256 mismatch: expected ${computedLogitSha256}, receipt reported ${blindUsage.logit_commit_sha256}`
        )
      }
    }

    // Verify hardware signature over canonical length-prefixed blind_usage transcript if verifier supplied
    let receiptSignatureVerified = false
    if (request.verifyReceiptSignature) {
      const transcript = buildOaciUsageSigningTranscript(blindUsage)
      const sigBytes = blindUsageSigB64 ? base64ToBytes(blindUsageSigB64) : null
      receiptSignatureVerified = Boolean(
        await request.verifyReceiptSignature({
          transcript,
          signature: sigBytes,
          receipt: blindUsage
        })
      )
      if (!receiptSignatureVerified) {
        throw new OaciStreamVerificationError(
          "RECEIPT_SIGNATURE_INVALID",
          `OACI blind_usage receipt signature verification failed for request ${sealed.routingAad.request_id}`
        )
      }
    }

    return {
      requestId: sealed.routingAad.request_id,
      routingAad: sealed.routingAad,
      routingAadSha256: sealed.routingAadSha256,
      usedHwPsk: sealed.usedHwPsk,
      chunks,
      text: chunks.map((c) => c.text).join(""),
      encryptedUsage,
      blindUsage,
      logitCommitBytes,
      receiptSignatureVerified
    }
  } finally {
    sealed.dispose()
  }
}

export interface OaciClientOptions {
  readonly defaultRequireCnsa?: boolean | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly verifyReceiptSignature?: OaciReceiptSignatureVerifier | undefined
  readonly verifyRefusalSignature?: OaciRefusalSignatureVerifier | undefined
}

/** Stateful OACI v1 blind inference client with bounded anti-replay `request_id` tracking. */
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
      provider: input.provider ?? this.options.provider,
      seenRequestIds: this.seenRequestIds
    })
  }

  async infer(
    request: Omit<OaciBlindInferenceRequest, "fetchImpl"> & {
      readonly fetchImpl?: typeof globalThis.fetch | undefined
    }
  ): Promise<OaciBlindInferenceResult> {
    return streamOaciBlindInference(
      {
        ...request,
        requireCnsa: request.requireCnsa ?? this.options.defaultRequireCnsa,
        provider: request.provider ?? this.options.provider,
        fetchImpl: request.fetchImpl ?? this.options.fetchImpl,
        verifyReceiptSignature:
          request.verifyReceiptSignature ?? this.options.verifyReceiptSignature,
        verifyRefusalSignature:
          request.verifyRefusalSignature ?? this.options.verifyRefusalSignature
      },
      this.seenRequestIds
    )
  }
}
