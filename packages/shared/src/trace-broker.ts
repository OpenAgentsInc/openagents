/**
 * Shared Effect v4 contracts, deterministic feature/valuation engine, RFC-4122 UUIDv5
 * Spark `TransferId` normalizer, and BIP-340 Schnorr `TraceSaleAgreementV1` (`kind: 31920`)
 * builder & verifier for the Psionic Code v0.4+ Trace Seller & OpenAgents Data Broker.
 *
 * Strictly browser + Node + Bun safe (zero `node:crypto` imports).
 */
import { Schema } from "effect"
import {
  ATIF_TRACE_SOURCES,
  AtifTraceSourceSchema,
  canonicalizeAtifJson,
  parseAndValidateAtif,
  type AtifTraceSource
} from "./atif-traces.ts"
import {
  getPublicKeyHex,
  pubkeyHexToNpub,
  signNostrEvent,
  verifyNostrEvent
} from "./nip-schnorr.ts"
import { bytesToHex, sha256Bytes, sha256Hex, utf8Encode } from "./sha256.ts"
import {
  AtifRedactionSummary,
  SignedNostrEventSchema,
  type SignedNostrEventPayload
} from "./sovereign-identity.ts"

export { ATIF_TRACE_SOURCES, type AtifTraceSource }

export const TRACE_SALE_AGREEMENT_KIND = 31920 as const
export const TRACE_SALE_AGREEMENT_SCHEMA = "openagents.trace-sale-agreement.v1" as const
export const TRACE_PURCHASE_TERMS_VERSION = "2026-12-v1" as const

/**
 * Exact canonical text of `docs/data/TRACE-PURCHASE-TERMS-v1.md` so clients and servers
 * compute the identical `termsSha256` without filesystem drift.
 */
export const TRACE_PURCHASE_TERMS_V1_MARKDOWN = `# OpenAgents Trace Purchase & Data License Terms (\`2026-12-v1\`)

**Terms Version:** \`2026-12-v1\`  
**Buyer:** OpenAgents, Inc. (\`openagents.com\`)

By cryptographically signing an \`openagents.trace-sale-agreement.v1\` (\`kind: 31920\`) event and submitting \`ATIF-v2.0\` trajectory artifacts to the OpenAgents Data Broker, Seller agrees to the following terms:

1. **Grant of Training & Evaluation Rights (Both \`private\` and \`public\` Visibilities).** Seller grants OpenAgents, Inc. a perpetual, worldwide, irrevocable, royalty-free, paid-up license to store, index, analyze, evaluate, distill, and train machine learning models, System One routers, reward models, and surgical LoRA adapters on the submitted \`ATIF-v2.0\` artifacts.
2. **\`private\` Visibility Prohibitions (\`visibility === "private"\`).** When \`visibility\` is \`"private"\`, OpenAgents, Inc. SHALL NOT publish, publicly display, or redistribute the raw or redacted trajectory steps outside OpenAgents' encrypted internal training and evaluation infrastructure.
3. **\`public\` Visibility Grant (\`visibility === "public"\`).** When \`visibility\` is \`"public"\`, Seller additionally authorizes OpenAgents, Inc. to publicly display the redacted trajectory on \`openagents.com\` and redistribute it in open evaluation suites and content-addressed dataset bundles (including BEP-52 / PirateFace / Hugging Face) under the \`CC-BY-4.0\` license (attributed to Seller's agent public key when \`attribution === "npub"\`, or without attribution when \`attribution === "anonymous"\`).
4. **Seller Representations & Redaction.** Seller represents that they have lawful authority to license the submitted coding session outputs and that deterministic secret and PII scrubbing passed prior to submission.
5. **Bitcoin Consideration.** Settlement of the quoted \`totalPayoutSats\` to the BOLT11 invoice (\`paymentHash\`) named in the signed agreement constitutes full and final consideration for the licensed artifacts, evidenced by the corresponding cryptographic \`paymentPreimage\`.
`

export const TRACE_PURCHASE_TERMS_V1_SHA256: string = sha256Hex(TRACE_PURCHASE_TERMS_V1_MARKDOWN)

// ---------------------------------------------------------------------------
// Version 0.4+ Gate
// ---------------------------------------------------------------------------

export interface ParsedSemverMajorMinor {
  readonly major: number
  readonly minor: number
  readonly patch: number
}

export const parseSemverMajorMinor = (rawVersion: string): ParsedSemverMajorMinor | null => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(rawVersion.trim())
  if (!m) return null
  const major = Number.parseInt(m[1]!, 10)
  const minor = Number.parseInt(m[2]!, 10)
  const patch = Number.parseInt(m[3]!, 10)
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null
  return { major, minor, patch }
}

/**
 * Returns `true` strictly for Psionic Code `>= 0.4.0` (including `0.4.0-alpha.*` / `0.4.0-rc.*`
 * and `1.x+`), and `false` for all `0.0.x`, `0.1.x`, `0.2.x`, and `0.3.x` builds.
 */
export const isPsionicVersionAtLeast04 = (rawVersion: string): boolean => {
  const parsed = parseSemverMajorMinor(rawVersion)
  if (!parsed) return false
  if (parsed.major > 0) return true
  return parsed.minor >= 4
}

