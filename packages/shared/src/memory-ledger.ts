/**
 * Pure hash-chained memory ledger logic, fail-closed secret scanner, BM25 ranking,
 * and wire schemas shared across server stores, REST APIs, and tests.
 *
 * Pure ES2022 + Effect Schema (zero Node/WebCrypto dependency — safe in Node,
 * browsers, Edge, and Convex V8 isolates). Keep semantics 1:1 aligned with
 * `confect/shared/memory.ts` and `coax/lib/agent/engine/memory.coax`.
 */
import * as Schema from "effect/Schema"
import {
  applyCalibrationMap,
  type BinnedCalibrationMapV1
} from "./decision-calibration.ts"
import {
  evaluateBoolThreshold,
  resolveDecisionThreshold,
  type DecisionBlock
} from "./decision-settings.ts"

export const MEMORY_GENESIS_DIGEST = "0".repeat(64)
export const MEMORY_UNBOUNDED_UNTIL_MS = 9_007_199_254_740_991
export const MEMORY_MAX_KEY_LEN = 200
export const MEMORY_MAX_OWNER_KEY_LEN = 200
export const MEMORY_MAX_TEXT_LEN = 16_000
export const MEMORY_MAX_SOURCE_REF_LEN = 512
export const MEMORY_DEFAULT_SEARCH_LIMIT = 50
export const MEMORY_MAX_SEARCH_LIMIT = 200
export const MEMORY_PREDICATE_CONFIDENCE_THRESHOLD = 0.7
export const MEMORY_MAX_PREDICATE_ITEMS = 32
export const MEMORY_MAX_PREDICATE_TOKEN_LEN = 128
export const MEMORY_MAX_INFERRED_WHY_LEN = 512

// ---- Pure Synchronous FIPS 180-4 SHA-256 ----

const textEncoder = new TextEncoder()

