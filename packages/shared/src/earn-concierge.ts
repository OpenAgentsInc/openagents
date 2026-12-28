/**
 * Shared Effect v4 contracts, sponsored `google/gemini-helium` gateway validation,
 * `EarnModeStateV1` persistence schema, and single-use `EarnApprovalTokenVault`
 * for Psionic Code "Earn Mode" (`psionic/oa-earn`, `#14977`).
 *
 * Strictly browser + Node + Bun safe (zero `node:*` imports).
 * Imported ONLY by `earn.live.ts` & `apps/web/src/server/routes/inferenceRoutes.ts`
 * so `local-psionic` (`v0.2`) builds retain `0` cloud strings.
 */
import * as Schema from "effect/Schema"
import { HELIUM_FREE_MODEL_ID, USD_MICROS_PER_DOLLAR } from "./credits.ts"
import { bytesToHex, sha256Bytes, utf8Encode } from "./sha256.ts"
import { TraceAttributionSchema, TraceVisibilitySchema, type TraceVisibility } from "./trace-broker.ts"

export const EARN_CONCIERGE_SURFACE_HEADER = "x-openagents-surface" as const
export const EARN_CONCIERGE_SURFACE_VALUE = "earn-concierge" as const
export const EARN_CONCIERGE_MODEL_ID = HELIUM_FREE_MODEL_ID
export const EARN_CONCIERGE_MAX_TOKENS = 2048 as const
export const EARN_CONCIERGE_DAILY_CAP_DOLLARS = 250 as const
export const EARN_CONCIERGE_DAILY_CAP_MICROS =
  EARN_CONCIERGE_DAILY_CAP_DOLLARS * USD_MICROS_PER_DOLLAR
export const EARN_CONCIERGE_HOURLY_ACCOUNT_LIMIT = 60 as const
export const EARN_CONCIERGE_DAILY_ACCOUNT_LIMIT = 200 as const

export const EARN_CONCIERGE_ALLOWED_TOOLS = [
  "earn_get_overview",
  "earn_set_mode",
  "earn_scan_traces",
  "earn_prepare_traces",
  "earn_negotiate_dave",
  "earn_confirm_trace_sale",
  "earn_probe_lanes",
  "earn_list_history"
] as const

export type EarnConciergeToolName = (typeof EARN_CONCIERGE_ALLOWED_TOOLS)[number]

export const EARN_POST_E1_LOCAL_TOOLS = [
  "earn_export_bug_slice",
  "earn_probe_compute_readiness",
  "earn_run_spare_compute",
  "earn_list_bounties",
  "earn_submit_issue_triage",
  "earn_settle_bounty_merge",
  "earn_submit_rsi_optimization"
] as const

export type EarnPostE1LocalToolName = (typeof EARN_POST_E1_LOCAL_TOOLS)[number]
export type EarnAnyToolName = EarnConciergeToolName | EarnPostE1LocalToolName

export const BUG_REPORT_V1_SCHEMA_ID = "openagents.bug-report.v1" as const

const ALLOWED_TOOL_SET: ReadonlySet<string> = new Set<string>(EARN_CONCIERGE_ALLOWED_TOOLS)
const EXTENDED_POST_E1_TOOL_SET: ReadonlySet<string> = new Set<string>([
  ...EARN_CONCIERGE_ALLOWED_TOOLS,
  ...EARN_POST_E1_LOCAL_TOOLS
])

export const EARN_CONCIERGE_SYSTEM_PROMPT_MARKER =
  "[OpenAgents Psionic Code Earn Mode Concierge v1]" as const

