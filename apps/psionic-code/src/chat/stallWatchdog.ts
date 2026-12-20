/**
 * Deterministic Stall Watchdog & Runaway-Turn Circuit Breaker (`OMP-04` / `#14887`).
 *
 * Remains completely dormant (`0` extra tokens, `0` extra LLM calls, `0` JSONL noise) on
 * healthy multi-round turns with forward progress, and escalates through 3 deterministic
 * tiers only when concrete stall/thrash heuristics trip:
 * - **Level 1 (Strategy Pivot Injection):** `consecutiveToolErrors >= 3`,
 *   `consecutiveDedupBlocks >= 2`, `repeatedTimeoutTarget >= 2`, or `midTurnCompactions >= 3`.
 *   Injects `<stall_watchdog_intervention>` naming the exact repeating signature and
 *   quarantines identical command retries until a file mutation (`edit`/`write`) occurs.
 * - **Level 2 (Bounded Advisor Diagnosis):** `roundsSinceLastProgress >= 20` or a second
 *   Level 1 trigger in the same turn. In authenticated cloud mode, runs a single bounded
 *   advisor diagnosis (`<= 15s`, `<= 800` output tokens) strictly via OpenAgents API
 *   (`buildOpenAgentsCloudEndpoint` -> `${origin}/api/v1`); in `--local` mode, synthesizes
 *   a zero-network structured local self-critique from the 10-call deterministic ledger.
 * - **Level 3 (Hard Runaway Guardrail):** `midTurnCompactions >= 5` (without file edits),
 *   `consecutiveDedupBlocks >= 4`, or an optional user-configured `level3MaxUnsteeredRounds`
 *   (defaults to `Infinity` / unlimited so active coding turns NEVER stop prematurely).
 *   Cleanly pauses the turn (`forcedSynthesis: false`) unless `pauseOnStall: false` is set,
 *   with a structured Markdown checkpoint report; resets cleanly on user steering or `/continue`.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  buildOpenAgentsCloudEndpoint,
  isLocalPsionicQwen4Endpoint,
  type ChatEndpoint,
  type ExecutionMode
} from "./provider.ts"
import {
  canonicalizeToolArgs,
  extractBashCommandFromRawArgs,
  isNonMutatingInspectionBashCommand
} from "./sessionTypes.ts"
import { extractToolFilePath } from "./toolSurfaceAssembler.ts"

export const DEFAULT_LEVEL1_CONSECUTIVE_ERRORS = 3
export const DEFAULT_LEVEL1_CONSECUTIVE_DEDUP_BLOCKS = 2
export const DEFAULT_LEVEL1_REPEATED_TIMEOUTS = 2
export const DEFAULT_LEVEL1_MID_TURN_COMPACTIONS = 3
export const DEFAULT_LEVEL1_DECODER_RETRACTIONS = 2
export const DEFAULT_LEVEL1_DECODER_EOS_FALLBACKS = 2
export const DEFAULT_LEVEL2_ROUNDS_SINCE_PROGRESS = 20
export const DEFAULT_LEVEL3_MID_TURN_COMPACTIONS = 5
export const DEFAULT_LEVEL3_MAX_UNSTEERED_ROUNDS = Number.POSITIVE_INFINITY
export const DEFAULT_LEVEL3_CONSECUTIVE_DEDUP_BLOCKS = 4
export const DEFAULT_LEVEL3_DECODER_RETRACTIONS = 6
export const DEFAULT_LEVEL3_DECODER_EOS_FALLBACKS = 4

export type ConfigurableRoundLimit = number | "infinite" | "unlimited" | null | undefined

export function normalizeConfiguredRoundCeiling(
  raw: ConfigurableRoundLimit,
  defaultCeiling: number = Number.POSITIVE_INFINITY
): number {
  if (raw === undefined) return defaultCeiling
  if (raw === null) return Number.POSITIVE_INFINITY
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase()
    if (lower === "infinite" || lower === "unlimited" || lower === "inf" || lower === "none" || lower === "0") {
      return Number.POSITIVE_INFINITY
    }
    const parsed = Number(lower)
    if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed)
    return Number.POSITIVE_INFINITY
  }
  if (!Number.isFinite(raw) || raw <= 0) return Number.POSITIVE_INFINITY
  return Math.floor(raw)
}
export const MAX_ADVISOR_TIMEOUT_MS = 15_000
export const MAX_ADVISOR_OUTPUT_TOKENS = 800
const MAX_LEDGER_ENTRIES = 10
const MAX_SUCCEEDED_ACTIONS = 12

export type StallWatchdogLevel = 1 | 2 | 3

export type StallWatchdogTriggerReason =
  | "consecutive_tool_errors"
  | "consecutive_dedup_blocks"
  | "repeated_timeout_target"
  | "mid_turn_compactions"
  | "decoder_harness_retraction"
  | "decoder_eos_fallback"
  | "rounds_without_progress"
  | "repeated_level1_escalation"
  | "unsteered_round_ceiling"

export interface StallWatchdogDecoderHarnessSignal {
  readonly tier: 2 | 3
  readonly action: "loop_detected" | "gdn_rollback" | "negative_bias"
  readonly retractedTokens: number
  readonly reason: string
}

export interface StallWatchdogDecoderTelemetry {
  readonly wireVersion?: 1 | 2 | undefined
  readonly harnessEvents?: ReadonlyArray<StallWatchdogDecoderHarnessSignal> | undefined
  readonly numRetractions?: number | undefined
  readonly jumpForwardTokens?: number | undefined
  readonly eosFallback?: boolean | undefined
  readonly finishReason?: string | undefined
  readonly stopDetail?: string | undefined
}

export interface StallWatchdogLedgerEntry {
  readonly round: number
  readonly toolName: string
  readonly summary: string
  readonly signature: string
  readonly ok: boolean
  readonly deduped: boolean
  readonly timedOut: boolean
  readonly mutated: boolean
  readonly durationMs: number
  readonly errorPreview?: string | undefined
}

export interface StallWatchdogAdvisorInput {
  readonly userGoal: string
  readonly round: number
  readonly reason: StallWatchdogTriggerReason
  readonly ledger: ReadonlyArray<StallWatchdogLedgerEntry>
  readonly modifiedFiles: ReadonlyArray<string>
}

export type StallWatchdogAdvisorCaller = (
  input: StallWatchdogAdvisorInput
) => Promise<string | undefined> | string | undefined

export interface StallWatchdogOptions {
  readonly enabled?: boolean | undefined
  readonly level1ConsecutiveErrors?: number | undefined
  readonly level1ConsecutiveDedupBlocks?: number | undefined
  readonly level1RepeatedTimeouts?: number | undefined
  readonly level1MidTurnCompactions?: number | undefined
  readonly level1DecoderRetractions?: number | undefined
  readonly level1DecoderEosFallbacks?: number | undefined
  readonly level2RoundsSinceProgress?: number | undefined
  readonly level3MidTurnCompactions?: number | undefined
  readonly level3MaxUnsteeredRounds?: ConfigurableRoundLimit
  readonly maxUnsteeredRounds?: ConfigurableRoundLimit
  readonly level3ConsecutiveDedupBlocks?: number | undefined
  readonly level3DecoderRetractions?: number | undefined
  readonly level3DecoderEosFallbacks?: number | undefined
  readonly pauseOnStall?: boolean | undefined
  readonly enableCloudAdvisor?: boolean | undefined
  readonly advisorTimeoutMs?: number | undefined
  readonly advisorCaller?: StallWatchdogAdvisorCaller | undefined
}

export interface StallWatchdogRoundToolInput {
  readonly effectiveName: string
  readonly effectiveRawArgs: string
  readonly summary: string
  readonly ok: boolean
  readonly deduped: boolean
  readonly mutated: boolean
  readonly preview: string
  readonly content: string
  readonly durationMs: number
}

export interface StallWatchdogSnapshot {
  readonly consecutiveToolErrors: number
  readonly consecutiveDedupBlocks: number
  readonly midTurnCompactions: number
  readonly roundsSinceLastProgress: number
  readonly repeatedTimeoutTarget: number
  readonly lastTimeoutTarget: string | undefined
  readonly cumulativeToolTimeMs: number
  readonly unsteeredRounds: number
  readonly decoderRetractions: number
  readonly retractedTokens: number
  readonly decoderEosFallbacks: number
  readonly jumpForwardTokens: number
  readonly level1Count: number
  readonly level2Fired: boolean
  readonly quarantinedSignatures: ReadonlyArray<string>
  readonly modifiedFiles: ReadonlyArray<string>
  readonly succeededActions: ReadonlyArray<string>
}

export interface PersistedWatchdogInterventionEvent {
  readonly level: StallWatchdogLevel
  readonly reason: StallWatchdogTriggerReason
  readonly round: number
  readonly signature?: string | undefined
  readonly summary: string
}

export type StallWatchdogDecision =
  | { readonly action: "none" }
  | {
      readonly action: "inject"
      readonly level: 1 | 2
      readonly reason: StallWatchdogTriggerReason
      readonly signature?: string | undefined
      readonly injectedBlock: string
      readonly statusSummary: string
      readonly transcriptEvents: ReadonlyArray<PersistedWatchdogInterventionEvent>
    }
  | {
      readonly action: "pause"
      readonly level: 3
      readonly reason: StallWatchdogTriggerReason
      readonly signature?: string | undefined
      readonly checkpointReport: string
      readonly statusSummary: string
      readonly transcriptEvents: ReadonlyArray<PersistedWatchdogInterventionEvent>
    }

const OpenAiAdvisorResponseJson = Schema.fromJsonString(
  Schema.Struct({
    choices: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          message: Schema.optionalKey(
            Schema.Struct({
              content: Schema.optionalKey(Schema.NullOr(Schema.String))
            })
          ),
          text: Schema.optionalKey(Schema.NullOr(Schema.String))
        })
      )
    )
  })
)

const AnthropicAdvisorResponseJson = Schema.fromJsonString(
  Schema.Struct({
    content: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          type: Schema.String,
          text: Schema.optionalKey(Schema.String)
        })
      )
    )
  })
)

const VERIFICATION_CMD_RE =
  /\b(?:vitest|bun\s+test|pytest|cargo\s+test|go\s+test|tsc|tsgo|coax\s+(?:test|check)|pnpm\s+(?:--dir\s+\S+\s+)?(?:test\S*|check\S*|verify\S*))\b/i

const TIMEOUT_PATTERN_RE =
  /\b(?:timed\s+out(?:\s+after\s+\d+\s*m?s)?|command\s+timed\s+out|execution\s+timeout|ETIMEDOUT)\b/i

export function isToolCallTimeout(preview: string, content: string): boolean {
  return TIMEOUT_PATTERN_RE.test(preview) || TIMEOUT_PATTERN_RE.test(content.slice(0, 1_200))
}

/**
 * Normalize a shell command or tool call into a stable signature, plus a timeout-normalized
 * target (stripping `timeout <N>` wrappers and `--testTimeout` flags so `180s` -> `35s` retries
 * on the exact same hanging Vitest command match deterministically).
 */