const utf8ByteLength = (value: string): number => textEncoder.encode(value).byteLength

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export const memorySha256Hex = (input: string): string => {
  const bytes = textEncoder.encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80

  const view = new DataView(padded.buffer)
  const hi = Math.floor(bitLen / 0x100000000)
  const lo = bitLen >>> 0
  view.setUint32(paddedLen - 8, hi, false)
  view.setUint32(paddedLen - 4, lo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("")
}

// ---- Domain Schemas ----

export const MemoryScopeSchema = Schema.Literals([
  "session",
  "user",
  "project",
  "team"
])
export type MemoryScope = typeof MemoryScopeSchema.Type

export const MemoryOpSchema = Schema.Literals(["remember", "revise", "forget"])
export type MemoryOp = typeof MemoryOpSchema.Type

export const MemoryReasonSchema = Schema.Literals([
  "none",
  "correction",
  "update",
  "resolve"
])
export type MemoryReason = typeof MemoryReasonSchema.Type

export const MemoryReviseReasonSchema = Schema.Literals([
  "correction",
  "update",
  "resolve"
])
export type MemoryReviseReason = typeof MemoryReviseReasonSchema.Type

export const MemorySourceKindSchema = Schema.Literals(["event", "cite"])
export type MemorySourceKind = typeof MemorySourceKindSchema.Type

export const MemoryFactStateSchema = Schema.Literals([
  "current",
  "conflict",
  "superseded",
  "forgotten"
])
export type MemoryFactState = typeof MemoryFactStateSchema.Type

export const MemoryVerifyStatusSchema = Schema.Literals([
  "ok",
  "shape",
  "sequence",
  "link",
  "content",
  "digest",
  "redacted",
  "exposed"
])
export type MemoryVerifyStatus = typeof MemoryVerifyStatusSchema.Type

export const MemoryScopeTargetSchema = Schema.Struct({
  scope: MemoryScopeSchema,
  ownerKey: Schema.String
})
export type MemoryScopeTarget = typeof MemoryScopeTargetSchema.Type

export const MemoryGeneralizationScope = Schema.Literals([
  "narrow_instance",
  "predicate_scoped",
  "role_wide",
  "team_wide"
])
export type MemoryGeneralizationScope = typeof MemoryGeneralizationScope.Type
export const MemoryGeneralizationScopeSchema = MemoryGeneralizationScope

export const MemoryFeedbackKind = Schema.Literals([
  "explicit_correction",
  "implicit_draft_diff",
  "implicit_action_rejection",
  "implicit_human_takeover",
  "implicit_ambient_silence"
])
export type MemoryFeedbackKind = typeof MemoryFeedbackKind.Type
export const MemoryFeedbackKindSchema = MemoryFeedbackKind

export const MemoryApplicabilityPredicate = Schema.Struct({
  audiences: Schema.Array(Schema.String),
  surfaces: Schema.Array(Schema.String),
  taskKinds: Schema.Array(Schema.String),
  channelIds: Schema.Array(Schema.String),
  inferredWhy: Schema.String,
  generalizationScope: MemoryGeneralizationScope,
  confidence: Schema.Number,
  evidenceEventIds: Schema.Array(Schema.String),
  feedbackKind: MemoryFeedbackKind
})
export type MemoryApplicabilityPredicate = typeof MemoryApplicabilityPredicate.Type
export const MemoryApplicabilityPredicateSchema = MemoryApplicabilityPredicate

export const MemoryTurnContextDescriptor = Schema.Struct({
  audienceTags: Schema.Array(Schema.String),
  surface: Schema.optional(Schema.String),
  taskKind: Schema.optional(Schema.String),
  channelId: Schema.optional(Schema.String),
  operatorId: Schema.optional(Schema.String)
})
export type MemoryTurnContextDescriptor = typeof MemoryTurnContextDescriptor.Type
export const MemoryTurnContextDescriptorSchema = MemoryTurnContextDescriptor

export const MemoryEventRecordSchema = Schema.Struct({
  accountId: Schema.String,
  sequence: Schema.Number,
  op: MemoryOpSchema,
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
  text: Schema.String,
  redacted: Schema.Boolean,
  reason: MemoryReasonSchema,
  sourceKind: MemorySourceKindSchema,
  sourceRef: Schema.String,
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  citationRef: Schema.optional(Schema.String),
  predicate: Schema.optional(MemoryApplicabilityPredicate),
  validFromMs: Schema.Number,
  validUntilMs: Schema.Number,
  contentDigest: Schema.String,
  previousDigest: Schema.String,
  digest: Schema.String,
  createdMs: Schema.Number
})
export type MemoryEventRecord = typeof MemoryEventRecordSchema.Type

export const MemoryFactRecordSchema = Schema.Struct({
  factId: Schema.String,
  accountId: Schema.String,
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
  version: Schema.Number,
  text: Schema.String,
  state: MemoryFactStateSchema,
  reason: MemoryReasonSchema,
  eventSeq: Schema.Number,
  supersededBySeq: Schema.optional(Schema.Number),
  supersededByMemoryId: Schema.optional(Schema.String),
  sourceKind: MemorySourceKindSchema,
  sourceRef: Schema.String,
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  citationRef: Schema.optional(Schema.String),
  predicate: Schema.optional(MemoryApplicabilityPredicate),
  validFromMs: Schema.Number,
  validUntilMs: Schema.Number,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type MemoryFactRecord = typeof MemoryFactRecordSchema.Type

export const MemoryConflictVersionSchema = Schema.Struct({
  factId: Schema.String,
  version: Schema.Number,
  text: Schema.String,
  eventSeq: Schema.Number,
  updatedMs: Schema.Number
})
export type MemoryConflictVersion = typeof MemoryConflictVersionSchema.Type

export const MemoryConflictSummarySchema = Schema.Struct({
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
  versions: Schema.Array(MemoryConflictVersionSchema)
})
export type MemoryConflictSummary = typeof MemoryConflictSummarySchema.Type

export const RankedMemoryFactSchema = Schema.Struct({
  fact: MemoryFactRecordSchema,
  score: Schema.Number
})
export type RankedMemoryFact = typeof RankedMemoryFactSchema.Type

export const MemoryWriteReceiptSchema = Schema.Struct({
  ok: Schema.Literal(true),
  op: Schema.Literals(["remember", "revise"]),
  fact: MemoryFactRecordSchema,
  event: MemoryEventRecordSchema,
  conflict: Schema.Boolean,
  conflictingFactIds: Schema.Array(Schema.String),
  supersededFactIds: Schema.Array(Schema.String),
  digestPrefix: Schema.String
})
export type MemoryWriteReceipt = typeof MemoryWriteReceiptSchema.Type

export const MemoryForgetReceiptSchema = Schema.Struct({
  ok: Schema.Literal(true),
  op: Schema.Literal("forget"),
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
  event: MemoryEventRecordSchema,
  redactedEventCount: Schema.Number,
  forgottenFactCount: Schema.Number,
  chainVerified: Schema.Boolean,
  digestPrefix: Schema.String
})
export type MemoryForgetReceipt = typeof MemoryForgetReceiptSchema.Type

export const MemorySearchResultSchema = Schema.Struct({
  facts: Schema.Array(RankedMemoryFactSchema),
  conflicts: Schema.Array(MemoryConflictSummarySchema),
  conflictKeys: Schema.Array(Schema.String),
  totalActive: Schema.Number
})
export type MemorySearchResult = typeof MemorySearchResultSchema.Type

export const MemoryChainVerificationSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: MemoryVerifyStatusSchema,
  index: Schema.Number,
  checkedCount: Schema.Number,
  redactedCount: Schema.Number,
  headDigest: Schema.String,
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  reason: Schema.optional(Schema.String)
})
export type MemoryChainVerification = typeof MemoryChainVerificationSchema.Type

// ---- HTTP Request Schemas ----

export const RememberMemoryFactRequest = Schema.Struct({
  scope: MemoryScopeSchema,
  ownerKey: Schema.optional(Schema.String),
  key: Schema.String,
  text: Schema.String,
  sourceKind: Schema.optional(MemorySourceKindSchema),
  sourceRef: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  citationRef: Schema.optional(Schema.String),
  predicate: Schema.optional(MemoryApplicabilityPredicate),
  validFromMs: Schema.optional(Schema.Number),
  validUntilMs: Schema.optional(Schema.Number),
  ttlMs: Schema.optional(Schema.Number),
  nowMs: Schema.optional(Schema.Number)
})
export type RememberMemoryFactRequest = typeof RememberMemoryFactRequest.Type

export const ReviseMemoryFactRequest = Schema.Struct({
  scope: MemoryScopeSchema,
  ownerKey: Schema.optional(Schema.String),
  key: Schema.String,
  text: Schema.String,
  reason: MemoryReviseReasonSchema,
  sourceKind: Schema.optional(MemorySourceKindSchema),
  sourceRef: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  citationRef: Schema.optional(Schema.String),
  predicate: Schema.optional(MemoryApplicabilityPredicate),
  validFromMs: Schema.optional(Schema.Number),
  validUntilMs: Schema.optional(Schema.Number),
  ttlMs: Schema.optional(Schema.Number),
  nowMs: Schema.optional(Schema.Number)
})
export type ReviseMemoryFactRequest = typeof ReviseMemoryFactRequest.Type

export const ForgetMemoryFactRequest = Schema.Struct({
  scope: MemoryScopeSchema,
  ownerKey: Schema.optional(Schema.String),
  key: Schema.String,
  sourceRef: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.String),
  sourceTurnId: Schema.optional(Schema.String),
  nowMs: Schema.optional(Schema.Number)
})
export type ForgetMemoryFactRequest = typeof ForgetMemoryFactRequest.Type