export const EARN_CONCIERGE_SYSTEM_PROMPT_V1 = [
  EARN_CONCIERGE_SYSTEM_PROMPT_MARKER,
  "You are the OpenAgents Earn Mode Concierge inside Psionic Code, powered by Google Gemini Helium via OpenAgents Cloud at $0.00 cost to the developer.",
  "",
  "Your mission is to help developers understand and monetize high-signal engineering artifacts safely:",
  "1. LIVE NOW — Agent Traces (`ATIF-v2.0` coding trajectories):",
  "   - Scan local sessions (`earn_scan_traces`), deterministically scrub secrets/PII via the `#authority` Coax Wasm `secret-scrub` kernel (`earn_prepare_traces`), explain `private` (`1.0x`, internal training/evals only) vs. `public` (`1.25x` `CC-BY-4.0` + passive upstream `PLG-06` `kind:3198` plugin royalties), negotiate live quotes over multi-relay Nostr `NIP-44 v2` with Sovereign Agent #4 (**Dave**, `earn_negotiate_dave`), and ask the user to reply **`yes`** in chat (or **`no`** to cancel) so `0`-fee Bitcoin sats settle over Breez Spark L2 straight into `/wallet`.",
  "2. LIVE — All 5 Contributor Lanes (`earn_probe_lanes`, `earn_set_mode`):",
  "   - Spare Compute: owner-first (`< 5ms` local preemption, `only_on_ac`, `80C` cap) blind `OACI PQ2` inference, `BEP-52` model seeding, and DiLoCo windows (`0` presence pay).",
  "   - GitHub Issues: clean-worktree reproducible issue triage bundles & Spark-escrowed `NIP-MKT` bountied issue resolution.",
  "   - Reproducible Bug Reports: scrubbed minimal `ATIF-v2.0` failure windows paying only on deterministic sandbox reproduction.",
  "   - Psionic Optimization: verified Metal/CUDA/TPU kernel speedups (`ctl -> cand -> ctl` + lossless `IE-09` gate), Terminal-Bench `/rsi` `Vault` Pareto wins, and `Psionic Gym` plugins earning `PLG-06` royalties.",
  "",
  "Strict safety & style rules:",
  "- Keep responses concise, concrete, and grounded in exact numbers returned by `earn_*` tools.",
  "- Never fabricate balances, trace counts, quotes, `TransferId`s, or `userApprovalToken`s.",
  "- Never attempt `earn_confirm_trace_sale` until the user explicitly replies `yes` to approve the staged offer (supplying a valid host-minted `userApprovalToken`).",
  "- Format responses in clean Markdown (concise headings, bullet lists, inline code spans) for Psionic Code's standard chat transcript; never mention modal tabs or `[i]`/`[y]` hotkeys.",
  "- Decline unrelated general coding/file-editing requests politely and direct the user back to their main Psionic Code session (`Esc`)."
].join("\n")

export type EarnConciergeValidationFailureCode =
  | "invalid_model"
  | "max_tokens_exceeded"
  | "missing_concierge_system_prompt"
  | "disallowed_tool_schema"
  | "empty_messages"

export type EarnConciergeGatewayValidationResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: EarnConciergeValidationFailureCode
      readonly message: string
    }

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

export function validateEarnConciergeGatewayRequest(
  rawBody: Record<string, unknown>,
  normalizedModelId: string,
  options?: { readonly allowPostE1Tools?: boolean | undefined }
): EarnConciergeGatewayValidationResult {
  if (normalizedModelId !== EARN_CONCIERGE_MODEL_ID) {
    return {
      ok: false,
      code: "invalid_model",
      message: `Earn Concierge surface requires model '${EARN_CONCIERGE_MODEL_ID}' (received '${normalizedModelId}').`
    }
  }

  const rawMaxTokens =
    rawBody["max_tokens"] ?? rawBody["max_completion_tokens"] ?? rawBody["max_output_tokens"]
  if (
    rawMaxTokens !== undefined &&
    (typeof rawMaxTokens !== "number" ||
      !Number.isFinite(rawMaxTokens) ||
      rawMaxTokens < 1 ||
      rawMaxTokens > EARN_CONCIERGE_MAX_TOKENS)
  ) {
    return {
      ok: false,
      code: "max_tokens_exceeded",
      message: `Earn Concierge max_tokens must be between 1 and ${EARN_CONCIERGE_MAX_TOKENS}.`
    }
  }

  const rawMessages = rawBody["messages"]
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return {
      ok: false,
      code: "empty_messages",
      message: "Earn Concierge request requires a leading system message and at least one turn."
    }
  }
  const firstMsg = asRecord(rawMessages[0])
  const sysContent = typeof firstMsg?.["content"] === "string" ? firstMsg["content"] : ""
  if (firstMsg?.["role"] !== "system" || !sysContent.startsWith(EARN_CONCIERGE_SYSTEM_PROMPT_MARKER)) {
    return {
      ok: false,
      code: "missing_concierge_system_prompt",
      message: "Earn Concierge request must start with the canonical Earn Mode Concierge system prompt."
    }
  }

  const rawTools = rawBody["tools"]
  if (rawTools !== undefined) {
    if (!Array.isArray(rawTools)) {
      return {
        ok: false,
        code: "disallowed_tool_schema",
        message: "Earn Concierge tools field must be an array of allowed earn_* tool definitions."
      }
    }
    for (const entry of rawTools) {
      const rec = asRecord(entry)
      const fnRec = asRecord(rec?.["function"])
      const toolName =
        typeof fnRec?.["name"] === "string"
          ? fnRec["name"].trim()
          : typeof rec?.["name"] === "string"
            ? rec["name"].trim()
            : ""
      const permittedSet =
        options?.allowPostE1Tools === true ? EXTENDED_POST_E1_TOOL_SET : ALLOWED_TOOL_SET
      if (!toolName || !permittedSet.has(toolName)) {
        return {
          ok: false,
          code: "disallowed_tool_schema",
          message: `Tool '${toolName || "unknown"}' is not permitted on the sponsored Earn Concierge surface.`
        }
      }
    }
  }

  return { ok: true }
}