export function computeToolActionSignature(toolName: string, rawArgs: string): string {
  if (toolName === "bash") {
    const cmd = extractBashCommandFromRawArgs(rawArgs).replace(/\s+/g, " ").trim()
    return `bash:${cmd}`
  }
  return `${toolName}:${canonicalizeToolArgs(toolName, rawArgs)}`
}

export function normalizeTimeoutTarget(toolName: string, rawArgs: string): string {
  if (toolName === "bash") {
    const rawCmd = extractBashCommandFromRawArgs(rawArgs)
      .replace(/^\s*(?:g?timeout\s+(?:-k\s+\S+\s+)?(?:-s\s+\S+\s+)?\d+[smhd]?\s+)+/i, "")
      .replace(/\s+--(?:testTimeout|hookTimeout)(?:=|\s+)\d+/gi, "")
      .replace(/\s+/g, " ")
      .trim()
    return `bash:${rawCmd}`
  }
  return computeToolActionSignature(toolName, rawArgs)
}

function isFileMutatingSuccess(rec: StallWatchdogRoundToolInput): boolean {
  if (!rec.ok || !rec.mutated) return false
  if (rec.effectiveName === "bash") {
    const cmd = extractBashCommandFromRawArgs(rec.effectiveRawArgs)
    return !isNonMutatingInspectionBashCommand(cmd)
  }
  return true
}