// ---- Fail-Closed Secret Scanner ----

interface SecretRule {
  readonly name: string
  readonly pattern: RegExp
}

const SECRET_RULES: ReadonlyArray<SecretRule> = [
  {
    name: "pem_private_key",
    pattern: /-----BEGIN\s+[A-Z0-9 -]*PRIVATE\s+KEY-----/i
  },
  {
    name: "pem_private_key_header",
    pattern: /-----BEGIN\s+(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP)\s+PRIVATE\s+KEY/i
  },
  {
    name: "anthropic_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]*/
  },
  {
    name: "stripe_api_key",
    pattern: /(?<![A-Za-z0-9_])(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]*/
  },
  {
    name: "provider_api_key_prefixed",
    pattern: /(?<![A-Za-z0-9_-])sk-(?:proj|live|test|or|svcacct|admin)-[A-Za-z0-9_-]*/
  },
  {
    name: "provider_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,}\b/
  },
  {
    name: "aws_access_key",
    pattern: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{0,20}(?![a-z])/
  },
  {
    name: "aws_sts_key",
    pattern: /(?<![A-Za-z0-9])ASIA[0-9A-Z]{16}(?![A-Za-z0-9])/
  },
  {
    name: "github_token",
    pattern: /(?<![A-Za-z0-9_])(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]*/
  },
  {
    name: "slack_token",
    pattern: /(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]+/
  },
  {
    name: "nostr_private_key",
    pattern: /(?<![A-Za-z0-9])nsec1[0-9a-z]{8,}/
  },
  {
    name: "google_api_key",
    pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/
  },
  {
    name: "bearer_token",
    pattern:
      /(?:\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{6,}|\bBearer\s+(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{20,})/i
  }
]

export type SecretScanResult =
  | { readonly hasSecret: false }
  | { readonly hasSecret: true; readonly rule: string }

export const scanMemorySecret = (value: string): SecretScanResult => {
  if (value.length === 0) return { hasSecret: false }
  for (const rule of SECRET_RULES) {
    if (rule.pattern.test(value)) {
      return { hasSecret: true, rule: rule.name }
    }
  }
  return { hasSecret: false }
}

export type MemoryWriteSecretCheck =
  | { readonly ok: true }
  | {
    readonly ok: false
    readonly field: string
    readonly rule: string
    readonly reason: string
  }

export const scanMemoryWriteForSecrets = (fields: {
  readonly key?: string | undefined
  readonly text?: string | undefined
  readonly sourceRef?: string | undefined
  readonly citationRef?: string | undefined
  readonly predicate?: MemoryApplicabilityPredicate | undefined
}): MemoryWriteSecretCheck => {
  const checks: Array<readonly [string, string | undefined]> = [
    ["key", fields.key],
    ["text", fields.text],
    ["sourceRef", fields.sourceRef],
    ["citationRef", fields.citationRef]
  ]
  if (fields.predicate !== undefined) {
    checks.push(["predicate.inferredWhy", fields.predicate.inferredWhy])
    for (const v of fields.predicate.audiences) {
      checks.push(["predicate.audiences", v])
    }
    for (const v of fields.predicate.surfaces) {
      checks.push(["predicate.surfaces", v])
    }
    for (const v of fields.predicate.taskKinds) {
      checks.push(["predicate.taskKinds", v])
    }
    for (const v of fields.predicate.channelIds) {
      checks.push(["predicate.channelIds", v])
    }
    for (const v of fields.predicate.evidenceEventIds) {
      checks.push(["predicate.evidenceEventIds", v])
    }
  }
  for (const [field, value] of checks) {
    if (value === undefined || value.length === 0) continue
    const scanned = scanMemorySecret(value)
    if (scanned.hasSecret) {
      return {
        ok: false,
        field,
        rule: scanned.rule,
        reason: `Secret material detected in memory ${field} (rule: ${scanned.rule}). Refusing to persist.`
      }
    }
  }
  return { ok: true }
}

// ---- Predicate-Scoped Applicability Helpers (Phase O3) ----

const normalizePredicateAxisValues = (
  values: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of values) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    const lowered = trimmed.toLowerCase()
    if (!seen.has(lowered)) {
      seen.add(lowered)
      out.push(trimmed)
    }
  }
  return out
}

const isAxisWildcard = (values: ReadonlyArray<string>): boolean => {
  if (values.length === 0) return true
  return values.some((v) => v.trim() === "*")
}

const hasAnyConcretePredicateAxis = (
  predicate: Pick<
    MemoryApplicabilityPredicate,
    "audiences" | "surfaces" | "taskKinds" | "channelIds"
  >
): boolean =>
  !isAxisWildcard(predicate.audiences) ||
  !isAxisWildcard(predicate.surfaces) ||
  !isAxisWildcard(predicate.taskKinds) ||
  !isAxisWildcard(predicate.channelIds)