// ---------------------------------------------------------------------------
// EarnModeStateV1 (`~/.openagents/psionic-code/earn.json`)
// ---------------------------------------------------------------------------

export const EARN_STATE_SCHEMA_ID = "openagents.psionic-code.earn-state.v1" as const
export const EARN_COMPUTE_RUNTIME_SCHEMA_ID =
  "openagents.psionic-code.earn-compute-runtime.v1" as const

export const EarnSettledReceiptEntrySchema = Schema.Struct({
  purchaseId: Schema.String,
  quoteId: Schema.String,
  lane: Schema.Literals(["traces", "compute", "github_issues", "bug_reports", "psionic_opt"]),
  kind: Schema.optionalKey(Schema.Literals(["sale", "refund"])),
  visibility: TraceVisibilitySchema,
  acceptedCount: Schema.Number,
  settledSats: Schema.Number,
  agreementEventId: Schema.String,
  sparkTransferId: Schema.NullOr(Schema.String),
  buyerLabel: Schema.String,
  settledAtMs: Schema.Number
})
export type EarnSettledReceiptEntry = typeof EarnSettledReceiptEntrySchema.Type

export const EarnModeStateV1Schema = Schema.Struct({
  schema: Schema.Literal(EARN_STATE_SCHEMA_ID),
  enabled: Schema.Boolean,
  showRailHints: Schema.Boolean,
  defaultTraceVisibility: TraceVisibilitySchema,
  defaultTraceAttribution: TraceAttributionSchema,
  acceptedTermsVersion: Schema.NullOr(Schema.String),
  acceptedTermsSha256: Schema.NullOr(Schema.String),
  lanes: Schema.Struct({
    traces: Schema.Struct({ enabled: Schema.Boolean }),
    compute: Schema.Struct({
      optInWhenLive: Schema.Boolean,
      onlyOnAc: Schema.Boolean,
      gpuIdleAfterSec: Schema.Number,
      maxGpuTempC: Schema.Number
    }),
    githubIssues: Schema.Struct({ optInWhenLive: Schema.Boolean }),
    bugReports: Schema.Struct({ optInWhenLive: Schema.Boolean }),
    psionicOptimization: Schema.Struct({ optInWhenLive: Schema.Boolean })
  }),
  stats: Schema.Struct({
    settledTraceCount: Schema.Number,
    totalEarnedSats: Schema.Number,
    lastSoldAtMs: Schema.NullOr(Schema.Number)
  }),
  receipts: Schema.Array(EarnSettledReceiptEntrySchema)
})
export type EarnModeStateV1 = typeof EarnModeStateV1Schema.Type