function isVerificationPass(rec: StallWatchdogRoundToolInput): boolean {
  if (!rec.ok || rec.deduped || rec.effectiveName !== "bash") return false
  const cmd = extractBashCommandFromRawArgs(rec.effectiveRawArgs)
  return VERIFICATION_CMD_RE.test(cmd)
}

function stripThinkBlocks(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim()
}

function buildDeterministicLocalAdvisorPlan(input: StallWatchdogAdvisorInput): string {
  const recentFailures = input.ledger.filter((e) => !e.ok || e.deduped)
  const topFailure = recentFailures[recentFailures.length - 1]
  const repeatedSig = topFailure ? `${topFailure.toolName}(${topFailure.summary.slice(0, 80)})` : "repeated inspection/test loop"
  const bullet1 = topFailure?.timedOut
    ? `- Isolate the hanging check: stop running '${repeatedSig}' as a broad/unbounded command and run a single targeted test file with an explicit short OS timeout (e.g. 'timeout 30 ... <single-file>').`
    : topFailure?.deduped
      ? `- Break the duplicate-call loop: '${repeatedSig}' is already cached/blocked — do NOT invoke it again; either apply a concrete 'edit'/'write' change or synthesize from existing evidence.`
      : `- Diagnose before retrying: '${repeatedSig}' failed (${topFailure?.errorPreview ?? "non-zero exit"}); read the specific failing lines with 'read' before running another command.`
  const bullet2 =
    input.modifiedFiles.length > 0
      ? `- Verify localized edits (${input.modifiedFiles.slice(-3).join(", ")}) directly against the failing assertion or compiler diagnostic instead of re-running full workspace suites.`
      : `- Zero files have been modified in recent rounds; formulate the exact code change needed for the user's goal or report the concrete blocker.`
  const bullet3 = `- Complete the next concrete mutation/targeted check within 2-3 rounds, or summarize exact findings and remaining blockers clearly for the user.`
  return [bullet1, bullet2, bullet3].join("\n")
}

async function requestCloudAdvisorPlan(options: {
  readonly endpoint: ChatEndpoint
  readonly input: StallWatchdogAdvisorInput
  readonly timeoutMs: number
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<string | undefined> {
  const fetchImpl = options.fetchImpl ?? fetch
  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(options.endpoint)
  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) return undefined
    options.signal.addEventListener("abort", onParentAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)

  try {
    const baseUrl = options.endpoint.baseUrl.replace(/\/+$/, "")
    const isAnthropic = options.endpoint.protocol === "anthropic"
    const url = isAnthropic ? `${baseUrl}/messages` : `${baseUrl}/chat/completions`

    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json"
    })
    if (isAnthropic) {
      if (options.endpoint.apiKey) headers.set("x-api-key", options.endpoint.apiKey)
      headers.set("anthropic-version", "2023-06-01")
    } else if (options.endpoint.apiKey) {
      headers.set("authorization", `Bearer ${options.endpoint.apiKey}`)
    }

    const systemPrompt = [
      "You are a concise stall-recovery advisor for an autonomous coding agent.",
      "Given ONLY the active goal and the last 10 tool outcomes, output a 3-bullet corrective plan (`- ...`).",
      "Rules: max 3 bullets, <= 120 words total, name specific files/commands from the ledger, forbid repeating failed/blocked commands, and prefer targeted single-file checks with explicit timeouts."
    ].join("\n")

    const ledgerLines = options.input.ledger.map((e) => {
      const status = e.deduped ? "DEDUP_BLOCKED" : e.timedOut ? "TIMEOUT" : e.ok ? "OK" : "ERROR"
      const err = e.errorPreview ? ` — ${e.errorPreview}` : ""
      return `[r${e.round}] ${status} ${e.toolName}(${e.summary.slice(0, 90)}) (${e.durationMs}ms)${err}`
    })

    const userContent = [
      `Active goal: ${options.input.userGoal.slice(0, 600)}`,
      `Stall trigger: ${options.input.reason} at round ${options.input.round}`,
      `Modified files: ${options.input.modifiedFiles.length > 0 ? options.input.modifiedFiles.join(", ") : "(none)"}`,
      "Last tool calls:",
      ...ledgerLines
    ].join("\n")

    let body: string
    if (isAnthropic) {
      body = JSON.stringify({
        model: options.endpoint.model,
        max_tokens: MAX_ADVISOR_OUTPUT_TOKENS,
        temperature: 0,
        stream: false,
        system: systemPrompt,
        messages: [{ role: "user", content: userContent }]
      })
    } else {
      const payload: Record<string, unknown> = {
        model: options.endpoint.model,
        stream: false,
        max_tokens: MAX_ADVISOR_OUTPUT_TOKENS,
        temperature: 0,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent }
        ]
      }
      if (isLocalQwen4) {
        payload.cache_prompt = false
        payload.reasoning_effort = "off"
      } else if (options.endpoint.provider === "openagents") {
        payload.reasoning_effort = "low"
      }
      body = JSON.stringify(payload)
    }

    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: controller.signal
    })
    if (!res.ok) return undefined
    const rawText = await res.text()
    let extracted = ""
    if (isAnthropic) {
      const parsed = Schema.decodeOption(AnthropicAdvisorResponseJson)(rawText)
      if (Option.isSome(parsed)) {
        extracted =
          parsed.value.content
            ?.filter((b) => b.type === "text" && typeof b.text === "string")
            .map((b) => b.text ?? "")
            .join("\n") ?? ""
      }
    } else {
      const parsed = Schema.decodeOption(OpenAiAdvisorResponseJson)(rawText)
      if (Option.isSome(parsed)) {
        const first = parsed.value.choices?.[0]
        extracted = first?.message?.content ?? first?.text ?? ""
      }
    }
    const cleaned = stripThinkBlocks(extracted)
    return cleaned.length > 0 ? cleaned.slice(0, 2_000) : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    if (options.signal) {
      options.signal.removeEventListener("abort", onParentAbort)
    }
  }
}