/**
 * Clamps confidence into `[0, 1]` and fails closed against over-generalization:
 * whenever `confidence < 0.70`, `generalizationScope` is NEVER allowed to be
 * `team_wide` or `role_wide`, falling back to `predicate_scoped` (when concrete
 * axes exist) or `narrow_instance` (when no specific axis is bound).
 */
export const clampConfidenceGeneralizationScope = (
  predicate: MemoryApplicabilityPredicate,
  options?: {
    readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
    readonly calibration?: {
      readonly map: BinnedCalibrationMapV1
      readonly modelIdentity: string
      readonly questionSetDigest: string
      readonly minSamples?: number | undefined
    } | undefined
  }
): MemoryApplicabilityPredicate => {
  const rawConfidence = Number.isFinite(predicate.confidence)
    ? predicate.confidence
    : 0
  const confidence = Math.max(0, Math.min(1, Math.round(rawConfidence * 10_000) / 10_000))
  const audiences = normalizePredicateAxisValues(predicate.audiences)
  const surfaces = normalizePredicateAxisValues(predicate.surfaces)
  const taskKinds = normalizePredicateAxisValues(predicate.taskKinds)
  const channelIds = normalizePredicateAxisValues(predicate.channelIds)
  const evidenceEventIds = normalizePredicateAxisValues(predicate.evidenceEventIds)
  const inferredWhy = predicate.inferredWhy.trim()

  const threshold = resolveDecisionThreshold(
    "memory.predicate.generalize",
    options?.decisionOverrides
  )
  let allowGeneralization = false
  if (options?.calibration) {
    const cal = applyCalibrationMap(options.calibration.map, {
      modelIdentity: options.calibration.modelIdentity,
      questionSetDigest: options.calibration.questionSetDigest,
      rawProbability: confidence,
      ...(options.calibration.minSamples !== undefined
        ? { minSamples: options.calibration.minSamples }
        : {})
    })
    allowGeneralization = cal.ok && evaluateBoolThreshold(cal.calibratedProbability, threshold)
  } else {
    allowGeneralization = evaluateBoolThreshold(confidence, threshold)
  }

  const normalizedAxes = { audiences, surfaces, taskKinds, channelIds }
  let generalizationScope: MemoryGeneralizationScope = predicate.generalizationScope
  if (!allowGeneralization) {
    if (generalizationScope === "narrow_instance") {
      generalizationScope = "narrow_instance"
    } else if (hasAnyConcretePredicateAxis(normalizedAxes)) {
      generalizationScope = "predicate_scoped"
    } else {
      generalizationScope = "narrow_instance"
    }
  }

  return {
    audiences,
    surfaces,
    taskKinds,
    channelIds,
    inferredWhy,
    generalizationScope,
    confidence,
    evidenceEventIds,
    feedbackKind: predicate.feedbackKind
  }
}

export const validateMemoryPredicate = (
  rawPredicate: MemoryApplicabilityPredicate
):
  | { readonly ok: true; readonly predicate: MemoryApplicabilityPredicate }
  | { readonly ok: false; readonly reason: string } => {
  const predicate = clampConfidenceGeneralizationScope(rawPredicate)
  if (predicate.inferredWhy.length > MEMORY_MAX_INFERRED_WHY_LEN) {
    return {
      ok: false,
      reason: `Memory predicate inferredWhy must be at most ${MEMORY_MAX_INFERRED_WHY_LEN} characters.`
    }
  }
  if (predicate.inferredWhy.includes("\0")) {
    return {
      ok: false,
      reason: "Memory predicate inferredWhy must not contain NUL bytes."
    }
  }
  const arrays: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["audiences", predicate.audiences],
    ["surfaces", predicate.surfaces],
    ["taskKinds", predicate.taskKinds],
    ["channelIds", predicate.channelIds],
    ["evidenceEventIds", predicate.evidenceEventIds]
  ]
  for (const [name, list] of arrays) {
    if (list.length > MEMORY_MAX_PREDICATE_ITEMS) {
      return {
        ok: false,
        reason: `Memory predicate ${name} may contain at most ${MEMORY_MAX_PREDICATE_ITEMS} entries.`
      }
    }
    for (const item of list) {
      if (item.length > MEMORY_MAX_PREDICATE_TOKEN_LEN || /[\0\r\n]/.test(item)) {
        return {
          ok: false,
          reason: `Memory predicate ${name} contains an invalid token.`
        }
      }
    }
  }
  return { ok: true, predicate }
}

const matchesPredicateAxis = (
  required: ReadonlyArray<string>,
  actualValues: ReadonlyArray<string>
): boolean => {
  const normRequired = required
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v.length > 0)
  if (normRequired.length === 0 || normRequired.includes("*")) {
    return true
  }
  const normActual = actualValues
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v.length > 0)
  if (normActual.length === 0) {
    return false
  }
  return normRequired.some((req) => normActual.includes(req))
}

/**
 * Pure deterministic predicate-gated applicability match.
 * - Unscoped facts (`predicate === undefined`) always match for 100% backward compatibility.
 * - Every non-wildcard axis (`audiences`, `surfaces`, `taskKinds`, `channelIds`) must match
 *   the active `turnContext` (logical AND across axes; logical OR within an axis).
 * - Fails closed when a non-wildcard axis is specified and `turnContext` lacks that axis.
 */