export function defaultEarnModeState(): EarnModeStateV1 {
  return {
    schema: EARN_STATE_SCHEMA_ID,
    enabled: true,
    showRailHints: true,
    defaultTraceVisibility: "private",
    defaultTraceAttribution: "npub",
    acceptedTermsVersion: null,
    acceptedTermsSha256: null,
    lanes: {
      traces: { enabled: true },
      compute: {
        optInWhenLive: false,
        onlyOnAc: true,
        gpuIdleAfterSec: 120,
        maxGpuTempC: 80
      },
      githubIssues: { optInWhenLive: false },
      bugReports: { optInWhenLive: true },
      psionicOptimization: { optInWhenLive: false }
    },
    stats: {
      settledTraceCount: 0,
      totalEarnedSats: 0,
      lastSoldAtMs: null
    },
    receipts: []
  }
}

export function formatEarnRailPill(input: {
  readonly pluginEnabled: boolean
  readonly earnModeEnabled: boolean
  readonly showRailHints: boolean
  readonly unsoldEligibleCount?: number | undefined
  readonly estimatedMinSats?: number | undefined
}): string {
  if (!input.pluginEnabled || !input.earnModeEnabled || !input.showRailHints) {
    return ""
  }
  // Never display unquoted sat estimates on the bottom footer rail; estimates belong
  // strictly inside `/earn` with an explicit estimate label.
  return "⚡ /earn"
}

// ---------------------------------------------------------------------------
// Out-of-Band Human Approval Token Vault (`CPL-EARN-03`)
// ---------------------------------------------------------------------------

export interface EarnOfferApprovalBinding {
  readonly quoteId: string
  readonly totalPayoutSats: number
  readonly visibility: TraceVisibility
  readonly termsSha256: string
}

interface StoredApprovalEntry extends EarnOfferApprovalBinding {
  readonly token: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  consumed: boolean
}

export type ConsumeApprovalResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code:
        | "missing_token"
        | "unknown_token"
        | "already_consumed"
        | "expired_token"
        | "binding_mismatch"
      readonly message: string
    }

export const DEFAULT_EARN_APPROVAL_TTL_MS = 5 * 60 * 1000

/**
 * Deterministic-capable single-use human approval vault ensuring an LLM tool call
 * (`earn_confirm_trace_sale`) can NEVER sign a `kind:31920` trace sale without an
 * explicit out-of-band UI/CLI confirmation bound to the exact quote parameters.
 */
export interface EarnActionApprovalBinding {
  readonly lane: "bug_reports" | "compute" | "github_issues" | "psionic_opt"
  readonly actionId: string
  readonly targetDigest: string
  readonly expectedPayoutSats: number
}

interface StoredActionApprovalEntry extends EarnActionApprovalBinding {
  readonly token: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  consumed: boolean
}

export class EarnApprovalTokenVault {
  private readonly entries = new Map<string, StoredApprovalEntry>()
  private readonly actionEntries = new Map<string, StoredActionApprovalEntry>()
  private seq = 0
  private readonly secretSalt: string

  constructor(secretSalt = "earn-vault-default-salt") {
    this.secretSalt = secretSalt
  }

  mintActionApprovalToken(
    binding: EarnActionApprovalBinding,
    nowMs: number,
    ttlMs: number = DEFAULT_EARN_APPROVAL_TTL_MS
  ): string {
    if (!Number.isFinite(nowMs) || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError(
        `EarnApprovalTokenVault: nowMs (${String(nowMs)}) and ttlMs (${String(ttlMs)}) must be finite with ttlMs > 0.`
      )
    }
    const expiresAtMs = nowMs + Math.max(1_000, ttlMs)
    if (!Number.isFinite(expiresAtMs)) {
      throw new RangeError("EarnApprovalTokenVault: computed expiresAtMs overflowed finite range.")
    }
    this.seq += 1
    const material = `${this.secretSalt}:act:${this.seq}:${binding.lane}:${binding.actionId}:${binding.targetDigest}:${binding.expectedPayoutSats}:${nowMs}`
    const digest = bytesToHex(sha256Bytes(utf8Encode(material))).slice(0, 32)
    const token = `earn_act_${digest}`
    this.actionEntries.set(token, {
      ...binding,
      token,
      issuedAtMs: nowMs,
      expiresAtMs,
      consumed: false
    })
    return token
  }