export class StallWatchdog {
  private readonly enabled: boolean
  private readonly level1ConsecutiveErrors: number
  private readonly level1ConsecutiveDedupBlocks: number
  private readonly level1RepeatedTimeouts: number
  private readonly level1MidTurnCompactions: number
  private readonly level1DecoderRetractions: number
  private readonly level1DecoderEosFallbacks: number
  private readonly level2RoundsSinceProgress: number
  private readonly level3MidTurnCompactions: number
  private readonly level3MaxUnsteeredRounds: number
  private readonly level3ConsecutiveDedupBlocks: number
  private readonly level3DecoderRetractions: number
  private readonly level3DecoderEosFallbacks: number
  private readonly pauseOnStall: boolean
  private readonly enableCloudAdvisor: boolean
  private readonly advisorTimeoutMs: number
  private readonly advisorCaller: StallWatchdogAdvisorCaller | undefined

  private consecutiveToolErrors = 0
  private consecutiveDedupBlocks = 0
  private midTurnCompactions = 0
  private decoderRetractions = 0
  private retractedTokens = 0
  private decoderEosFallbacks = 0
  private jumpForwardTokens = 0
  private roundsSinceLastProgress = 0
  private cumulativeToolTimeMs = 0
  private roundBudgetStart = 0
  private steeredInCurrentEpoch = false
  private hadPriorEditOrFailure = false

  private readonly timeoutCountsByTarget = new Map<string, number>()
  private lastTimeoutTarget: string | undefined
  private repeatedTimeoutTarget = 0
  private lastFailureSignature: string | undefined
  private lastFailureDetail: string | undefined

  private level1Count = 0
  private lastLevel1Round = -10
  private readonly firedLevel1Reasons = new Set<StallWatchdogTriggerReason>()
  private level2Fired = false

  private readonly quarantinedSignatures = new Set<string>()
  private readonly quarantinedTimeoutTargets = new Set<string>()
  private readonly modifiedFiles = new Set<string>()
  private readonly succeededActions: Array<string> = []
  private readonly recentLedger: Array<StallWatchdogLedgerEntry> = []

  constructor(options: StallWatchdogOptions = {}) {
    this.enabled = options.enabled !== false
    this.level1ConsecutiveErrors =
      options.level1ConsecutiveErrors ?? DEFAULT_LEVEL1_CONSECUTIVE_ERRORS
    this.level1ConsecutiveDedupBlocks =
      options.level1ConsecutiveDedupBlocks ?? DEFAULT_LEVEL1_CONSECUTIVE_DEDUP_BLOCKS
    this.level1RepeatedTimeouts =
      options.level1RepeatedTimeouts ?? DEFAULT_LEVEL1_REPEATED_TIMEOUTS
    this.level1MidTurnCompactions =
      options.level1MidTurnCompactions ?? DEFAULT_LEVEL1_MID_TURN_COMPACTIONS
    this.level1DecoderRetractions =
      options.level1DecoderRetractions ?? DEFAULT_LEVEL1_DECODER_RETRACTIONS
    this.level1DecoderEosFallbacks =
      options.level1DecoderEosFallbacks ?? DEFAULT_LEVEL1_DECODER_EOS_FALLBACKS
    this.level2RoundsSinceProgress =
      options.level2RoundsSinceProgress ?? DEFAULT_LEVEL2_ROUNDS_SINCE_PROGRESS
    this.level3MidTurnCompactions =
      options.level3MidTurnCompactions ?? DEFAULT_LEVEL3_MID_TURN_COMPACTIONS
    this.level3MaxUnsteeredRounds = normalizeConfiguredRoundCeiling(
      options.level3MaxUnsteeredRounds ?? options.maxUnsteeredRounds,
      DEFAULT_LEVEL3_MAX_UNSTEERED_ROUNDS
    )
    this.level3ConsecutiveDedupBlocks =
      options.level3ConsecutiveDedupBlocks ?? DEFAULT_LEVEL3_CONSECUTIVE_DEDUP_BLOCKS
    this.level3DecoderRetractions =
      options.level3DecoderRetractions ?? DEFAULT_LEVEL3_DECODER_RETRACTIONS
    this.level3DecoderEosFallbacks =
      options.level3DecoderEosFallbacks ?? DEFAULT_LEVEL3_DECODER_EOS_FALLBACKS
    this.pauseOnStall = options.pauseOnStall !== false
    this.enableCloudAdvisor = options.enableCloudAdvisor !== false
    this.advisorTimeoutMs = Math.min(
      MAX_ADVISOR_TIMEOUT_MS,
      Math.max(1_000, options.advisorTimeoutMs ?? MAX_ADVISOR_TIMEOUT_MS)
    )
    this.advisorCaller = options.advisorCaller
  }

  snapshot(currentRound = 0): StallWatchdogSnapshot {
    return {
      consecutiveToolErrors: this.consecutiveToolErrors,
      consecutiveDedupBlocks: this.consecutiveDedupBlocks,
      midTurnCompactions: this.midTurnCompactions,
      roundsSinceLastProgress: this.roundsSinceLastProgress,
      repeatedTimeoutTarget: this.repeatedTimeoutTarget,
      lastTimeoutTarget: this.lastTimeoutTarget,
      cumulativeToolTimeMs: this.cumulativeToolTimeMs,
      unsteeredRounds: Math.max(0, currentRound - this.roundBudgetStart),
      decoderRetractions: this.decoderRetractions,
      retractedTokens: this.retractedTokens,
      decoderEosFallbacks: this.decoderEosFallbacks,
      jumpForwardTokens: this.jumpForwardTokens,
      level1Count: this.level1Count,
      level2Fired: this.level2Fired,
      quarantinedSignatures: [...this.quarantinedSignatures],
      modifiedFiles: [...this.modifiedFiles],
      succeededActions: [...this.succeededActions]
    }
  }