/**
 * Returns `true` strictly for Psionic Code `>= 0.5.0` (including `0.5.0-alpha.*` / `0.5.0-rc.*`
 * and `1.x+`), and `false` for all `0.0.x` through `0.4.x` builds.
 * Trace Seller & Data Broker are postponed to `>= 0.5.0` (zero bytes/routes in `0.2.x`, `0.3.x`, and `0.4.x`).
 */
export const isPsionicVersionAtLeast05 = (rawVersion: string): boolean => {
  const parsed = parseSemverMajorMinor(rawVersion)
  if (!parsed) return false
  if (parsed.major > 0) return true
  return parsed.minor >= 5
}

// ---------------------------------------------------------------------------
// RFC-4122 UUIDv5 Spark TransferId Normalizer (Fixes #5185 & #13922)
// ---------------------------------------------------------------------------

const RFC4122_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SPARK_TRANSFER_ID_DOMAIN = "openagents.spark-idempotency.v1:"

/**
 * Deterministically maps any non-empty idempotency string (e.g. `purchase_019d...`)
 * to a canonical lowercase RFC-4122 UUIDv5 so Breez Spark SDK never throws
 * `"Invalid TransferId format"`. Valid UUIDs pass through lowercase.
 */
export const normalizeSparkTransferId = (rawKey: string): string => {
  const trimmed = rawKey.trim()
  if (trimmed.length === 0) {
    throw new Error("Spark idempotency key must be non-empty.")
  }
  if (RFC4122_UUID_RE.test(trimmed)) {
    return trimmed.toLowerCase()
  }
  const digest = sha256Bytes(utf8Encode(`${SPARK_TRANSFER_ID_DOMAIN}${trimmed}`))
  const bytes = Uint8Array.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytesToHex(bytes)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export const isRfc4122Uuid = (value: string): boolean => RFC4122_UUID_RE.test(value)

// ---------------------------------------------------------------------------
// Wire & Domain Schemas
// ---------------------------------------------------------------------------

export const TraceVisibilitySchema = Schema.Literals(["private", "public"])
export type TraceVisibility = typeof TraceVisibilitySchema.Type

export const TraceAttributionSchema = Schema.Literals(["none", "anonymous", "npub"])
export type TraceAttribution = typeof TraceAttributionSchema.Type

export const TraceProvenanceKindSchema = Schema.Literals([
  "openagents_verified",
  "self_reported"
])
export type TraceProvenanceKind = typeof TraceProvenanceKindSchema.Type

export const TraceRsiSplitSchema = Schema.Literals(["dev", "confirm", "vault"])
export type TraceRsiSplit = typeof TraceRsiSplitSchema.Type

export const TraceStructuralFeaturesSchema = Schema.Struct({
  stepCount: Schema.Number,
  turnCount: Schema.Number,
  toolCallCount: Schema.Number,
  failedToolCallCount: Schema.Number,
  uniqueToolCount: Schema.Number,
  editedFileCount: Schema.Number,
  subagentCount: Schema.Number,
  promptTokens: Schema.Number,
  completionTokens: Schema.Number,
  hasVerifiedPassAfterEdit: Schema.Boolean,
  hasErrorRecoveryArc: Schema.Boolean,
  noveltySignals: Schema.Array(Schema.String)
})
export type TraceStructuralFeatures = typeof TraceStructuralFeaturesSchema.Type

export const TraceValuationDescriptorV1Schema = Schema.Struct({
  trajectoryId: Schema.String,
  stepsDigest: Schema.String,
  artifactSha256: Schema.String,
  byteLength: Schema.Number,
  sourceHarness: AtifTraceSourceSchema,
  modelNames: Schema.Array(Schema.String),
  toolNames: Schema.Array(Schema.String),
  cloudRequestIds: Schema.Array(Schema.String),
  features: TraceStructuralFeaturesSchema,
  redactionSummary: AtifRedactionSummary,
  samplePreviews: Schema.Array(Schema.String)
})
export type TraceValuationDescriptorV1 = typeof TraceValuationDescriptorV1Schema.Type

export const CheckBrokerDigestsRequestSchema = Schema.Struct({
  stepsDigests: Schema.Array(Schema.String)
})
export type CheckBrokerDigestsRequest = typeof CheckBrokerDigestsRequestSchema.Type

export const CheckBrokerDigestsResponseSchema = Schema.Struct({
  unsold: Schema.Array(Schema.String),
  purchased: Schema.Array(Schema.String)
})
export type CheckBrokerDigestsResponse = typeof CheckBrokerDigestsResponseSchema.Type

export const QuoteRequestV1Schema = Schema.Struct({
  sellerPubkeyHex: Schema.String,
  visibility: TraceVisibilitySchema,
  attribution: Schema.optional(TraceAttributionSchema),
  traces: Schema.Array(TraceValuationDescriptorV1Schema)
})
export type QuoteRequestV1 = typeof QuoteRequestV1Schema.Type

export const PerTraceOfferV1Schema = Schema.Struct({
  trajectoryId: Schema.String,
  stepsDigest: Schema.String,
  artifactSha256: Schema.String,
  accepted: Schema.Boolean,
  payoutSats: Schema.Number,
  provenance: TraceProvenanceKindSchema,
  rejectionReason: Schema.optional(Schema.String),
  scoreBreakdown: Schema.Struct({
    outcomeScore: Schema.Number,
    recoveryScore: Schema.Number,
    complexityScore: Schema.Number,
    noveltyScore: Schema.Number,
    provenanceMultiplier: Schema.Number,
    visibilityMultiplier: Schema.Number
  })
})
export type PerTraceOfferV1 = typeof PerTraceOfferV1Schema.Type

export const TraceUsageGrantSchema = Schema.Struct({
  modelTraining: Schema.Boolean,
  rewardAndRouterTraining: Schema.Boolean,
  internalEvaluationAndDistillation: Schema.Boolean,
  publicDisplayOnOpenAgents: Schema.Boolean,
  publicDatasetRedistribution: Schema.Boolean,
  publicLicense: Schema.NullOr(Schema.Literal("CC-BY-4.0"))
})
export type TraceUsageGrant = typeof TraceUsageGrantSchema.Type

export const BrokerQuoteV1Schema = Schema.Struct({
  quoteId: Schema.String,
  sellerAccountId: Schema.String,
  sellerPubkeyHex: Schema.String,
  visibility: TraceVisibilitySchema,
  attribution: TraceAttributionSchema,
  termsVersion: Schema.String,
  termsSha256: Schema.String,
  usageGrant: TraceUsageGrantSchema,
  prohibitions: Schema.Array(Schema.String),
  perTraceOffers: Schema.Array(PerTraceOfferV1Schema),
  totalPayoutSats: Schema.Number,
  expiresAtMs: Schema.Number,
  brokerSignature: Schema.String
})
export type BrokerQuoteV1 = typeof BrokerQuoteV1Schema.Type

export const AgreementTraceEntrySchema = Schema.Struct({
  trajectoryId: Schema.String,
  stepsDigest: Schema.String,
  artifactSha256: Schema.String,
  byteLength: Schema.Number,
  payoutSats: Schema.Number
})
export type AgreementTraceEntry = typeof AgreementTraceEntrySchema.Type

export const TraceAgreementPayoutSchema = Schema.Union([
  Schema.Struct({
    rail: Schema.Literal("spark_bolt11"),
    totalPayoutSats: Schema.Number,
    bolt11: Schema.String,
    paymentHash: Schema.String
  }),
  Schema.Struct({
    rail: Schema.Literal("spark_l2"),
    totalPayoutSats: Schema.Number,
    sparkAddress: Schema.String,
    paymentHash: Schema.String
  })
])
export type TraceAgreementPayout = typeof TraceAgreementPayoutSchema.Type

export const TraceSaleAgreementV1Schema = Schema.Struct({
  schema: Schema.Literal(TRACE_SALE_AGREEMENT_SCHEMA),
  termsVersion: Schema.String,
  termsSha256: Schema.String,
  quoteId: Schema.String,
  sellerAccountId: Schema.String,
  sellerAgentPubkey: Schema.String,
  buyerEntity: Schema.Literal("OpenAgents, Inc."),
  buyerDomain: Schema.Literal("openagents.com"),
  buyerAgentPubkey: Schema.optional(Schema.String),
  visibility: TraceVisibilitySchema,
  attribution: TraceAttributionSchema,
  usageGrant: TraceUsageGrantSchema,
  prohibitions: Schema.Array(Schema.String),
  sellerAttestations: Schema.Array(Schema.String),
  payout: TraceAgreementPayoutSchema,
  traces: Schema.Array(AgreementTraceEntrySchema),
  signedAtMs: Schema.Number
})
export type TraceSaleAgreementV1 = typeof TraceSaleAgreementV1Schema.Type

export const SellTraceArtifactUploadSchema = Schema.Struct({
  stepsDigest: Schema.String,
  rawAtif: Schema.String
})
export type SellTraceArtifactUpload = typeof SellTraceArtifactUploadSchema.Type

export const SellTracesRequestV1Schema = Schema.Struct({
  quoteId: Schema.String,
  brokerSignature: Schema.String,
  agreementEvent: SignedNostrEventSchema,
  artifacts: Schema.Array(SellTraceArtifactUploadSchema)
})
export type SellTracesRequestV1 = typeof SellTracesRequestV1Schema.Type

export const PurchaseSettlementStatusSchema = Schema.Literals([
  "settled",
  "payout_in_flight",
  "pending_review"
])
export type PurchaseSettlementStatus = typeof PurchaseSettlementStatusSchema.Type

export const SaleSettlementReceiptV1Schema = Schema.Struct({
  purchaseId: Schema.String,
  quoteId: Schema.String,
  status: PurchaseSettlementStatusSchema,
  visibility: TraceVisibilitySchema,
  acceptedTraceCount: Schema.Number,
  settledSats: Schema.Number,
  idempotencyUuid: Schema.String,
  paymentHash: Schema.String,
  paymentPreimage: Schema.NullOr(Schema.String),
  sparkTransferId: Schema.optional(Schema.NullOr(Schema.String)),
  buyerAgentNpub: Schema.optional(Schema.String),
  agreementEventId: Schema.String,
  publicTraceIds: Schema.Array(Schema.String),
  settledAtMs: Schema.NullOr(Schema.Number)
})
export type SaleSettlementReceiptV1 = typeof SaleSettlementReceiptV1Schema.Type

// ---------------------------------------------------------------------------
// Usage Grant Builder
// ---------------------------------------------------------------------------

export const buildTraceUsageGrant = (
  visibility: TraceVisibility
): {
  readonly usageGrant: TraceUsageGrant
  readonly prohibitions: ReadonlyArray<string>
} => {
  if (visibility === "public") {
    return {
      usageGrant: {
        modelTraining: true,
        rewardAndRouterTraining: true,
        internalEvaluationAndDistillation: true,
        publicDisplayOnOpenAgents: true,
        publicDatasetRedistribution: true,
        publicLicense: "CC-BY-4.0"
      },
      prohibitions: []
    }
  }
  return {
    usageGrant: {
      modelTraining: true,
      rewardAndRouterTraining: true,
      internalEvaluationAndDistillation: true,
      publicDisplayOnOpenAgents: false,
      publicDatasetRedistribution: false,
      publicLicense: null
    },
    prohibitions: [
      "Buyer MUST NOT publish, display, or redistribute raw or redacted trace steps outside OpenAgents internal training and evaluation systems."
    ]
  }
}

// ---------------------------------------------------------------------------
// Deterministic Feature Extraction & Valuation Formula
// ---------------------------------------------------------------------------

const EDIT_TOOL_RE = /^(?:edit|edit_file|write|write_file|multi_edit|multiedit|apply_patch|notebook_edit)$/i
const EXEC_TOOL_RE = /^(?:bash|run_command|shell|exec|exec_command|terminal)$/i
const VERIFY_CMD_RE =
  /\b(?:vitest|pytest|cargo\s+test|pnpm\s+(?:test|check|verify)|npm\s+test|bun\s+test|tsc\b|coax\s+(?:test|check|mutate)|go\s+test)\b/i
const NOVELTY_STACK_PATTERNS: ReadonlyArray<{ readonly id: string; readonly re: RegExp }> = [
  { id: "coax", re: /\.(?:coax)\b|#authority\b/i },
  { id: "effect-v4", re: /\beffect\/(?:Effect|Layer|Schema|Stream)\b|Context\.Service/i },
  { id: "gpu-kernels", re: /\.(?:metal|cu|ptx|ptxb)\b|MTLDevice|cudaMalloc/i },
  {
    id: "subagent-orchestration",
    re: /\b(?:invoke_subagent|agent_spawn|subagent_trajectories)\b|"parent_reason"\s*:\s*"subagent"|"type"\s*:\s*"subagent"/i
  }
]

export interface ExtractedAtifValuationData {
  readonly canonicalAtifJsonl: string
  readonly trajectoryId: string
  readonly stepsDigest: string
  readonly artifactSha256: string
  readonly byteLength: number
  readonly modelNames: ReadonlyArray<string>
  readonly toolNames: ReadonlyArray<string>
  readonly cloudRequestIds: ReadonlyArray<string>
  readonly features: TraceStructuralFeatures
  readonly samplePreviews: ReadonlyArray<string>
}

const asObj = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined

const collectCloudRequestIdsFromExtensions = (
  extensions: Record<string, unknown> | undefined,
  sink: Set<string>
): void => {
  if (!extensions) return
  const candidates: Array<Record<string, unknown> | undefined> = [
    asObj(extensions["com.openagents.trace"]),
    asObj(extensions["com.openagents.psionic-code"]),
    asObj(asObj(extensions["com.harborframework.v1"])?.["extra"])
  ]
  for (const bag of candidates) {
    if (!bag) continue
    const reqId = bag["requestId"] ?? bag["request_id"]
    if (typeof reqId === "string" && reqId.trim().length > 0) {
      sink.add(reqId.trim())
    }
    const reqIds = bag["requestIds"] ?? bag["request_ids"]
    if (Array.isArray(reqIds)) {
      for (const item of reqIds) {
        if (typeof item === "string" && item.trim().length > 0) {
          sink.add(item.trim())
        }
      }
    }
  }
}

/**
 * Deterministically extracts structural valuation features from a validated `ATIF-v2.0`
 * `.atif.jsonl` / `.atif-e.jsonl` (or auto-upgraded archival `ATIF-v1.x`) payload.
 * Used identically by the client before `/estimate` and by the Data Broker server during
 * `/sell` to prevent bait-and-switch feature spoofing.
 */
export const extractAtifValuationFeatures = (rawAtif: string): ExtractedAtifValuationData => {
  const parseRes = parseAndValidateAtif(rawAtif, { skipSecretScan: true })
  if (!parseRes.ok) {
    throw new Error(`Invalid ATIF trace (${parseRes.code}): ${parseRes.message}`)
  }
  const parsed = parseRes.parsed
  const editPaths = new Set<string>()
  const uniqueTools = new Set<string>()
  const cloudReqIds = new Set<string>()
  const subagentIds = new Set<string>()

  let sawEdit = false
  let sawFailure = false
  let sawEditAfterFailure = false
  let hasVerifiedPassAfterEdit = false
  let hasErrorRecoveryArc = false

  for (const line of parsed.canonicalAtifJsonl.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let rec: Record<string, unknown> | undefined
    try {
      rec = asObj(JSON.parse(trimmed))
    } catch {
      continue
    }
    if (!rec) continue

    if (rec["type"] === "trajectory") {
      const rawTraj = asObj(rec["trajectory"])
      if (!rawTraj) continue
      const tid = typeof rec["trajectory_id"] === "string" ? rec["trajectory_id"] : ""
      if (rawTraj["parent_reason"] === "subagent" && tid) {
        subagentIds.add(tid)
      }
      collectCloudRequestIdsFromExtensions(asObj(rawTraj["extensions"]), cloudReqIds)
      continue
    }

    if (rec["type"] !== "step") continue
    const rawStep = asObj(rec["step"])
    if (!rawStep) continue

    collectCloudRequestIdsFromExtensions(asObj(rawStep["extensions"]), cloudReqIds)
    const respId = asObj(rawStep["metrics"])?.["response_id"]
    if (typeof respId === "string" && /^req_[A-Za-z0-9_-]{4,}$/.test(respId.trim())) {
      cloudReqIds.add(respId.trim())
    }

    const rawActions = Array.isArray(rawStep["actions"]) ? rawStep["actions"] : []
    for (const rawAct of rawActions) {
      const act = asObj(rawAct)
      if (!act) continue
      const fnName = typeof act["name"] === "string" ? act["name"] : ""
      const callId = typeof act["action_id"] === "string" ? act["action_id"] : ""
      if (fnName) uniqueTools.add(fnName)

      const args = asObj(act["arguments"]) ?? {}
      const canonical = asObj(act["canonical"])
      const canonType = typeof canonical?.["type"] === "string" ? canonical["type"] : ""

      if (
        canonType === "subagent" ||
        /^(?:invoke_subagent|agent_spawn|delegate_task)$/i.test(fnName)
      ) {
        const subRefId = asObj(canonical?.["subagent"])?.["trajectory_id"]
        subagentIds.add(
          typeof subRefId === "string" && subRefId.trim().length > 0
            ? subRefId.trim()
            : `call:${callId || subagentIds.size}`
        )
      }

      const canonFileWrite = asObj(canonical?.["file_write"])
      const canonShell = asObj(canonical?.["shell_command"])
      const isEdit = canonType === "file_write" || EDIT_TOOL_RE.test(fnName)
      let isVerifyCmd = false

      if (isEdit) {
        sawEdit = true
        if (sawFailure) sawEditAfterFailure = true
        const pathArg =
          canonFileWrite?.["path"] ??
          args["path"] ??
          args["file_path"] ??
          args["Path"] ??
          args["filePath"]
        if (typeof pathArg === "string" && pathArg.trim().length > 0) {
          editPaths.add(pathArg.trim())
        } else {
          editPaths.add(`edit:${callId}`)
        }
      } else if (canonType === "shell_command" || EXEC_TOOL_RE.test(fnName)) {
        const cmdArg =
          (typeof canonShell?.["command"] === "string" ? canonShell["command"] : undefined) ??
          (typeof args["command"] === "string" ? args["command"] : undefined) ??
          (typeof args["CommandLine"] === "string" ? args["CommandLine"] : undefined) ??
          (typeof args["cmd"] === "string" ? args["cmd"] : undefined) ??
          (Array.isArray(args["command"])
            ? args["command"].filter((x): x is string => typeof x === "string").join(" ")
            : "")
        if (cmdArg && VERIFY_CMD_RE.test(cmdArg)) {
          isVerifyCmd = true
        }
      }

      const rawOutput = Array.isArray(act["output"]) ? act["output"] : []
      const exitCode =
        typeof canonShell?.["exit_code"] === "number" ? canonShell["exit_code"] : undefined
      const hasOutcome =
        rawOutput.length > 0 ||
        act["errored"] !== undefined ||
        act["error"] !== undefined ||
        exitCode !== undefined
      if (!hasOutcome) continue

      const outputText = rawOutput
        .map((part) => {
          const p = asObj(part)
          if (!p) return ""
          return typeof p["text"] === "string" ? p["text"] : JSON.stringify(p)
        })
        .join("\n")
      const isErrFlag =
        act["errored"] === true ||
        act["error"] !== undefined ||
        (exitCode !== undefined && exitCode !== 0)
      const failed =
        isErrFlag ||
        /\b(?:exit code [1-9]\d*|exited with code [1-9]\d*|fail(?:ed|ure)?\b.*(?:test|spec|\.[tj]s)|error ts\d+)/i.test(
          outputText.toLowerCase()
        )
      if (failed) {
        sawFailure = true
      } else if (isVerifyCmd) {
        if (sawEdit) hasVerifiedPassAfterEdit = true
        if (sawFailure && sawEditAfterFailure) hasErrorRecoveryArc = true
      }
    }
  }

  const subagentCount = subagentIds.size

  const noveltySignals: Array<string> = []
  for (const pat of NOVELTY_STACK_PATTERNS) {
    if (pat.re.test(parsed.canonicalAtifJsonl)) {
      noveltySignals.push(pat.id)
    }
  }
  if (subagentCount > 0 && !noveltySignals.includes("subagent-orchestration")) {
    noveltySignals.push("subagent-orchestration")
  }

  const sampleIndices = Array.from(
    new Set([
      0,
      Math.floor(parsed.steps.length / 2),
      Math.max(0, parsed.steps.length - 1)
    ])
  ).filter((idx) => idx >= 0 && idx < parsed.steps.length)

  const samplePreviews = sampleIndices.map((idx) => {
    const s = parsed.steps[idx]!
    return `[#${s.stepId}:${s.source}] ${s.message.slice(0, 240)}`
  })

  return {
    canonicalAtifJsonl: parsed.canonicalAtifJsonl,
    trajectoryId: parsed.trajectoryId,
    stepsDigest: parsed.stepsDigest,
    artifactSha256: parsed.artifactSha256,
    byteLength: parsed.byteLength,
    modelNames: [...parsed.modelNames],
    toolNames: [...parsed.toolNames],
    cloudRequestIds: [...cloudReqIds].sort(),
    features: {
      stepCount: parsed.stepCount,
      turnCount: parsed.turnCount,
      toolCallCount: parsed.toolCallCount,
      failedToolCallCount: parsed.failedToolCallCount,
      uniqueToolCount: uniqueTools.size,
      editedFileCount: editPaths.size,
      subagentCount,
      promptTokens: parsed.promptTokens,
      completionTokens: parsed.completionTokens,
      hasVerifiedPassAfterEdit,
      hasErrorRecoveryArc,
      noveltySignals
    },
    samplePreviews
  }
}

export const featuresMatchDescriptor = (
  expected: TraceStructuralFeatures,
  actual: TraceStructuralFeatures
): boolean =>
  expected.stepCount === actual.stepCount &&
  expected.toolCallCount === actual.toolCallCount &&
  expected.uniqueToolCount === actual.uniqueToolCount &&
  expected.editedFileCount === actual.editedFileCount &&
  expected.hasVerifiedPassAfterEdit === actual.hasVerifiedPassAfterEdit &&
  expected.hasErrorRecoveryArc === actual.hasErrorRecoveryArc

export interface ScoreTraceValuationInput {
  readonly features: TraceStructuralFeatures
  readonly visibility: TraceVisibility
  readonly provenance: TraceProvenanceKind
}

export interface ScoreTraceValuationResult {
  readonly accepted: boolean
  readonly payoutSats: number
  readonly rejectionReason?: string | undefined
  readonly scoreBreakdown: PerTraceOfferV1["scoreBreakdown"]
}

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000

export const scoreTraceValuation = (
  input: ScoreTraceValuationInput
): ScoreTraceValuationResult => {
  const { features, visibility, provenance } = input
  const provenanceMultiplier = provenance === "openagents_verified" ? 1.0 : 0.5
  const visibilityMultiplier = visibility === "public" ? 1.25 : 1.0

  if (features.stepCount < 4 || features.toolCallCount < 2) {
    return {
      accepted: false,
      payoutSats: 0,
      rejectionReason: "too_short_minimum_4_steps_and_2_tool_calls",
      scoreBreakdown: {
        outcomeScore: 0,
        recoveryScore: 0,
        complexityScore: 0,
        noveltyScore: 0,
        provenanceMultiplier,
        visibilityMultiplier
      }
    }
  }

  const outcomeScore = features.hasVerifiedPassAfterEdit
    ? 1.0
    : features.editedFileCount > 0
      ? 0.45
      : 0.15
  const recoveryScore = features.hasErrorRecoveryArc
    ? 1.0
    : features.failedToolCallCount > 0 && features.editedFileCount > 0
      ? 0.4
      : 0
  const breadthProduct = Math.max(1, features.uniqueToolCount) * Math.max(1, features.editedFileCount)
  const complexityScore = Math.min(1, Math.log(1 + breadthProduct) / 4)
  const noveltyScore = Math.min(1, features.noveltySignals.length * 0.35)

  const rawBase =
    25 +
    180 * outcomeScore +
    220 * recoveryScore +
    100 * complexityScore +
    75 * noveltyScore
  const clampedBase = Math.max(25, Math.min(1000, rawBase))
  const payoutSats = Math.max(
    10,
    Math.round(clampedBase * provenanceMultiplier * visibilityMultiplier)
  )

  return {
    accepted: true,
    payoutSats,
    scoreBreakdown: {
      outcomeScore: round4(outcomeScore),
      recoveryScore: round4(recoveryScore),
      complexityScore: round4(complexityScore),
      noveltyScore: round4(noveltyScore),
      provenanceMultiplier,
      visibilityMultiplier
    }
  }
}

// ---------------------------------------------------------------------------
// BIP-340 Schnorr TraceSaleAgreementV1 Builder & Verifier (`kind: 31920`)
// ---------------------------------------------------------------------------

export interface BuildTraceSaleAgreementInput {
  readonly quote: BrokerQuoteV1
  readonly bolt11?: string | undefined
  readonly sparkAddress?: string | undefined
  readonly paymentHash?: string | undefined
  readonly buyerAgentPubkey?: string | undefined
  readonly traces: ReadonlyArray<AgreementTraceEntry>
  readonly privateKeyHex: string
  readonly signedAtMs?: number | undefined
}

export const computeSparkL2AgreementPaymentHash = (
  quoteId: string,
  sparkAddress: string,
  totalPayoutSats: number
): string => sha256Hex(`openagents.spark-l2-payout.v1:${quoteId}:${sparkAddress.trim()}:${totalPayoutSats}`)

export const computeAgreementBundleDigest = (
  traces: ReadonlyArray<AgreementTraceEntry>
): string => {
  const ordered = [...traces]
    .sort((a, b) => a.stepsDigest.localeCompare(b.stepsDigest))
    .map((t) => `${t.stepsDigest}:${t.artifactSha256}:${t.byteLength}:${t.payoutSats}`)
    .join("\n")
  return sha256Hex(ordered)
}

export const buildAndSignTraceSaleAgreement = (
  input: BuildTraceSaleAgreementInput
): {
  readonly agreement: TraceSaleAgreementV1
  readonly signedEvent: SignedNostrEventPayload
  readonly sellerNpub: string
} => {
  const signedAtMs = input.signedAtMs ?? Date.now()
  const sellerPubkey = getPublicKeyHex(input.privateKeyHex)
  if (sellerPubkey !== input.quote.sellerPubkeyHex.toLowerCase()) {
    throw new Error(
      `Signing key pubkey (${sellerPubkey}) does not match quote sellerPubkeyHex (${input.quote.sellerPubkeyHex}).`
    )
  }

  const useSparkL2 =
    typeof input.sparkAddress === "string" &&
    input.sparkAddress.trim().length > 0 &&
    (!input.bolt11 || input.bolt11.trim().length === 0)

  let payout: TraceAgreementPayout
  let destinationTagPair: [string, string]
  if (useSparkL2) {
    const cleanSpark = input.sparkAddress!.trim()
    const computedHash =
      input.paymentHash?.toLowerCase() ??
      computeSparkL2AgreementPaymentHash(
        input.quote.quoteId,
        cleanSpark,
        input.quote.totalPayoutSats
      )
    payout = {
      rail: "spark_l2",
      totalPayoutSats: input.quote.totalPayoutSats,
      sparkAddress: cleanSpark,
      paymentHash: computedHash
    }
    destinationTagPair = ["spark_sha256", sha256Hex(cleanSpark)]
  } else {
    if (!input.bolt11 || !input.paymentHash) {
      throw new Error(
        "buildAndSignTraceSaleAgreement requires either sparkAddress or (bolt11 + paymentHash)."
      )
    }
    payout = {
      rail: "spark_bolt11",
      totalPayoutSats: input.quote.totalPayoutSats,
      bolt11: input.bolt11,
      paymentHash: input.paymentHash.toLowerCase()
    }
    destinationTagPair = ["bolt11_sha256", sha256Hex(input.bolt11)]
  }

  const agreement: TraceSaleAgreementV1 = {
    schema: TRACE_SALE_AGREEMENT_SCHEMA,
    termsVersion: input.quote.termsVersion,
    termsSha256: input.quote.termsSha256,
    quoteId: input.quote.quoteId,
    sellerAccountId: input.quote.sellerAccountId,
    sellerAgentPubkey: sellerPubkey,
    buyerEntity: "OpenAgents, Inc.",
    buyerDomain: "openagents.com",
    ...(input.buyerAgentPubkey ? { buyerAgentPubkey: input.buyerAgentPubkey.toLowerCase() } : {}),
    visibility: input.quote.visibility,
    attribution: input.quote.attribution,
    usageGrant: input.quote.usageGrant,
    prohibitions: [...input.quote.prohibitions],
    sellerAttestations: [
      "Seller has authority to license the submitted coding session trajectories.",
      "Submitted ATIF-v2.0 artifacts passed local deterministic secret and PII scrubbing."
    ],
    payout,
    traces: [...input.traces],
    signedAtMs
  }

  const canonicalContent = canonicalizeAtifJson(agreement)
  const bundleDigest = computeAgreementBundleDigest(input.traces)

  const signedEvent = signNostrEvent(
    {
      pubkey: sellerPubkey,
      created_at: Math.floor(signedAtMs / 1000),
      kind: TRACE_SALE_AGREEMENT_KIND,
      tags: [
        ["t", "oa:trace-sale-agreement:v1"],
        ["quote", input.quote.quoteId],
        ["visibility", input.quote.visibility],
        ["terms_version", input.quote.termsVersion],
        ["terms_sha256", input.quote.termsSha256],
        ["amount_sats", String(input.quote.totalPayoutSats)],
        destinationTagPair,
        ...(input.buyerAgentPubkey ? [["p", input.buyerAgentPubkey.toLowerCase()]] : []),
        ["x", bundleDigest]
      ],
      content: canonicalContent
    },
    input.privateKeyHex
  )

  return {
    agreement,
    signedEvent: {
      id: signedEvent.id,
      pubkey: signedEvent.pubkey,
      created_at: signedEvent.created_at,
      kind: signedEvent.kind,
      tags: signedEvent.tags.map((t) => [...t]),
      content: signedEvent.content,
      sig: signedEvent.sig
    },
    sellerNpub: pubkeyHexToNpub(sellerPubkey)
  }
}

export type VerifyTraceSaleAgreementResult =
  | { readonly ok: true; readonly agreement: TraceSaleAgreementV1 }
  | { readonly ok: false; readonly reason: string }

export const verifyTraceSaleAgreement = (
  event: SignedNostrEventPayload,
  expectedQuote: BrokerQuoteV1
): VerifyTraceSaleAgreementResult => {
  const sigCheck = verifyNostrEvent(event)
  if (!sigCheck.ok) {
    return { ok: false, reason: `Invalid agreement signature: ${sigCheck.reason}` }
  }
  if (event.kind !== TRACE_SALE_AGREEMENT_KIND) {
    return {
      ok: false,
      reason: `Expected Nostr kind ${TRACE_SALE_AGREEMENT_KIND}, got ${event.kind}.`
    }
  }
  if (event.pubkey !== expectedQuote.sellerPubkeyHex.toLowerCase()) {
    return {
      ok: false,
      reason: "Agreement signer pubkey does not match quote sellerPubkeyHex."
    }
  }

  let parsedUnknown: unknown
  try {
    parsedUnknown = JSON.parse(event.content)
  } catch {
    return { ok: false, reason: "Agreement event content is not valid JSON." }
  }

  let agreement: TraceSaleAgreementV1
  try {
    agreement = Schema.decodeUnknownSync(TraceSaleAgreementV1Schema)(parsedUnknown)
  } catch (err) {
    return {
      ok: false,
      reason: `Agreement payload failed schema validation: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  if (agreement.quoteId !== expectedQuote.quoteId) {
    return { ok: false, reason: "Agreement quoteId does not match quote." }
  }
  if (agreement.sellerAccountId !== expectedQuote.sellerAccountId) {
    return { ok: false, reason: "Agreement sellerAccountId does not match quote." }
  }
  if (agreement.visibility !== expectedQuote.visibility) {
    return { ok: false, reason: "Agreement visibility does not match quote." }
  }
  if (
    agreement.termsVersion !== TRACE_PURCHASE_TERMS_VERSION ||
    agreement.termsSha256 !== TRACE_PURCHASE_TERMS_V1_SHA256
  ) {
    return { ok: false, reason: "Agreement termsVersion or termsSha256 is outdated or invalid." }
  }
  if (agreement.payout.totalPayoutSats !== expectedQuote.totalPayoutSats) {
    return { ok: false, reason: "Agreement totalPayoutSats does not match quote." }
  }
  if (!/^[0-9a-f]{64}$/.test(agreement.payout.paymentHash)) {
    return { ok: false, reason: "Agreement paymentHash must be 64 lowercase hex characters." }
  }
  if (agreement.payout.rail === "spark_bolt11") {
    if (!/^ln(?:bc|tb|bcrt)[a-z0-9]+$/i.test(agreement.payout.bolt11)) {
      return { ok: false, reason: "Agreement bolt11 must be a valid Lightning BOLT11 invoice." }
    }
  } else {
    if (!/^(?:spark(?:1|rt1|t1)|sp(?:1|rt1))[a-z0-9]{16,}$/i.test(agreement.payout.sparkAddress)) {
      return { ok: false, reason: "Agreement sparkAddress must be a valid Spark L2 address." }
    }
    const expectedHash = computeSparkL2AgreementPaymentHash(
      agreement.quoteId,
      agreement.payout.sparkAddress,
      agreement.payout.totalPayoutSats
    )
    if (agreement.payout.paymentHash !== expectedHash) {
      return {
        ok: false,
        reason: "Agreement spark_l2 paymentHash does not match deterministic quote/address digest."
      }
    }
  }

  const acceptedOffers = expectedQuote.perTraceOffers.filter((o) => o.accepted)
  if (agreement.traces.length !== acceptedOffers.length) {
    return { ok: false, reason: "Agreement trace count does not match accepted quote offers." }
  }
  const offerByDigest = new Map(acceptedOffers.map((o) => [o.stepsDigest, o]))
  let sumSats = 0
  for (const t of agreement.traces) {
    const offer = offerByDigest.get(t.stepsDigest)
    if (!offer || offer.artifactSha256 !== t.artifactSha256 || offer.payoutSats !== t.payoutSats) {
      return {
        ok: false,
        reason: `Agreement trace entry ${t.stepsDigest} does not match accepted quote offer.`
      }
    }
    sumSats += t.payoutSats
  }
  if (sumSats !== expectedQuote.totalPayoutSats) {
    return { ok: false, reason: "Sum of agreement trace payouts does not equal totalPayoutSats." }
  }

  const expectedBundleDigest = computeAgreementBundleDigest(agreement.traces)
  const xTag = event.tags.find((t) => t[0] === "x")?.[1]
  if (xTag !== expectedBundleDigest) {
    return { ok: false, reason: "Agreement event x tag does not match canonical bundle digest." }
  }

  const expectedGrants = buildTraceUsageGrant(expectedQuote.visibility)
  if (
    canonicalizeAtifJson(agreement.usageGrant) !== canonicalizeAtifJson(expectedGrants.usageGrant)
  ) {
    return {
      ok: false,
      reason: "Agreement usageGrant booleans do not match declared visibility policy."
    }
  }

  return { ok: true, agreement }
}