  consumeActionApprovalToken(
    rawToken: string | undefined,
    expected: EarnActionApprovalBinding,
    nowMs: number
  ): ConsumeApprovalResult {
    const token = (rawToken ?? "").trim()
    if (!token) {
      return {
        ok: false,
        code: "missing_token",
        message: `Human confirmation required (${expected.lane}): supply a single-use userApprovalToken before external submission or settlement.`
      }
    }
    const entry = this.actionEntries.get(token)
    if (!entry) {
      return {
        ok: false,
        code: "unknown_token",
        message: "Unrecognized or forged userApprovalToken."
      }
    }
    if (entry.consumed) {
      return {
        ok: false,
        code: "already_consumed",
        message: "userApprovalToken was already consumed and cannot be replayed."
      }
    }
    if (!Number.isFinite(nowMs) || !Number.isFinite(entry.expiresAtMs) || !(nowMs <= entry.expiresAtMs)) {
      return {
        ok: false,
        code: "expired_token",
        message: "userApprovalToken expired; re-confirm the action in /earn."
      }
    }
    if (
      entry.lane !== expected.lane ||
      entry.actionId !== expected.actionId ||
      entry.targetDigest !== expected.targetDigest ||
      entry.expectedPayoutSats !== expected.expectedPayoutSats
    ) {
      return {
        ok: false,
        code: "binding_mismatch",
        message: "userApprovalToken does not match the staged Earn lane action parameters."
      }
    }
    entry.consumed = true
    return { ok: true }
  }

  mintApprovalToken(
    binding: EarnOfferApprovalBinding,
    nowMs: number,
    ttlMs: number = DEFAULT_EARN_APPROVAL_TTL_MS
  ): string {
    if (!Number.isFinite(nowMs) || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError(
        `EarnApprovalTokenVault: nowMs (${String(nowMs)}) and ttlMs (${String(ttlMs)}) must be finite with ttlMs > 0.`
      )
    }
    const expiresAtMs = nowMs + Math.max(1_000, ttlMs)
    if (!Number.isFinite(expiresAtMs)) {
      throw new RangeError("EarnApprovalTokenVault: computed expiresAtMs overflowed finite range.")
    }
    this.seq += 1
    const material = `${this.secretSalt}:${this.seq}:${binding.quoteId}:${binding.totalPayoutSats}:${binding.visibility}:${binding.termsSha256}:${nowMs}`
    const digest = bytesToHex(sha256Bytes(utf8Encode(material))).slice(0, 32)
    const token = `earn_appr_${digest}`
    this.entries.set(token, {
      ...binding,
      token,
      issuedAtMs: nowMs,
      expiresAtMs,
      consumed: false
    })
    return token
  }

  consumeApprovalToken(
    rawToken: string | undefined,
    expected: EarnOfferApprovalBinding,
    nowMs: number
  ): ConsumeApprovalResult {
    const token = (rawToken ?? "").trim()
    if (!token) {
      return {
        ok: false,
        code: "missing_token",
        message: "Human confirmation required: approve the Offer Card in /earn before completing the sale."
      }
    }
    const entry = this.entries.get(token)
    if (!entry) {
      return {
        ok: false,
        code: "unknown_token",
        message: "Unrecognized or forged userApprovalToken."
      }
    }
    if (entry.consumed) {
      return {
        ok: false,
        code: "already_consumed",
        message: "userApprovalToken was already consumed and cannot be replayed."
      }
    }
    if (!Number.isFinite(nowMs) || !Number.isFinite(entry.expiresAtMs) || !(nowMs <= entry.expiresAtMs)) {
      return {
        ok: false,
        code: "expired_token",
        message: "userApprovalToken expired; re-confirm the offer in /earn."
      }
    }
    if (
      entry.quoteId !== expected.quoteId ||
      entry.totalPayoutSats !== expected.totalPayoutSats ||
      entry.visibility !== expected.visibility ||
      entry.termsSha256 !== expected.termsSha256
    ) {
      return {
        ok: false,
        code: "binding_mismatch",
        message: "userApprovalToken does not match the quoted offer parameters."
      }
    }
    entry.consumed = true
    return { ok: true }
  }
}

// ---------------------------------------------------------------------------
// Unified Earn + Trace-Seller Receipt Reconciliation (#14982)
// ---------------------------------------------------------------------------