  hasReachedDecoderThreshold(): boolean {
    if (!this.enabled) return false
    return (
      this.decoderRetractions >= this.level1DecoderRetractions ||
      this.decoderEosFallbacks >= this.level1DecoderEosFallbacks ||
      this.decoderRetractions >= this.level3DecoderRetractions ||
      this.decoderEosFallbacks >= this.level3DecoderEosFallbacks
    )
  }

  recordCompaction(): void {
    if (!this.enabled) return
    this.midTurnCompactions += 1
  }

  /**
   * Record native `X-Psionic-Wire: v2` `: oa-decoder` Tier-2/3 harness retractions and
   * grammar `eos_fallback` / `jump_forward_tokens` telemetry directly into the watchdog ledger.
   */
  recordDecoderTelemetry(telemetry: StallWatchdogDecoderTelemetry, round = 0): void {
    if (!this.enabled) return
    if (telemetry.jumpForwardTokens !== undefined && telemetry.jumpForwardTokens > 0) {
      this.jumpForwardTokens += Math.floor(telemetry.jumpForwardTokens)
    }

    let recordedHarnessRetractions = 0
    if (telemetry.harnessEvents && telemetry.harnessEvents.length > 0) {
      for (const ev of telemetry.harnessEvents) {
        const retracted = Math.max(0, Math.floor(ev.retractedTokens))
        this.retractedTokens += retracted
        if (ev.action === "gdn_rollback" || ev.action === "loop_detected" || retracted > 0) {
          this.decoderRetractions += 1
          recordedHarnessRetractions += 1
          const sig = `decoder_harness_retraction:${ev.reason}`
          const detail = `Tier-${ev.tier} ${ev.action} (${ev.reason}, retracted=${retracted})`
          this.lastFailureSignature = sig
          this.lastFailureDetail = detail
          this.recentLedger.push({
            round: round + 1,
            toolName: "oa-decoder",
            summary: detail,
            signature: sig,
            ok: false,
            deduped: false,
            timedOut: false,
            mutated: false,
            durationMs: 0,
            errorPreview: detail.slice(0, 140)
          })
          if (this.recentLedger.length > MAX_LEDGER_ENTRIES) {
            this.recentLedger.shift()
          }
        }
      }
    }

    if (
      recordedHarnessRetractions === 0 &&
      telemetry.numRetractions !== undefined &&
      telemetry.numRetractions > 0
    ) {
      const count = Math.floor(telemetry.numRetractions)
      this.decoderRetractions += count
      const sig = "decoder_harness_retraction:meta_info"
      const detail = `${count} in-decoder retraction(s) reported in meta_info.num_retractions`
      this.lastFailureSignature = sig
      this.lastFailureDetail = detail
      this.recentLedger.push({
        round: round + 1,
        toolName: "oa-decoder",
        summary: detail,
        signature: sig,
        ok: false,
        deduped: false,
        timedOut: false,
        mutated: false,
        durationMs: 0,
        errorPreview: detail.slice(0, 140)
      })
      if (this.recentLedger.length > MAX_LEDGER_ENTRIES) {
        this.recentLedger.shift()
      }
    }

    const isEosFallback =
      telemetry.eosFallback === true ||
      telemetry.finishReason === "grammar_eos_fallback" ||
      telemetry.stopDetail === "grammar_eos_fallback"
    if (isEosFallback) {
      this.decoderEosFallbacks += 1
      const sig = "decoder_eos_fallback"
      const detail = `Grammar mask exhausted all finite candidates (eos_fallback=true, jump_forward_tokens=${telemetry.jumpForwardTokens ?? 0})`
      this.lastFailureSignature = sig
      this.lastFailureDetail = detail
      this.recentLedger.push({
        round: round + 1,
        toolName: "oa-decoder",
        summary: detail,
        signature: sig,
        ok: false,
        deduped: false,
        timedOut: false,
        mutated: false,
        durationMs: 0,
        errorPreview: detail.slice(0, 140)
      })
      if (this.recentLedger.length > MAX_LEDGER_ENTRIES) {
        this.recentLedger.shift()
      }
    }
  }

  /**
   * Reset stall counters & round ceiling when user steering or `/continue` arrives.
   */
  resetOnUserSteering(currentRound: number): void {
    this.consecutiveToolErrors = 0
    this.consecutiveDedupBlocks = 0
    this.roundsSinceLastProgress = 0
    this.midTurnCompactions = 0
    this.decoderRetractions = 0
    this.decoderEosFallbacks = 0
    this.roundBudgetStart = currentRound
    this.steeredInCurrentEpoch = true
    this.level1Count = 0
    this.lastLevel1Round = -10
    this.firedLevel1Reasons.clear()
    this.level2Fired = false
    this.quarantinedSignatures.clear()
    this.quarantinedTimeoutTargets.clear()
  }

  /**
   * Check if a tool call matches a command signature temporarily quarantined by Level 1
   * until a file edit occurs.
   */
  checkQuarantinedCall(
    toolName: string,
    rawArgs: string
  ): { readonly blocked: true; readonly signature: string; readonly message: string } | { readonly blocked: false } {
    if (!this.enabled || (this.quarantinedSignatures.size === 0 && this.quarantinedTimeoutTargets.size === 0)) {
      return { blocked: false }
    }
    const sig = computeToolActionSignature(toolName, rawArgs)
    const timeoutTarget = normalizeTimeoutTarget(toolName, rawArgs)
    if (this.quarantinedSignatures.has(sig) || this.quarantinedTimeoutTargets.has(timeoutTarget)) {
      return {
        blocked: true,
        signature: sig,
        message:
          `Stall watchdog blocked repeated command '${sig.slice(0, 140)}': this exact failing/hanging signature is quarantined until you modify a file with 'edit'/'write' or run a narrower targeted check.`
      }
    }
    return { blocked: false }
  }