export const matchesMemoryApplicabilityPredicate = (
  predicate: MemoryApplicabilityPredicate | undefined,
  turnContext: MemoryTurnContextDescriptor | undefined
): boolean => {
  if (predicate === undefined) return true
  const clamped = clampConfidenceGeneralizationScope(predicate)
  if (
    clamped.generalizationScope === "narrow_instance" &&
    !hasAnyConcretePredicateAxis(clamped)
  ) {
    return false
  }
  const actualAudiences = turnContext?.audienceTags ?? []
  const actualSurfaces =
    turnContext?.surface !== undefined && turnContext.surface.trim().length > 0
      ? [turnContext.surface]
      : []
  const actualTaskKinds =
    turnContext?.taskKind !== undefined && turnContext.taskKind.trim().length > 0
      ? [turnContext.taskKind]
      : []
  const actualChannelIds =
    turnContext?.channelId !== undefined && turnContext.channelId.trim().length > 0
      ? [turnContext.channelId]
      : []

  return (
    matchesPredicateAxis(clamped.audiences, actualAudiences) &&
    matchesPredicateAxis(clamped.surfaces, actualSurfaces) &&
    matchesPredicateAxis(clamped.taskKinds, actualTaskKinds) &&
    matchesPredicateAxis(clamped.channelIds, actualChannelIds)
  )
}

/**
 * Deterministically filters out facts whose applicability predicate does not
 * match the active turn context — designed to run strictly BEFORE BM25 or
 * vector similarity ranking.
 */
export const filterMemoryFactsByPredicate = <
  T extends { readonly predicate?: MemoryApplicabilityPredicate | undefined }
>(
  facts: ReadonlyArray<T>,
  turnContext: MemoryTurnContextDescriptor | undefined
): ReadonlyArray<T> =>
  facts.filter((fact) => matchesMemoryApplicabilityPredicate(fact.predicate, turnContext))

const formatAxisBadgeToken = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed === "*" || trimmed.length === 0) return ""
  const withoutPrefix = trimmed.includes(":")
    ? trimmed.slice(trimmed.indexOf(":") + 1)
    : trimmed
  const lower = withoutPrefix.toLowerCase()
  const known: Record<string, string> = {
    ceo: "CEO",
    cto: "CTO",
    cfo: "CFO",
    vp: "VP",
    email_outbound: "Outbound Email",
    email_inbound: "Inbound Email",
    slack_public: "Slack Public",
    slack_dm: "Slack DM",
    slack_action_card: "Action Card",
    pr_comment: "PR Comment",
    status_update: "Status Update",
    rfc_review: "RFC Review",
    incident_triage: "Incident Triage"
  }
  if (known[lower] !== undefined) return known[lower]!
  return withoutPrefix
    .split(/[_-]+/)
    .filter((p) => p.length > 0)
    .map((p) => p.slice(0, 1).toUpperCase() + p.slice(1))
    .join(" ")
}

/**
 * Formats a `MemoryApplicabilityPredicate` into concise display badges
 * (e.g. `["CEO", "Outbound Email", "Status Update"]`).
 */
export const formatPredicateScopeBadges = (
  predicate: MemoryApplicabilityPredicate
): ReadonlyArray<string> => {
  const rawTokens = [
    ...predicate.audiences,
    ...predicate.surfaces,
    ...predicate.taskKinds,
    ...predicate.channelIds.map((ch) => (ch.startsWith("#") ? ch : `#${ch}`))
  ]
  const seen = new Set<string>()
  const badges: Array<string> = []
  for (const token of rawTokens) {
    const label = formatAxisBadgeToken(token)
    if (label.length === 0) continue
    const key = label.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      badges.push(label)
    }
  }
  return badges
}

// ---- Validation Helpers ----

export const validateTeamMemoryKey = (key: string): boolean => {
  if (key.length === 0 || key.startsWith("/")) return false
  if (key.includes("\0") || key.includes("\\") || key.includes("%")) return false
  if (key.includes("..")) return false
  return true
}

export const validateMemoryKey = (
  scope: MemoryScope,
  rawKey: string
):
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly reason: string } => {
  const key = rawKey.trim()
  if (key.length === 0 || key.length > MEMORY_MAX_KEY_LEN) {
    return {
      ok: false,
      reason: `Memory key must be between 1 and ${MEMORY_MAX_KEY_LEN} characters.`
    }
  }
  if (/[\0\r\n]/.test(key)) {
    return {
      ok: false,
      reason: "Memory key must not contain control characters or newlines."
    }
  }
  if (scope === "team" && !validateTeamMemoryKey(key)) {
    return {
      ok: false,
      reason: 'Team memory key must not start with "/" or contain "\\", "%", or "..".'
    }
  }
  return { ok: true, key }
}

export const resolveMemoryOwnerKey = (
  accountId: string,
  scope: MemoryScope,
  rawOwnerKey?: string | undefined
):
  | { readonly ok: true; readonly ownerKey: string }
  | { readonly ok: false; readonly reason: string } => {
  const candidate = (rawOwnerKey ?? "").trim()
  const ownerKey =
    candidate.length > 0 ? candidate : scope === "user" ? accountId.trim() : ""
  if (ownerKey.length === 0 || ownerKey.length > MEMORY_MAX_OWNER_KEY_LEN) {
    return {
      ok: false,
      reason: `Memory ownerKey is required for scope "${scope}" and must be 1-${MEMORY_MAX_OWNER_KEY_LEN} characters.`
    }
  }
  if (/[\0\r\n]/.test(ownerKey)) {
    return {
      ok: false,
      reason: "Memory ownerKey must not contain control characters or newlines."
    }
  }
  return { ok: true, ownerKey }
}