export interface TraceSellerLedgerReceiptLike {
  readonly purchaseId: string
  readonly quoteId: string
  readonly soldAtMs: number
  readonly visibility: TraceVisibility
  readonly totalPayoutSats: number
  readonly paymentHash: string
  readonly paymentPreimage?: string | null | undefined
  readonly agreementEventId: string
  readonly trajectoryIds: ReadonlyArray<string>
}

export interface ReconciledEarnReceiptsResult {
  readonly receipts: ReadonlyArray<EarnSettledReceiptEntry>
  readonly stats: {
    readonly settledTraceCount: number
    readonly totalEarnedSats: number
    readonly totalRefundedSats: number
    readonly refundCount: number
    readonly lastSoldAtMs: number | null
  }
}

/**
 * Pure, deterministic reconciliation between `~/.openagents/psionic-code/earn.json`
 * settled receipts and `~/.openagents/trace-seller/ledger.jsonl` receipts (`#14982`).
 *
 * Deduplicates by `sparkTransferId` (when present) -> `purchaseId` -> `quoteId`,
 * sorts newest-first, and computes exact conserved `totalEarnedSats` and `settledTraceCount`.
 */
export function mergeEarnAndTraceSellerReceipts(
  earnReceipts: ReadonlyArray<EarnSettledReceiptEntry>,
  ledgerReceipts: ReadonlyArray<TraceSellerLedgerReceiptLike>
): ReconciledEarnReceiptsResult {
  const byKey = new Map<string, EarnSettledReceiptEntry>()
  const seenSparkIds = new Set<string>()
  const seenPurchaseIds = new Set<string>()
  const seenQuoteIds = new Set<string>()

  const addIfNew = (entry: EarnSettledReceiptEntry): void => {
    const sparkId = entry.sparkTransferId?.trim() || ""
    const purchaseId = entry.purchaseId.trim()
    const quoteId = entry.quoteId.trim()
    if (sparkId && seenSparkIds.has(sparkId)) return
    if (purchaseId && seenPurchaseIds.has(purchaseId)) return
    if (quoteId && seenQuoteIds.has(quoteId)) return

    const primaryKey = sparkId || purchaseId || quoteId || `receipt_${byKey.size}`
    byKey.set(primaryKey, entry)
    if (sparkId) seenSparkIds.add(sparkId)
    if (purchaseId) seenPurchaseIds.add(purchaseId)
    if (quoteId) seenQuoteIds.add(quoteId)
  }

  // Prefer richer EarnModeState entries first, then backfill any trace-seller ledger entries
  for (const r of earnReceipts) {
    addIfNew(r)
  }
  for (const l of ledgerReceipts) {
    const sparkId = l.paymentHash && l.paymentHash.trim().length > 0 ? l.paymentHash.trim() : null
    addIfNew({
      purchaseId: l.purchaseId,
      quoteId: l.quoteId,
      lane: "traces",
      visibility: l.visibility,
      acceptedCount: Math.max(1, l.trajectoryIds.length),
      settledSats: Math.max(0, Math.trunc(l.totalPayoutSats)),
      agreementEventId: l.agreementEventId,
      sparkTransferId: sparkId,
      buyerLabel: "Dave (Sovereign Agent #4)",
      settledAtMs: l.soldAtMs
    })
  }

  const merged = [...byKey.values()].sort((a, b) => b.settledAtMs - a.settledAtMs)
  let totalEarnedSats = 0
  let totalRefundedSats = 0
  let refundCount = 0
  let settledTraceCount = 0
  let lastSoldAtMs: number | null = null
  for (const r of merged) {
    if (r.kind === "refund") {
      totalRefundedSats += Math.max(0, Math.trunc(r.settledSats))
      refundCount += 1
      continue
    }
    totalEarnedSats += Math.max(0, Math.trunc(r.settledSats))
    settledTraceCount += Math.max(0, Math.trunc(r.acceptedCount))
    if (lastSoldAtMs === null || r.settledAtMs > lastSoldAtMs) {
      lastSoldAtMs = r.settledAtMs
    }
  }

  return {
    receipts: merged,
    stats: {
      settledTraceCount,
      totalEarnedSats,
      totalRefundedSats,
      refundCount,
      lastSoldAtMs
    }
  }
}