  /**
   * Record the completed tool batch for `round` (`0`-based) and evaluate Level 1 / 2 / 3 escalation.
   */
  async evaluateRound(options: {
    readonly round: number
    readonly userGoal: string
    readonly results: ReadonlyArray<StallWatchdogRoundToolInput>
    readonly mode: ExecutionMode
    readonly activeEndpoint: ChatEndpoint
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly decoderTelemetry?: StallWatchdogDecoderTelemetry | undefined
  }): Promise<StallWatchdogDecision> {
    if (!this.enabled) return { action: "none" }

    const { round, results } = options
    if (options.decoderTelemetry !== undefined) {
      this.recordDecoderTelemetry(options.decoderTelemetry, round)
    }
    let roundHadNonDedupFailure = false
    let roundDedupCount = 0
    let roundMadeProgress = false
    let roundMutatedFile = false
    let roundNewTimeoutCount = 0
    let roundTimeoutSig: string | undefined

    for (const rec of results) {
      this.cumulativeToolTimeMs += Math.max(0, rec.durationMs)
      const sig = computeToolActionSignature(rec.effectiveName, rec.effectiveRawArgs)
      const timedOut = !rec.ok && !rec.deduped && isToolCallTimeout(rec.preview, rec.content)

      if (rec.deduped) {
        roundDedupCount += 1
        this.lastFailureSignature = sig
        this.lastFailureDetail = rec.content.split("\n")[0]?.slice(0, 200) ?? rec.preview
      } else if (!rec.ok) {
        roundHadNonDedupFailure = true
        this.hadPriorEditOrFailure = true
        this.lastFailureSignature = sig
        this.lastFailureDetail = rec.content.split("\n")[0]?.slice(0, 200) ?? rec.preview
        if (timedOut) {
          const target = normalizeTimeoutTarget(rec.effectiveName, rec.effectiveRawArgs)
          const nextTimeoutCount = (this.timeoutCountsByTarget.get(target) ?? 0) + 1
          this.timeoutCountsByTarget.set(target, nextTimeoutCount)
          this.lastTimeoutTarget = target
          this.repeatedTimeoutTarget = Math.max(this.repeatedTimeoutTarget, nextTimeoutCount)
          roundNewTimeoutCount = Math.max(roundNewTimeoutCount, nextTimeoutCount)
          roundTimeoutSig = target
        }
      } else {
        // `rec.ok && !rec.deduped`
        const label = `${rec.effectiveName}(${rec.summary.slice(0, 64)})`
        if (!this.succeededActions.includes(label)) {
          this.succeededActions.push(label)
          if (this.succeededActions.length > MAX_SUCCEEDED_ACTIONS) {
            this.succeededActions.shift()
          }
        }

        if (isFileMutatingSuccess(rec)) {
          roundMutatedFile = true
          roundMadeProgress = true
          this.hadPriorEditOrFailure = true
          const filePath = extractToolFilePath(rec.effectiveRawArgs) ?? rec.summary
          if (filePath.trim().length > 0) {
            this.modifiedFiles.add(filePath.trim())
          }
        } else if (this.hadPriorEditOrFailure && isVerificationPass(rec)) {
          roundMadeProgress = true
        }
      }

      this.recentLedger.push({
        round: round + 1,
        toolName: rec.effectiveName,
        summary: rec.summary,
        signature: sig,
        ok: rec.ok,
        deduped: rec.deduped,
        timedOut,
        mutated: rec.mutated && rec.ok,
        durationMs: rec.durationMs,
        ...(!rec.ok
          ? { errorPreview: (rec.content.split("\n")[0] ?? rec.preview).slice(0, 140) }
          : {})
      })
      if (this.recentLedger.length > MAX_LEDGER_ENTRIES) {
        this.recentLedger.shift()
      }
    }

    if (roundMutatedFile) {
      // Any genuine file mutation lifts quarantined retry blocks and resets error/dedup/compaction streaks
      this.quarantinedSignatures.clear()
      this.quarantinedTimeoutTargets.clear()
      this.timeoutCountsByTarget.clear()
      this.repeatedTimeoutTarget = 0
      this.midTurnCompactions = 0
      this.decoderRetractions = 0
      this.decoderEosFallbacks = 0
      this.firedLevel1Reasons.clear()
      this.lastLevel1Round = -10
    }

    if (roundDedupCount > 0) {
      this.consecutiveDedupBlocks += roundDedupCount
    } else if (results.some((r) => r.ok && !r.deduped)) {
      this.consecutiveDedupBlocks = 0
    }

    if (roundHadNonDedupFailure) {
      this.consecutiveToolErrors += 1
    } else if (results.length > 0 && roundDedupCount === 0) {
      this.consecutiveToolErrors = 0
    }

    if (roundMadeProgress) {
      this.roundsSinceLastProgress = 0
    } else {
      this.roundsSinceLastProgress += 1
    }

    const completedRoundsInEpoch = round + 1 - this.roundBudgetStart

    // -------------------------------------------------------------------------
    // Level 3 — Hard Runaway Circuit Breaker
    // -------------------------------------------------------------------------
    const level3Reason: StallWatchdogTriggerReason | undefined =
      this.consecutiveDedupBlocks >= this.level3ConsecutiveDedupBlocks
        ? "consecutive_dedup_blocks"
        : this.midTurnCompactions >= this.level3MidTurnCompactions
          ? "mid_turn_compactions"
          : this.decoderEosFallbacks >= this.level3DecoderEosFallbacks
            ? "decoder_eos_fallback"
            : this.decoderRetractions >= this.level3DecoderRetractions
              ? "decoder_harness_retraction"
              : !this.steeredInCurrentEpoch && completedRoundsInEpoch >= this.level3MaxUnsteeredRounds
                ? "unsteered_round_ceiling"
                : undefined

    if (level3Reason !== undefined && this.pauseOnStall) {
      const checkpointReport = this.formatLevel3CheckpointReport(round + 1, level3Reason)
      const statusSummary = `Stall watchdog paused turn (Level 3: ${level3Reason.replaceAll("_", " ")})`
      return {
        action: "pause",
        level: 3,
        reason: level3Reason,
        ...(this.lastFailureSignature !== undefined ? { signature: this.lastFailureSignature } : {}),
        checkpointReport,
        statusSummary,
        transcriptEvents: [
          {
            level: 3,
            reason: level3Reason,
            round: round + 1,
            ...(this.lastFailureSignature !== undefined
              ? { signature: this.lastFailureSignature }
              : {}),
            summary: statusSummary
          }
        ]
      }
    }

    // -------------------------------------------------------------------------
    // Determine if a Level 1 trigger condition currently holds
    // -------------------------------------------------------------------------
    let level1Candidate:
      | { readonly reason: StallWatchdogTriggerReason; readonly signature?: string | undefined }
      | undefined
    if (roundNewTimeoutCount >= this.level1RepeatedTimeouts && roundTimeoutSig) {
      level1Candidate = { reason: "repeated_timeout_target", signature: roundTimeoutSig }
    } else if (this.consecutiveDedupBlocks >= this.level1ConsecutiveDedupBlocks) {
      level1Candidate = {
        reason: "consecutive_dedup_blocks",
        signature: this.lastFailureSignature
      }
    } else if (this.consecutiveToolErrors >= this.level1ConsecutiveErrors) {
      level1Candidate = {
        reason: "consecutive_tool_errors",
        signature: this.lastFailureSignature
      }
    } else if (this.midTurnCompactions >= this.level1MidTurnCompactions) {
      level1Candidate = {
        reason: "mid_turn_compactions",
        signature: this.lastFailureSignature
      }
    } else if (this.decoderEosFallbacks >= this.level1DecoderEosFallbacks) {
      level1Candidate = {
        reason: "decoder_eos_fallback",
        signature: "decoder_eos_fallback"
      }
    } else if (this.decoderRetractions >= this.level1DecoderRetractions) {
      level1Candidate = {
        reason: "decoder_harness_retraction",
        signature: this.lastFailureSignature ?? "decoder_harness_retraction"
      }
    }

    const canFireNewLevel1 =
      level1Candidate !== undefined &&
      (!this.firedLevel1Reasons.has(level1Candidate.reason) || round - this.lastLevel1Round >= 2)

    // -------------------------------------------------------------------------
    // Level 2 — Bounded Advisor Diagnosis (`roundsSinceLastProgress >= 20` OR 2nd Level 1)
    // -------------------------------------------------------------------------
    const shouldTriggerLevel2 =
      !this.level2Fired &&
      (this.roundsSinceLastProgress >= this.level2RoundsSinceProgress ||
        (canFireNewLevel1 && this.level1Count >= 1))

    if (shouldTriggerLevel2) {
      this.level2Fired = true
      if (canFireNewLevel1 && level1Candidate) {
        this.level1Count += 1
        this.lastLevel1Round = round
        this.firedLevel1Reasons.add(level1Candidate.reason)
        this.quarantineFailureTarget(level1Candidate.reason, level1Candidate.signature)
      }
      const l2Reason: StallWatchdogTriggerReason =
        this.roundsSinceLastProgress >= this.level2RoundsSinceProgress
          ? "rounds_without_progress"
          : "repeated_level1_escalation"
      const advisorInput: StallWatchdogAdvisorInput = {
        userGoal: options.userGoal,
        round: round + 1,
        reason: l2Reason,
        ledger: [...this.recentLedger],
        modifiedFiles: [...this.modifiedFiles]
      }
      const plan = await this.resolveAdvisorPlan(advisorInput, options)
      const injectedBlock = [
        `<stall_watchdog_intervention level="2" reason="${l2Reason}">`,
        `Advisor diagnosis after ${round + 1} rounds (${this.roundsSinceLastProgress} rounds without file edit or newly passing check):`,
        plan,
        `</stall_watchdog_intervention>`
      ].join("\n")
      const statusSummary = `Stall watchdog advisor intervened (Level 2: ${l2Reason.replaceAll("_", " ")})`
      return {
        action: "inject",
        level: 2,
        reason: l2Reason,
        ...(this.lastFailureSignature !== undefined ? { signature: this.lastFailureSignature } : {}),
        injectedBlock,
        statusSummary,
        transcriptEvents: [
          {
            level: 2,
            reason: l2Reason,
            round: round + 1,
            ...(this.lastFailureSignature !== undefined
              ? { signature: this.lastFailureSignature }
              : {}),
            summary: statusSummary
          }
        ]
      }
    }

    // -------------------------------------------------------------------------
    // Level 1 — Strategy Pivot Injection
    // -------------------------------------------------------------------------
    if (canFireNewLevel1 && level1Candidate) {
      this.level1Count += 1
      this.lastLevel1Round = round
      this.firedLevel1Reasons.add(level1Candidate.reason)
      this.quarantineFailureTarget(level1Candidate.reason, level1Candidate.signature)

      const injectedBlock = this.formatLevel1Intervention(level1Candidate.reason, level1Candidate.signature)
      const statusSummary = `Stall watchdog pivot (Level 1: ${level1Candidate.reason.replaceAll("_", " ")})`
      return {
        action: "inject",
        level: 1,
        reason: level1Candidate.reason,
        ...(level1Candidate.signature !== undefined ? { signature: level1Candidate.signature } : {}),
        injectedBlock,
        statusSummary,
        transcriptEvents: [
          {
            level: 1,
            reason: level1Candidate.reason,
            round: round + 1,
            ...(level1Candidate.signature !== undefined
              ? { signature: level1Candidate.signature }
              : {}),
            summary: statusSummary
          }
        ]
      }
    }

    return { action: "none" }
  }