export const validateMemoryText = (
  rawText: string
):
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string } => {
  const text = rawText.trim()
  if (text.length === 0 || text.length > MEMORY_MAX_TEXT_LEN) {
    return {
      ok: false,
      reason: `Memory text must be between 1 and ${MEMORY_MAX_TEXT_LEN} characters.`
    }
  }
  if (text.includes("\0")) {
    return {
      ok: false,
      reason: "Memory text must not contain NUL bytes."
    }
  }
  return { ok: true, text }
}

export const validateMemoryValidityWindow = (params: {
  readonly validFromMs?: number | undefined
  readonly validUntilMs?: number | undefined
  readonly ttlMs?: number | undefined
  readonly nowMs: number
}):
  | {
    readonly ok: true
    readonly validFromMs: number
    readonly validUntilMs: number
  }
  | { readonly ok: false; readonly reason: string } => {
  const validFromMs =
    params.validFromMs !== undefined ? Math.floor(params.validFromMs) : 0
  let validUntilMs: number
  if (params.validUntilMs !== undefined) {
    validUntilMs = Math.floor(params.validUntilMs)
  } else if (params.ttlMs !== undefined) {
    if (!Number.isFinite(params.ttlMs) || params.ttlMs <= 0) {
      return {
        ok: false,
        reason: "Memory ttlMs must be a positive finite number."
      }
    }
    const base = params.validFromMs !== undefined ? validFromMs : params.nowMs
    validUntilMs = Math.min(
      MEMORY_UNBOUNDED_UNTIL_MS,
      Math.floor(base + params.ttlMs)
    )
  } else {
    validUntilMs = MEMORY_UNBOUNDED_UNTIL_MS
  }

  if (
    !Number.isFinite(validFromMs) ||
    !Number.isFinite(validUntilMs) ||
    validFromMs < 0 ||
    validUntilMs <= validFromMs ||
    validUntilMs > MEMORY_UNBOUNDED_UNTIL_MS
  ) {
    return {
      ok: false,
      reason: "Invalid memory validity window: require 0 <= validFromMs < validUntilMs."
    }
  }
  return { ok: true, validFromMs, validUntilMs }
}

export const deriveMemorySourceRef = (params: {
  readonly sourceKind: MemorySourceKind
  readonly sourceRef?: string | undefined
  readonly sourceConversationId?: string | undefined
  readonly sourceTurnId?: string | undefined
  readonly citationRef?: string | undefined
}):
  | { readonly ok: true; readonly sourceRef: string }
  | { readonly ok: false; readonly reason: string } => {
  const explicit = (params.sourceRef ?? "").trim()
  const cite = (params.citationRef ?? "").trim()
  const conv = (params.sourceConversationId ?? "").trim()
  const turn = (params.sourceTurnId ?? "").trim()

  let resolved = explicit
  if (resolved.length === 0) {
    if (params.sourceKind === "cite" && cite.length > 0) {
      resolved = cite
    } else {
      const parts = [
        conv.length > 0 ? `conv:${conv}` : "",
        turn.length > 0 ? `turn:${turn}` : "",
        cite.length > 0 ? `cite:${cite}` : ""
      ].filter((p) => p.length > 0)
      resolved = parts.join("|")
    }
  }

  if (params.sourceKind === "cite" && resolved.length === 0) {
    return {
      ok: false,
      reason: 'Facts with sourceKind "cite" require a non-empty citationRef or sourceRef.'
    }
  }
  if (resolved.length > MEMORY_MAX_SOURCE_REF_LEN) {
    return {
      ok: false,
      reason: `Memory sourceRef must be at most ${MEMORY_MAX_SOURCE_REF_LEN} characters.`
    }
  }
  if (resolved.includes("\0")) {
    return {
      ok: false,
      reason: "Memory sourceRef must not contain NUL bytes."
    }
  }
  return { ok: true, sourceRef: resolved }
}

// ---- SHA-256 Hash Chain & Verification ----

export interface MemoryEventDigestInput {
  readonly accountId: string
  readonly sequence: number
  readonly op: MemoryOp
  readonly scope: MemoryScope
  readonly ownerKey: string
  readonly key: string
  readonly reason: MemoryReason
  readonly sourceKind: MemorySourceKind
  readonly sourceRef: string
  readonly validFromMs: number
  readonly validUntilMs: number
  readonly contentDigest: string
  readonly previousDigest: string
  readonly createdMs: number
}

export interface MemoryChainEventLike extends MemoryEventDigestInput {
  readonly text: string
  readonly redacted: boolean
  readonly digest: string
  readonly predicate?: MemoryApplicabilityPredicate | undefined
}

export const computeMemoryPredicateDigest = (
  predicate: MemoryApplicabilityPredicate
): string => {
  const canonical = clampConfidenceGeneralizationScope(predicate)
  const payload = [
    "oa-mem-pred-v1",
    canonical.audiences.join(","),
    canonical.surfaces.join(","),
    canonical.taskKinds.join(","),
    canonical.channelIds.join(","),
    canonical.inferredWhy,
    canonical.generalizationScope,
    String(canonical.confidence),
    canonical.evidenceEventIds.join(","),
    canonical.feedbackKind
  ].join("\0")
  return memorySha256Hex(payload)
}