  private quarantineFailureTarget(
    reason: StallWatchdogTriggerReason,
    signature: string | undefined
  ): void {
    if (!signature) return
    if (reason === "repeated_timeout_target") {
      this.quarantinedTimeoutTargets.add(signature)
    } else if (reason === "consecutive_tool_errors" || reason === "consecutive_dedup_blocks") {
      this.quarantinedSignatures.add(signature)
    }
  }

  private async resolveAdvisorPlan(
    advisorInput: StallWatchdogAdvisorInput,
    options: {
      readonly mode: ExecutionMode
      readonly activeEndpoint: ChatEndpoint
      readonly cloudAuth?: OpenAgentsStoredAuth | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
      readonly env?: Readonly<Record<string, string | undefined>> | undefined
    }
  ): Promise<string> {
    if (this.advisorCaller) {
      const custom = await this.advisorCaller(advisorInput)
      if (custom && custom.trim().length > 0) return custom.trim()
    }

    if (
      this.enableCloudAdvisor &&
      cloudCapabilities.cloudEnabled &&
      options.mode !== "local" &&
      options.cloudAuth?.accessToken
    ) {
      const cloudEndpoint = buildOpenAgentsCloudEndpoint(
        options.cloudAuth,
        OPENAGENTS_CARBON_MODEL_ID,
        options.env
      )
      const cloudPlan = await requestCloudAdvisorPlan({
        endpoint: cloudEndpoint,
        input: advisorInput,
        timeoutMs: this.advisorTimeoutMs,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      })
      if (cloudPlan) return cloudPlan
    } else if (!cloudCapabilities.cloudEnabled || options.mode === "local") {
      // Verify local loopback invariant even though default `--local` advisor is zero-network self-critique
      assertLocalPsionicEndpointUrl(options.activeEndpoint.baseUrl, {
        context: "stallWatchdog",
        enforceLocalOnly: true
      })
    }

    return buildDeterministicLocalAdvisorPlan(advisorInput)
  }

  private formatLevel1Intervention(
    reason: StallWatchdogTriggerReason,
    signature: string | undefined
  ): string {
    const sigText = signature ? ` ('${signature.slice(0, 140)}')` : ""
    const detailLine =
      reason === "repeated_timeout_target"
        ? `Repeated command timeout detected (${this.repeatedTimeoutTarget}× on${sigText}). Do NOT re-run the hanging full suite or broad command — isolate a single targeted test file with a bounded OS timeout (e.g. 'timeout 30 pnpm vitest run <single-test-file>'), or inspect the hanging code path directly.`
        : reason === "consecutive_dedup_blocks"
          ? `Consecutive duplicate tool-call blocks (${this.consecutiveDedupBlocks}× on${sigText}). That exact call is quarantined until you edit a file — stop repeating already-executed calls and either apply the needed 'edit'/'write' now or synthesize from existing evidence.`
          : reason === "mid_turn_compactions"
            ? `Context compacted ${this.midTurnCompactions}× in this turn without finishing. Stop broad exploratory reads/suites and focus exclusively on the remaining edit or targeted verification check.`
            : reason === "decoder_eos_fallback"
              ? `Constrained decoder hit grammar EOS fallback (${this.decoderEosFallbacks}×) because all candidate tokens were masked. Emit a valid tool call matching the declared JSON schema or answer concisely in plain text without malformed tool arguments.`
              : reason === "decoder_harness_retraction"
                ? `In-Decoder Harness triggered Tier-2/3 loop/GDN retractions (${this.decoderRetractions}×, ${this.retractedTokens} retracted tokens${this.lastFailureDetail ? `: ${this.lastFailureDetail}` : ""}). Stop repetitive reasoning or output loops and execute the next concrete edit or targeted check immediately.`
                : `Consecutive tool failures (${this.consecutiveToolErrors}×${sigText}${this.lastFailureDetail ? `: ${this.lastFailureDetail}` : ""}). That exact failing command is quarantined until a file edit occurs — (a) narrow scope to a single targeted test/file, (b) inspect the root cause before retrying, or (c) report a concise blocker.`

    return [
      `<stall_watchdog_intervention level="1" reason="${reason}">`,
      detailLine,
      `</stall_watchdog_intervention>`
    ].join("\n")
  }

  private formatLevel3CheckpointReport(
    roundNumber: number,
    reason: StallWatchdogTriggerReason
  ): string {
    const reasonLabel =
      reason === "consecutive_dedup_blocks"
        ? `${this.consecutiveDedupBlocks} consecutive duplicate tool-call blocks`
        : reason === "mid_turn_compactions"
          ? `${this.midTurnCompactions} mid-turn compactions`
          : reason === "decoder_eos_fallback"
            ? `${this.decoderEosFallbacks} grammar EOS fallbacks`
            : reason === "decoder_harness_retraction"
              ? `${this.decoderRetractions} in-decoder Tier-2/3 retractions (${this.retractedTokens} tokens)`
              : `${roundNumber - this.roundBudgetStart} rounds without user steering`

    const succeeded =
      this.succeededActions.length > 0
        ? this.succeededActions.map((s) => `- \`${s}\``).join("\n")
        : "- None recorded in this turn"
    const files =
      this.modifiedFiles.size > 0
        ? [...this.modifiedFiles].map((f) => `- \`${f}\``).join("\n")
        : "- None (workspace unmodified in this turn)"
    const failingLine = this.lastFailureSignature
      ? `\`${this.lastFailureSignature.slice(0, 160)}\`${this.lastFailureDetail ? ` — ${this.lastFailureDetail}` : ""}`
      : "No single failing command recorded (budget ceiling reached)"
    const budgetLabel = Number.isFinite(this.level3MaxUnsteeredRounds)
      ? `another ${this.level3MaxUnsteeredRounds}-round budget`
      : "a fresh watchdog budget"
    const nextStep =
      reason === "consecutive_dedup_blocks"
        ? "Provide a specific constraint or target file, or run `/continue` to resume with a fresh watchdog budget."
        : reason === "mid_turn_compactions"
          ? "Break the remaining work into a focused follow-up prompt (or run `/continue` to proceed on the narrowed scope)."
          : `Review the checkpoint above and reply with steering guidance or \`/continue\` to grant ${budgetLabel}.`

    return [
      `### Watchdog Checkpoint — Turn Paused (${reasonLabel})`,
      "",
      "**Succeeded actions**",
      succeeded,
      "",
      "**Modified files**",
      files,
      "",
      "**Last failing / blocked step**",
      `- ${failingLine}`,
      "",
      "**Recommended next step**",
      `- ${nextStep}`
    ].join("\n")
  }
}