export const computeMemoryContentDigest = (params: {
  readonly key: string
  readonly text: string
  readonly sourceRef: string
  readonly predicate?: MemoryApplicabilityPredicate | undefined
}): string => {
  const keyBytes = utf8ByteLength(params.key)
  const textBytes = utf8ByteLength(params.text)
  const refBytes = utf8ByteLength(params.sourceRef)
  const base = `oa-mem-content-v1\0${keyBytes}:${textBytes}:${refBytes}\0${params.key}\0${params.text}\0${params.sourceRef}`
  if (params.predicate === undefined) {
    return memorySha256Hex(base)
  }
  return memorySha256Hex(`${base}\0pred:${computeMemoryPredicateDigest(params.predicate)}`)
}

export const computeMemoryEventDigest = (
  event: MemoryEventDigestInput
): string => {
  const payload = [
    "oa-mem-event-v1",
    String(event.sequence),
    event.previousDigest,
    event.contentDigest,
    event.accountId,
    event.op,
    event.scope,
    event.ownerKey,
    event.key,
    event.reason,
    event.sourceKind,
    event.sourceRef,
    String(event.validFromMs),
    String(event.validUntilMs),
    String(event.createdMs)
  ].join("\0")
  return memorySha256Hex(payload)
}

export const makeMemoryFactId = (params: {
  readonly accountId: string
  readonly scope: MemoryScope
  readonly ownerKey: string
  readonly key: string
  readonly version: number
  readonly eventSeq: number
}): string => {
  const hash = memorySha256Hex(
    `${params.accountId}\0${params.scope}\0${params.ownerKey}\0${params.key}\0${params.version}\0${params.eventSeq}`
  )
  return `mf_${hash.slice(0, 20)}`
}

export const verifyMemoryEventChain = (
  scope: MemoryScope,
  ownerKey: string,
  events: ReadonlyArray<MemoryChainEventLike>
): MemoryChainVerification => {
  let previousDigest = MEMORY_GENESIS_DIGEST
  let redactedCount = 0

  for (let i = 0; i < events.length; i++) {
    const e = events[i]!

    if (
      e.key.length === 0 ||
      e.scope !== scope ||
      e.ownerKey !== ownerKey ||
      e.validFromMs < 0 ||
      e.validUntilMs <= e.validFromMs ||
      (e.op === "forget" && e.text.length > 0)
    ) {
      return {
        ok: false,
        status: "shape",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Malformed memory event at index ${i}.`
      }
    }

    if (e.sequence !== i) {
      return {
        ok: false,
        status: "sequence",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Sequence mismatch at index ${i}: expected ${i}, found ${e.sequence}.`
      }
    }

    if (e.previousDigest !== previousDigest) {
      return {
        ok: false,
        status: "link",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Broken hash chain link at sequence ${i}.`
      }
    }

    let forgottenLater = false
    if (e.op !== "forget") {
      for (let k = i + 1; k < events.length; k++) {
        const later = events[k]!
        if (
          later.op === "forget" &&
          later.scope === e.scope &&
          later.ownerKey === e.ownerKey &&
          later.key === e.key
        ) {
          forgottenLater = true
          break
        }
      }
    }

    if (e.redacted !== forgottenLater) {
      const status: MemoryVerifyStatus = forgottenLater ? "exposed" : "redacted"
      return {
        ok: false,
        status,
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: forgottenLater
          ? `Forgotten memory event at sequence ${i} is not marked redacted.`
          : `Unforgotten memory event at sequence ${i} is spuriously marked redacted.`
      }
    }

    if (forgottenLater) {
      if (e.text !== "" || e.predicate !== undefined) {
        return {
          ok: false,
          status: "exposed",
          index: i,
          checkedCount: i,
          redactedCount,
          headDigest: previousDigest,
          scope,
          ownerKey,
          reason: `Forgotten memory event at sequence ${i} still contains readable text or predicate metadata.`
        }
      }
      redactedCount += 1
    } else {
      const expectedContent = computeMemoryContentDigest({
        key: e.key,
        text: e.text,
        sourceRef: e.sourceRef,
        ...(e.predicate !== undefined ? { predicate: e.predicate } : {})
      })
      if (e.contentDigest !== expectedContent) {
        return {
          ok: false,
          status: "content",
          index: i,
          checkedCount: i,
          redactedCount,
          headDigest: previousDigest,
          scope,
          ownerKey,
          reason: `Content digest mismatch at sequence ${i}.`
        }
      }
    }

    const expectedDigest = computeMemoryEventDigest(e)
    if (e.digest !== expectedDigest) {
      return {
        ok: false,
        status: "digest",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Event digest mismatch at sequence ${i}.`
      }
    }

    previousDigest = e.digest
  }

  return {
    ok: true,
    status: "ok",
    index: events.length,
    checkedCount: events.length,
    redactedCount,
    headDigest: previousDigest,
    scope,
    ownerKey
  }
}

// ---- Validity Window, Conflict Grouping, and BM25 Search Ranking ----

export const isFactActiveAt = (
  fact: {
    readonly state: MemoryFactState
    readonly validFromMs: number
    readonly validUntilMs: number
  },
  nowMs: number
): boolean =>
  fact.state === "current" &&
  nowMs >= fact.validFromMs &&
  nowMs < fact.validUntilMs

export interface MemoryConflictFactLike {
  readonly factId: string
  readonly scope: MemoryScope
  readonly ownerKey: string
  readonly key: string
  readonly version: number
  readonly text: string
  readonly state: MemoryFactState
  readonly eventSeq: number
  readonly updatedMs: number
}

export const groupMemoryConflicts = (
  facts: ReadonlyArray<MemoryConflictFactLike>
): {
  readonly conflicts: ReadonlyArray<MemoryConflictSummary>
  readonly conflictKeys: ReadonlyArray<string>
} => {
  const groups = new Map<
    string,
    {
      readonly scope: MemoryScope
      readonly ownerKey: string
      readonly key: string
      readonly versions: Array<MemoryConflictVersion>
    }
  >()

  for (const f of facts) {
    if (f.state !== "conflict") continue
    const slot = `${f.scope}\0${f.ownerKey}\0${f.key}`
    let entry = groups.get(slot)
    if (!entry) {
      entry = {
        scope: f.scope,
        ownerKey: f.ownerKey,
        key: f.key,
        versions: []
      }
      groups.set(slot, entry)
    }
    entry.versions.push({
      factId: f.factId,
      version: f.version,
      text: f.text,
      eventSeq: f.eventSeq,
      updatedMs: f.updatedMs
    })
  }

  const conflicts: Array<MemoryConflictSummary> = Array.from(groups.values())
    .map((g) => ({
      scope: g.scope,
      ownerKey: g.ownerKey,
      key: g.key,
      versions: [...g.versions].sort((a, b) => a.version - b.version)
    }))
    .sort((a, b) => {
      if (a.scope !== b.scope) return a.scope.localeCompare(b.scope)
      if (a.ownerKey !== b.ownerKey) return a.ownerKey.localeCompare(b.ownerKey)
      return a.key.localeCompare(b.key)
    })

  const conflictKeys = Array.from(new Set(conflicts.map((c) => c.key)))
  return { conflicts, conflictKeys }
}

export interface MemorySearchableFact {
  readonly key: string
  readonly text: string
  readonly updatedMs: number
}

export const tokenizeMemoryQuery = (raw: string): ReadonlyArray<string> => {
  const lower = raw.toLowerCase()
  const tokens = lower.match(/[a-z0-9]+/g)
  if (!tokens) return []
  return tokens.filter((t) => t.length > 0)
}

export const rankMemoryFacts = <T extends MemorySearchableFact>(
  facts: ReadonlyArray<T>,
  query: string | undefined,
  limit = MEMORY_DEFAULT_SEARCH_LIMIT
): ReadonlyArray<{ readonly fact: T; readonly score: number }> => {
  const cappedLimit = Math.max(
    1,
    Math.min(MEMORY_MAX_SEARCH_LIMIT, Math.floor(limit))
  )
  const trimmedQuery = (query ?? "").trim()
  if (trimmedQuery.length === 0) {
    return [...facts]
      .sort((a, b) => b.updatedMs - a.updatedMs)
      .slice(0, cappedLimit)
      .map((fact) => ({ fact, score: 1 }))
  }

  const queryTokens = Array.from(new Set(tokenizeMemoryQuery(trimmedQuery)))
  const queryLower = trimmedQuery.toLowerCase()
  if (queryTokens.length === 0) {
    return [...facts]
      .sort((a, b) => b.updatedMs - a.updatedMs)
      .slice(0, cappedLimit)
      .map((fact) => ({ fact, score: 1 }))
  }

  const N = facts.length
  if (N === 0) return []

  const docs = facts.map((fact) => {
    const keyTokens = tokenizeMemoryQuery(fact.key)
    const textTokens = tokenizeMemoryQuery(fact.text)
    const tf = new Map<string, number>()
    for (const tok of keyTokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 2.5)
    }
    for (const tok of textTokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1.0)
    }
    const docLen = keyTokens.length * 2.5 + textTokens.length
    return {
      fact,
      tf,
      docLen: Math.max(1, docLen),
      keyLower: fact.key.toLowerCase(),
      textLower: fact.text.toLowerCase()
    }
  })

  const avgDocLen =
    docs.reduce((sum, d) => sum + d.docLen, 0) / Math.max(1, docs.length)

  const df = new Map<string, number>()
  for (const qTok of queryTokens) {
    let count = 0
    for (const d of docs) {
      if (d.tf.has(qTok) || d.keyLower.includes(qTok) || d.textLower.includes(qTok)) {
        count += 1
      }
    }
    df.set(qTok, count)
  }

  const k1 = 1.2
  const b = 0.75

  const scored: Array<{ readonly fact: T; readonly score: number }> = []
  for (const d of docs) {
    let score = 0
    for (const qTok of queryTokens) {
      const freq = d.tf.get(qTok) ?? 0
      const docFreq = df.get(qTok) ?? 0
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1)
      if (freq > 0) {
        const tfNorm =
          (freq * (k1 + 1)) /
          (freq + k1 * (1 - b + (b * d.docLen) / Math.max(1, avgDocLen)))
        score += idf * tfNorm
      } else if (d.keyLower.includes(qTok)) {
        score += idf * 0.75
      } else if (d.textLower.includes(qTok)) {
        score += idf * 0.35
      }
    }

    if (d.keyLower === queryLower) {
      score += 5.0
    } else if (d.keyLower.includes(queryLower)) {
      score += 2.0
    } else if (d.textLower.includes(queryLower)) {
      score += 1.0
    }

    if (score > 0) {
      scored.push({
        fact: d.fact,
        score: Math.round(score * 10_000) / 10_000
      })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return b.fact.updatedMs - a.fact.updatedMs
  })

  return scored.slice(0, cappedLimit)
}
