/**
 * Live Analysis Mode — Hybrid Deterministic Turn Auditor + Smart-Model Deep Critique Engine.
 *
 * Layer 1 (Instant, $0.00, < 5 ms): runs automatically after every completed turn inspecting
 *   live turn telemetry + session JSONL (`round_usage`, `tool_call`, `zeratul_trace`,
 *   `assistant_turn`, `compaction`) for latency, KV cache, tool-call, prose-leak, and Zeratul
 *   S1/S2 anomalies.
 * Layer 2 (Deep Critique, strictly via `#capabilities/cloud` OpenAgents API gateway ONLY,
 *   published vendor GA list pricing ONLY): calls `google/gemini-4-neon` (default) or
 *   `google/gemini-4-carbon` to produce structured root cause, suspected files, concrete fix
 *   prompt, and redacted GitHub issue draft.
 *
 * Purity & Thin-Core:
 *   - Zero `Effect.run*` escapes (all async/effectful operations return `Effect.Effect`).
 *   - Zero hardcoded cloud hostnames (routes strictly via `cloudCapabilities.buildOpenAgentsCloudEndpoint`
 *     so `local-psionic` bundle stays 100% cloud-free).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import type { EventFeedShape } from "@openagentsinc/agent/server/eventFeed.ts"
import {
  ZERATUL_FUCKED_RUN_SCHEMA_ID,
  ZERATUL_GOLDEN_TRACE_SCHEMA_ID,
  computeLocalToolP95Ms,
  evaluateZeratulTrajectoryContract,
  normalizeFailureBucket,
  type FuckedRunReceiptV1,
  type GoldenTraceEntryV1,
  type ZeratulFailureBucket,
  type ZeratulHardNegativeActionTupleV1,
  type ZeratulTrajectoryContractReportV1,
  type ZeratulVerifyLabel
} from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import {
  ChatTurnEvent,
  requestNonStreamingChatTurnAsync,
  type ChatEndpoint
} from "../chat/provider.ts"

export const ANALYSIS_MODEL_NEON = "google/gemini-4-neon" as const
export const ANALYSIS_MODEL_CARBON = "google/gemini-4-carbon" as const

export type AnalysisModelId = typeof ANALYSIS_MODEL_NEON | typeof ANALYSIS_MODEL_CARBON
export type AnalysisSeverity = "ok" | "warn" | "critical"
export type AnalysisCritiqueStatus = "idle" | "running" | "ready" | "error"

/**
 * Published Google AI Studio GA On-Demand list rates (USD per 1M tokens).
 * NEVER substitute discounted wholesale/subscription rates.
 */
export const ANALYSIS_GA_LIST_RATES_PER_MILLION: Readonly<
  Record<
    AnalysisModelId,
    {
      readonly inputUsd: number
      readonly cachedInputUsd: number
      readonly outputUsd: number
    }
  >
> = Object.freeze({
  [ANALYSIS_MODEL_NEON]: { inputUsd: 3.0, cachedInputUsd: 0.15, outputUsd: 15.0 },
  [ANALYSIS_MODEL_CARBON]: { inputUsd: 4.0, cachedInputUsd: 0.2, outputUsd: 20.0 }
})

export interface AnalysisConfigV1 {
  readonly enabled: boolean
  readonly model: AnalysisModelId
  readonly autoOnAnomaly: boolean
}

export interface AnalysisFindingV1 {
  readonly id: string
  readonly code: string
  readonly severity: "warn" | "critical"
  readonly title: string
  readonly detail: string
}

export interface AnalysisMetricsV1 {
  readonly ttftMs: number
  readonly totalMs: number
  readonly decodeTokPerSec: number
  readonly cacheHitPct: number
  readonly midTurnCompacts: number
  readonly rounds: number
  readonly toolCalls: number
  readonly toolErrors: number
  readonly duplicateToolCalls: number
  readonly s1LatencyMs: number
  readonly s2Escalations: number
  readonly gaCostUsd: number
  readonly actionZone: string
  readonly lockedTool: string
  readonly model: string
}

export interface AnalysisCritiqueV1 {
  readonly summary: string
  readonly rootCause: string
  readonly bucket: ZeratulFailureBucket
  readonly hardNegativeActionTuple?: ZeratulHardNegativeActionTupleV1 | null | undefined
  readonly suspectedFiles: ReadonlyArray<string>
  readonly fixPrompt: string
  readonly issueTitle: string
  readonly issueBody: string
  readonly gaCostUsd: number
  readonly generatedAt: string
}

export interface AnalysisReportV1 {
  readonly sessionId: string
  readonly turnNumber: number
  readonly severity: AnalysisSeverity
  readonly score: number
  readonly contract: ZeratulTrajectoryContractReportV1
  readonly bucket?: ZeratulFailureBucket | undefined
  readonly metrics: AnalysisMetricsV1
  readonly findings: ReadonlyArray<AnalysisFindingV1>
  readonly critiqueStatus: AnalysisCritiqueStatus
  readonly critiqueModel: AnalysisModelId
  readonly critiqueError?: string | undefined
  readonly critique?: AnalysisCritiqueV1 | undefined
  readonly config: AnalysisConfigV1
  readonly lastFixSessionId?: string | undefined
  readonly lastIssueNumber?: number | undefined
  readonly lastIssueUrl?: string | undefined
  readonly lastGoldenEntryId?: string | undefined
  readonly lastFuckedReceiptId?: string | undefined
  readonly updatedAt: string
}

export interface AnalysisObservedToolCall {
  readonly id?: string | undefined
  readonly name: string
  readonly rawArgs: string
  readonly ok: boolean
  readonly preview: string
  readonly durationMs: number
  readonly deduped?: boolean | undefined
}

export interface AnalysisObservedRoundUsage {
  readonly round: number
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  readonly cacheHitPct: number
  readonly model?: string | undefined
  readonly provider?: string | undefined
}

export interface AnalysisObservedZeratulTrace {
  readonly actionZone?: string | undefined
  readonly lockedTool?: string | undefined
  readonly s1LatencyMs?: number | undefined
  readonly escalatedToS2?: boolean | undefined
  readonly s2GaCostUsd?: number | undefined
  readonly wmPeakTokens?: number | undefined
  readonly verifyLabel?: ZeratulVerifyLabel | undefined
  readonly falseAnswerStop?: boolean | undefined
  readonly wrongToolLock?: boolean | undefined
}

export interface AnalysisTurnSnapshotInput {
  readonly sessionId: string
  readonly turnNumber: number
  readonly prompt: string
  readonly assistantText: string
  readonly aborted?: boolean | undefined
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly cwd?: string | undefined
  readonly ttftMs?: number | undefined
  readonly totalMs?: number | undefined
  readonly outputTokens?: number | undefined
  readonly inputTokens?: number | undefined
  readonly cachedInputTokens?: number | undefined
  readonly rounds?: number | undefined
  readonly midTurnCompacts?: number | undefined
  readonly s2Escalations?: number | undefined
  readonly gaCostUsd?: number | undefined
  readonly toolCalls?: ReadonlyArray<AnalysisObservedToolCall> | undefined
  readonly roundUsages?: ReadonlyArray<AnalysisObservedRoundUsage> | undefined
  readonly zeratulTraces?: ReadonlyArray<AnalysisObservedZeratulTrace> | undefined
  readonly transcriptPath?: string | undefined
}

export function normalizeAnalysisModelId(raw: unknown, fallback: AnalysisModelId = ANALYSIS_MODEL_NEON): AnalysisModelId {
  if (typeof raw !== "string") return fallback
  const lower = raw.trim().toLowerCase()
  if (
    lower === ANALYSIS_MODEL_CARBON ||
    lower === "carbon" ||
    lower === "openagents/carbon" ||
    lower.includes("gemini-4-carbon")
  ) {
    return ANALYSIS_MODEL_CARBON
  }
  if (
    lower === ANALYSIS_MODEL_NEON ||
    lower === "neon" ||
    lower === "openagents/neon" ||
    lower.includes("gemini-4-neon")
  ) {
    return ANALYSIS_MODEL_NEON
  }
  return fallback
}

export function computeGeminiGaListCostUsd(
  model: AnalysisModelId,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number {
  const rates = ANALYSIS_GA_LIST_RATES_PER_MILLION[model]
  const safeIn = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0)
  const safeCached = Math.max(0, Math.min(safeIn, Number.isFinite(cachedInputTokens) ? cachedInputTokens : 0))
  const uncachedIn = Math.max(0, safeIn - safeCached)
  const safeOut = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0)
  const usd =
    (uncachedIn / 1_000_000) * rates.inputUsd +
    (safeCached / 1_000_000) * rates.cachedInputUsd +
    (safeOut / 1_000_000) * rates.outputUsd
  return Number(usd.toFixed(6))
}

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
  [/(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED_TOKEN]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g, "$1[REDACTED_TOKEN]"],
  [/\b(?:oa|oak)_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_OA_KEY]"],
  [/\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g, "[REDACTED_API_KEY]"],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED_GOOGLE_KEY]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED_GH_TOKEN]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GH_PAT]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, "[REDACTED_SLACK_TOKEN]"],
  [/\bglpat-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_GITLAB_TOKEN]"],
  [/\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_JWT]"],
  [
    /\b([A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|REFRESH_TOKEN|SECRET|PASSWORD|PRIVATE_KEY|AUTH_TOKEN)\s*[:=]\s*["']?)([^\s"',;]{8,})(["']?)/g,
    "$1[REDACTED]$3"
  ]
]

export function redactAnalysisText(raw: string): string {
  let out = raw
  for (const [re, repl] of SECRET_PATTERNS) {
    out = out.replace(re, repl)
  }
  return out
}

const PROSE_TOOL_LEAK_RE =
  /(?:\*\*Tool\s+Call\s*:|<invoke\b|<tool_call\b|<function=[A-Za-z0-9_.-]+|<\/tool_call>)/i

const REFUSAL_BOILERPLATE_RE =
  /^\s*(?:i(?:'m|\s+am)\s+sorry,?\s+(?:but\s+)?i\s+(?:can(?:'t|not)|am\s+unable\s+to)|as\s+an\s+ai(?:\s+language\s+model)?,?\s+i\s+(?:can(?:'t|not)|do\s+not))/i

const SCHEMA_OR_UNKNOWN_TOOL_RE =
  /(?:unknown\s+tool|tool\s+not\s+found|invalid\s+(?:tool\s+)?arguments|schema\s+validation|validation\s+failed|missing\s+required\s+(?:field|parameter|argument))/i

function normalizeToolArgKey(rawArgs: string): string {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return ""
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const sorted: Record<string, unknown> = {}
      for (const k of Object.keys(parsed as Record<string, unknown>).sort()) {
        sorted[k] = (parsed as Record<string, unknown>)[k]
      }
      return JSON.stringify(sorted)
    }
    return JSON.stringify(parsed)
  } catch {
    return trimmed.replace(/\s+/g, " ")
  }
}

export interface ParsedTranscriptTurnSupplement {
  readonly turnNumber: number
  readonly prompt?: string | undefined
  readonly assistantText?: string | undefined
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly ttftMs?: number | undefined
  readonly totalMs?: number | undefined
  readonly outputTokens?: number | undefined
  readonly inputTokens?: number | undefined
  readonly cachedInputTokens?: number | undefined
  readonly rounds?: number | undefined
  readonly midTurnCompacts: number
  readonly toolCalls: ReadonlyArray<AnalysisObservedToolCall>
  readonly roundUsages: ReadonlyArray<AnalysisObservedRoundUsage>
  readonly zeratulTraces: ReadonlyArray<AnalysisObservedZeratulTrace>
}

export function readLatestTurnFromTranscriptJsonl(
  transcriptPath: string | undefined,
  targetTurn?: number | undefined
): ParsedTranscriptTurnSupplement | undefined {
  if (!transcriptPath || transcriptPath.trim().length === 0) return undefined
  let raw: string
  try {
    if (!fs.existsSync(transcriptPath)) return undefined
    const stat = fs.statSync(transcriptPath)
    // Bound read to last 512 KiB so analysis always stays < 5 ms even on huge sessions
    const maxBytes = 512 * 1024
    if (stat.size <= maxBytes) {
      raw = fs.readFileSync(transcriptPath, "utf8")
    } else {
      const fd = fs.openSync(transcriptPath, "r")
      try {
        const buf = Buffer.alloc(maxBytes)
        fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes)
        const s = buf.toString("utf8")
        const firstNl = s.indexOf("\n")
        raw = firstNl >= 0 ? s.slice(firstNl + 1) : s
      } finally {
        fs.closeSync(fd)
      }
    }
  } catch {
    return undefined
  }

  const records: Array<Record<string, unknown>> = []
  let maxTurn = 0
  for (const line of raw.split("\n")) {
    const t = line.trim()
    if (!t.startsWith("{")) continue
    try {
      const rec = JSON.parse(t) as Record<string, unknown>
      records.push(rec)
      if (typeof rec["turn"] === "number" && rec["turn"] > maxTurn) {
        maxTurn = rec["turn"]
      }
    } catch {
      // ignore truncated line
    }
  }
  const turn = targetTurn && targetTurn > 0 ? targetTurn : maxTurn
  if (turn <= 0) return undefined

  let prompt: string | undefined
  let assistantText: string | undefined
  let model: string | undefined
  let provider: string | undefined
  let ttftMs: number | undefined
  let totalMs: number | undefined
  let outputTokens: number | undefined
  let inputTokens: number | undefined
  let cachedInputTokens: number | undefined
  let rounds: number | undefined
  let midTurnCompacts = 0
  const toolCalls: Array<AnalysisObservedToolCall> = []
  const roundUsages: Array<AnalysisObservedRoundUsage> = []
  const zeratulTraces: Array<AnalysisObservedZeratulTrace> = []

  for (const rec of records) {
    const kind = rec["type"]
    if (kind === "session_start") {
      if (typeof rec["model"] === "string") model = rec["model"]
      if (typeof rec["provider"] === "string") provider = rec["provider"]
      continue
    }
    if (kind === "compaction") {
      if (rec["afterTurn"] === turn || rec["afterTurn"] === turn - 1) {
        midTurnCompacts += 1
      }
      continue
    }
    if (rec["turn"] !== turn) continue
    if (kind === "user_prompt" && typeof rec["prompt"] === "string") {
      prompt = rec["prompt"]
    } else if (kind === "tool_call" && typeof rec["name"] === "string") {
      toolCalls.push({
        id: typeof rec["id"] === "string" ? rec["id"] : undefined,
        name: rec["name"],
        rawArgs: typeof rec["arguments"] === "string" ? rec["arguments"] : "",
        ok: rec["ok"] !== false,
        preview: typeof rec["preview"] === "string" ? rec["preview"] : "",
        durationMs: typeof rec["durationMs"] === "number" ? rec["durationMs"] : 0,
        deduped: rec["deduped"] === true
      })
    } else if (kind === "round_usage") {
      roundUsages.push({
        round: typeof rec["round"] === "number" ? rec["round"] : roundUsages.length + 1,
        inputTokens: typeof rec["inputTokens"] === "number" ? rec["inputTokens"] : 0,
        cachedInputTokens: typeof rec["cachedInputTokens"] === "number" ? rec["cachedInputTokens"] : 0,
        outputTokens: typeof rec["outputTokens"] === "number" ? rec["outputTokens"] : 0,
        cacheHitPct: typeof rec["cacheHitPct"] === "number" ? rec["cacheHitPct"] : 0,
        model: typeof rec["model"] === "string" ? rec["model"] : undefined,
        provider: typeof rec["provider"] === "string" ? rec["provider"] : undefined
      })
      if (typeof rec["model"] === "string") model = rec["model"]
      if (typeof rec["provider"] === "string") provider = rec["provider"]
    } else if (kind === "zeratul_trace" && rec["frame"] && typeof rec["frame"] === "object") {
      const f = rec["frame"] as Record<string, unknown>
      const s1Lat =
        typeof f["s1LatencyMs"] === "number"
          ? f["s1LatencyMs"]
          : typeof f["latencyMs"] === "number"
            ? f["latencyMs"]
            : undefined
      const rawVerify = typeof f["verifyLabel"] === "string" ? f["verifyLabel"].toUpperCase() : undefined
      const verifyLabel: ZeratulVerifyLabel | undefined =
        rawVerify === "VERIFIED" || rawVerify === "OFFLINE" || rawVerify === "FAILED" || rawVerify === "UNVERIFIED"
          ? rawVerify
          : undefined
      zeratulTraces.push({
        actionZone: typeof f["actionZone"] === "string" ? f["actionZone"] : undefined,
        lockedTool: typeof f["lockedTool"] === "string" ? f["lockedTool"] : undefined,
        s1LatencyMs: s1Lat,
        escalatedToS2: f["escalatedToS2"] === true || f["escalated"] === true,
        s2GaCostUsd: typeof f["gaListCostUsd"] === "number" ? f["gaListCostUsd"] : undefined,
        wmPeakTokens: typeof f["wmPeakTokens"] === "number" ? f["wmPeakTokens"] : undefined,
        verifyLabel,
        falseAnswerStop: f["falseAnswerStop"] === true,
        wrongToolLock: f["wrongToolLock"] === true
      })
    } else if (kind === "assistant_turn") {
      if (typeof rec["text"] === "string") assistantText = rec["text"]
      if (typeof rec["rounds"] === "number") rounds = rec["rounds"]
      const m = rec["metrics"] as Record<string, unknown> | undefined
      if (m && typeof m === "object") {
        if (typeof m["firstTokenMs"] === "number") ttftMs = m["firstTokenMs"]
        if (typeof m["durationMs"] === "number") totalMs = m["durationMs"]
        if (typeof m["totalMs"] === "number" && totalMs === undefined) totalMs = m["totalMs"]
      }
      const u = rec["usage"] as Record<string, unknown> | undefined
      if (u && typeof u === "object") {
        if (typeof u["inputTokens"] === "number") inputTokens = u["inputTokens"]
        if (typeof u["cachedInputTokens"] === "number") cachedInputTokens = u["cachedInputTokens"]
        if (typeof u["outputTokens"] === "number") outputTokens = u["outputTokens"]
      }
    }
  }

  return {
    turnNumber: turn,
    prompt,
    assistantText,
    model,
    provider,
    ttftMs,
    totalMs,
    outputTokens,
    inputTokens,
    cachedInputTokens,
    rounds,
    midTurnCompacts,
    toolCalls,
    roundUsages,
    zeratulTraces
  }
}

/**
 * Pure Layer 1 deterministic turn auditor (`$0.00`, `< 5 ms`).
 */
export function analyzeSessionTurn(
  input: AnalysisTurnSnapshotInput,
  config: AnalysisConfigV1
): AnalysisReportV1 {
  const supplement = input.transcriptPath
    ? readLatestTurnFromTranscriptJsonl(input.transcriptPath, input.turnNumber > 0 ? input.turnNumber : undefined)
    : undefined

  const turnNumber = input.turnNumber > 0 ? input.turnNumber : (supplement?.turnNumber ?? 0)
  const prompt = input.prompt.length > 0 ? input.prompt : (supplement?.prompt ?? "")
  const assistantText = input.assistantText.length > 0 ? input.assistantText : (supplement?.assistantText ?? "")
  const model = input.model ?? supplement?.model ?? "psionic/zeratul"
  const toolCalls =
    input.toolCalls && input.toolCalls.length > 0 ? input.toolCalls : (supplement?.toolCalls ?? [])
  const roundUsages =
    input.roundUsages && input.roundUsages.length > 0 ? input.roundUsages : (supplement?.roundUsages ?? [])
  const zeratulTraces =
    input.zeratulTraces && input.zeratulTraces.length > 0
      ? input.zeratulTraces
      : (supplement?.zeratulTraces ?? [])

  const ttftMs = Math.max(0, Math.round(input.ttftMs ?? supplement?.ttftMs ?? 0))
  const totalMs = Math.max(0, Math.round(input.totalMs ?? supplement?.totalMs ?? 0))
  const midTurnCompacts = Math.max(0, (input.midTurnCompacts ?? 0) + (supplement?.midTurnCompacts ?? 0))
  const rounds = Math.max(
    input.rounds ?? 0,
    supplement?.rounds ?? 0,
    roundUsages.length,
    toolCalls.length > 0 ? 1 : 0
  )

  let sumIn = input.inputTokens ?? supplement?.inputTokens ?? 0
  let sumCached = input.cachedInputTokens ?? supplement?.cachedInputTokens ?? 0
  let sumOut = input.outputTokens ?? supplement?.outputTokens ?? 0
  if (roundUsages.length > 0) {
    sumIn = roundUsages.reduce((acc, r) => acc + Math.max(0, r.inputTokens), 0)
    sumCached = roundUsages.reduce((acc, r) => acc + Math.max(0, r.cachedInputTokens), 0)
    sumOut = roundUsages.reduce((acc, r) => acc + Math.max(0, r.outputTokens), 0)
  }

  let cacheHitPct = 100
  if (roundUsages.length >= 2) {
    // Follow-up rounds (round >= 2) measure real KV prefix reuse
    const later = roundUsages.slice(1)
    const laterIn = later.reduce((acc, r) => acc + Math.max(0, r.inputTokens), 0)
    const laterCached = later.reduce((acc, r) => acc + Math.max(0, r.cachedInputTokens), 0)
    if (laterIn > 0) {
      cacheHitPct = Math.round((laterCached / laterIn) * 1000) / 10
    } else {
      const avg = later.reduce((acc, r) => acc + r.cacheHitPct, 0) / later.length
      cacheHitPct = Math.round(avg * 10) / 10
    }
  } else if (sumIn > 0 && sumCached > 0) {
    cacheHitPct = Math.round((sumCached / sumIn) * 1000) / 10
  } else if (roundUsages.length === 1) {
    cacheHitPct = Math.round(roundUsages[0]!.cacheHitPct * 10) / 10
  } else if (rounds <= 1 && sumIn === 0) {
    cacheHitPct = 0
  }

  const decodeWindowMs = Math.max(1, totalMs > ttftMs ? totalMs - ttftMs : totalMs)
  const decodeTokPerSec =
    sumOut > 0 && totalMs > 0 ? Math.round((sumOut / (decodeWindowMs / 1000)) * 10) / 10 : 0

  // Tool call anomalies
  const seenToolKeys = new Map<string, number>()
  let duplicateToolCalls = 0
  let blockedDuplicateCalls = 0
  let unblockedDuplicateCalls = 0
  let toolErrors = 0
  let maxConsecutiveErrors = 0
  let curConsecutiveErrors = 0
  let unknownOrSchemaErrorCount = 0
  let maxToolDurationMs = 0
  let stalledToolName = ""
  let hasWorkspaceMutations = false

  for (const tc of toolCalls) {
    const toolNorm = tc.name.trim().toLowerCase()
    if (
      toolNorm === "edit" ||
      toolNorm === "write" ||
      toolNorm === "patch" ||
      toolNorm === "apply_patch" ||
      toolNorm === "write_file" ||
      toolNorm === "edit_file"
    ) {
      hasWorkspaceMutations = true
    }
    const key = `${toolNorm}::${normalizeToolArgKey(tc.rawArgs)}`
    const prev = seenToolKeys.get(key) ?? 0
    if (tc.deduped === true) {
      duplicateToolCalls += 1
      blockedDuplicateCalls += 1
    } else if (prev > 0) {
      duplicateToolCalls += 1
      unblockedDuplicateCalls += 1
    }
    seenToolKeys.set(key, prev + 1)

    if (!tc.ok) {
      toolErrors += 1
      curConsecutiveErrors += 1
      if (curConsecutiveErrors > maxConsecutiveErrors) {
        maxConsecutiveErrors = curConsecutiveErrors
      }
      if (SCHEMA_OR_UNKNOWN_TOOL_RE.test(tc.preview)) {
        unknownOrSchemaErrorCount += 1
      }
    } else {
      curConsecutiveErrors = 0
    }

    if (tc.durationMs > maxToolDurationMs) {
      maxToolDurationMs = tc.durationMs
      stalledToolName = tc.name
    }
  }

  // Zeratul S1/S2 trace telemetry
  let actionZone = "none"
  let lockedTool = ""
  let s1LatencyMs = 0
  let totalS1LatencyMs = 0
  let s2Escalations = input.s2Escalations ?? 0
  let traceCostUsd = 0
  let traceWmPeakTokens = 0
  let zone12TraceCount = 0
  let verifyLabel: ZeratulVerifyLabel = "OFFLINE"
  let falseAnswerStops = 0
  let wrongToolLocks = 0
  for (const tr of zeratulTraces) {
    if (tr.actionZone && tr.actionZone.trim().length > 0) {
      actionZone = tr.actionZone.trim()
      const zl = actionZone.toLowerCase()
      if (
        zl === "zone1" ||
        zl === "zone2" ||
        zl === "zone_1" ||
        zl === "zone_2" ||
        zl === "read_only" ||
        zl === "edit_patch" ||
        zl === "locked" ||
        zl === "auto" ||
        (tr.lockedTool && tr.lockedTool.trim().length > 0)
      ) {
        zone12TraceCount += 1
      }
    } else if (tr.lockedTool && tr.lockedTool.trim().length > 0) {
      zone12TraceCount += 1
    }
    if (tr.lockedTool && tr.lockedTool.trim().length > 0) lockedTool = tr.lockedTool.trim()
    if (typeof tr.s1LatencyMs === "number") {
      if (tr.s1LatencyMs > s1LatencyMs) s1LatencyMs = Math.round(tr.s1LatencyMs)
      if (tr.s1LatencyMs > 0) totalS1LatencyMs += tr.s1LatencyMs
    }
    if (tr.escalatedToS2) s2Escalations += 1
    if (typeof tr.s2GaCostUsd === "number" && Number.isFinite(tr.s2GaCostUsd)) {
      traceCostUsd += tr.s2GaCostUsd
    }
    if (typeof tr.wmPeakTokens === "number" && tr.wmPeakTokens > traceWmPeakTokens) {
      traceWmPeakTokens = tr.wmPeakTokens
    }
    if (tr.verifyLabel) verifyLabel = tr.verifyLabel
    if (tr.falseAnswerStop) falseAnswerStops += 1
    if (tr.wrongToolLock) wrongToolLocks += 1
  }

  let gaCostUsd = Math.max(input.gaCostUsd ?? 0, traceCostUsd)
  if (gaCostUsd === 0 && (sumIn > 0 || sumOut > 0)) {
    const lowModel = model.toLowerCase()
    if (lowModel.includes("gemini-4-carbon") || lowModel === "openagents/carbon") {
      gaCostUsd = computeGeminiGaListCostUsd(ANALYSIS_MODEL_CARBON, sumIn, sumCached, sumOut)
    } else if (lowModel.includes("gemini-4-neon") || lowModel === "openagents/neon") {
      gaCostUsd = computeGeminiGaListCostUsd(ANALYSIS_MODEL_NEON, sumIn, sumCached, sumOut)
    }
  }
  gaCostUsd = Number(gaCostUsd.toFixed(6))

  const findings: Array<AnalysisFindingV1> = []
  const pushFinding = (code: string, severity: "warn" | "critical", title: string, detail: string): void => {
    findings.push({
      id: `${code}_${findings.length + 1}`,
      code,
      severity,
      title,
      detail
    })
  }

  if (ttftMs >= 20_000) {
    pushFinding("slow_ttft", "critical", `Slow TTFT (${(ttftMs / 1000).toFixed(1)}s)`, `Time to first token reached ${ttftMs} ms (critical >= 20s).`)
  } else if (ttftMs >= 8_000) {
    pushFinding("slow_ttft", "warn", `High TTFT (${(ttftMs / 1000).toFixed(1)}s)`, `Time to first token reached ${ttftMs} ms (warn >= 8s).`)
  }

  if (totalMs >= 180_000) {
    pushFinding("slow_turn", "critical", `Turn stalled (${(totalMs / 1000).toFixed(0)}s)`, `Total turn elapsed ${totalMs} ms.`)
  } else if (totalMs >= 60_000) {
    pushFinding("slow_turn", "warn", `Long turn (${(totalMs / 1000).toFixed(0)}s)`, `Total turn elapsed ${totalMs} ms.`)
  }

  if (sumOut >= 40 && decodeTokPerSec > 0 && decodeTokPerSec < 8) {
    pushFinding("slow_decode", "warn", `Slow decode (${decodeTokPerSec} tok/s)`, `Output decode rate fell below 8 tok/s over ${sumOut} tokens.`)
  }

  if (rounds >= 2 && cacheHitPct < 20) {
    pushFinding("low_kv_cache", "critical", `KV cache miss (${cacheHitPct.toFixed(0)}%)`, `Multi-round KV prefix reuse dropped to ${cacheHitPct.toFixed(1)}% across ${rounds} rounds.`)
  } else if (rounds >= 2 && cacheHitPct < 50) {
    pushFinding("low_kv_cache", "warn", `Low KV cache (${cacheHitPct.toFixed(0)}%)`, `Multi-round KV prefix reuse was ${cacheHitPct.toFixed(1)}% (< 50%).`)
  }

  if (midTurnCompacts >= 3) {
    pushFinding("mid_turn_compact", "critical", `${midTurnCompacts} mid-turn compacts`, `Repeated context compactions inside turn ${turnNumber}.`)
  } else if (midTurnCompacts >= 1) {
    pushFinding("mid_turn_compact", "warn", `${midTurnCompacts} mid-turn compact`, `Context compacted during turn ${turnNumber}, busting KV prefix.`)
  }

  if (duplicateToolCalls >= 3) {
    pushFinding("duplicate_tool_call", "critical", `${duplicateToolCalls} duplicate tool calls`, `Agent repeated identical tool invocations ${duplicateToolCalls} times.`)
  } else if (duplicateToolCalls >= 1) {
    pushFinding("duplicate_tool_call", "warn", `${duplicateToolCalls} duplicate tool call`, `Repeated identical tool invocation detected.`)
  }

  if (maxConsecutiveErrors >= 4) {
    pushFinding("consecutive_tool_errors", "critical", `${maxConsecutiveErrors} consecutive tool errors`, `Tool error streak hit ${maxConsecutiveErrors} without recovery.`)
  } else if (maxConsecutiveErrors >= 2) {
    pushFinding("consecutive_tool_errors", "warn", `${maxConsecutiveErrors} consecutive tool errors`, `${maxConsecutiveErrors} consecutive tool calls failed.`)
  }

  if (unknownOrSchemaErrorCount >= 1) {
    pushFinding("tool_schema_error", "warn", `Tool schema/unknown error`, `${unknownOrSchemaErrorCount} tool call(s) failed schema or unknown-tool validation.`)
  }

  if (maxToolDurationMs >= 90_000) {
    pushFinding("stalled_tool", "critical", `Stalled tool ${stalledToolName}`, `Tool '${stalledToolName}' took ${(maxToolDurationMs / 1000).toFixed(1)}s.`)
  } else if (maxToolDurationMs >= 30_000) {
    pushFinding("stalled_tool", "warn", `Slow tool ${stalledToolName}`, `Tool '${stalledToolName}' took ${(maxToolDurationMs / 1000).toFixed(1)}s.`)
  }

  if (PROSE_TOOL_LEAK_RE.test(assistantText)) {
    pushFinding("prose_tool_leak", "critical", "Prose-leaked tool call", "Assistant leaked raw tool markup (**Tool Call: / <invoke / <tool_call>) into user prose.")
  }

  if (!input.aborted && turnNumber > 0 && assistantText.trim().length === 0) {
    pushFinding("empty_reply", "critical", "Empty assistant reply", "Turn finished without producing any assistant text.")
  } else if (!input.aborted && prompt.trim().length >= 16 && REFUSAL_BOILERPLATE_RE.test(assistantText)) {
    pushFinding("refusal_reply", "warn", "Possible refusal reply", "Assistant response opened with generic refusal boilerplate.")
  }

  if (rounds >= 20 && prompt.trim().length <= 240) {
    pushFinding("runaway_rounds", "critical", `Runaway loop (${rounds} rounds)`, `Simple prompt consumed ${rounds} agent rounds.`)
  } else if (rounds >= 12 && prompt.trim().length <= 240) {
    pushFinding("runaway_rounds", "warn", `High rounds (${rounds})`, `Short prompt consumed ${rounds} rounds.`)
  }

  if (s1LatencyMs >= 400) {
    pushFinding("slow_s1", "warn", `Slow S1 gate (${s1LatencyMs}ms)`, `Zeratul S1 Zealot latency reached ${s1LatencyMs} ms.`)
  }

  if (s2Escalations >= 2) {
    pushFinding("s2_escalation_churn", "warn", `${s2Escalations} S2 escalations`, `Turn triggered ${s2Escalations} S2 cloud escalations.`)
  }

  if (gaCostUsd >= 1.0) {
    pushFinding("high_cost", "critical", `High turn cost ($${gaCostUsd.toFixed(2)})`, `Published vendor GA list cost reached $${gaCostUsd.toFixed(4)} in one turn.`)
  } else if (gaCostUsd >= 0.25) {
    pushFinding("high_cost", "warn", `Elevated cost ($${gaCostUsd.toFixed(2)})`, `Published vendor GA list cost reached $${gaCostUsd.toFixed(4)} in one turn.`)
  }

  let penalty = 0
  let severity: AnalysisSeverity = "ok"
  for (const f of findings) {
    if (f.severity === "critical") {
      penalty += 28
      severity = "critical"
    } else {
      penalty += 12
      if (severity === "ok") severity = "warn"
    }
  }
  const score = Math.max(0, Math.min(100, 100 - penalty))

  // Evaluate ZeratulTrajectoryContractV1 (6 Hard Gates + Physics-Ceiling scalar J(trace) ∈ [0, 100])
  const lowModel = model.toLowerCase()
  const contractMode =
    s2Escalations > 0 || lowModel.includes("gemini") || lowModel.includes("openagents/")
      ? ("escalated_s2" as const)
      : ("local_s1" as const)
  const roundMaxIn =
    roundUsages.length > 0
      ? roundUsages.reduce((mx, r) => Math.max(mx, Math.max(0, r.inputTokens)), 0)
      : sumIn
  const wmPeakTokens = Math.max(traceWmPeakTokens, roundMaxIn)
  const localToolP95Ms = computeLocalToolP95Ms(toolCalls)
  const zone12Coverage =
    zeratulTraces.length > 0
      ? zone12TraceCount / zeratulTraces.length
      : rounds >= 2
        ? 0
        : 1
  const contract = evaluateZeratulTrajectoryContract({
    mode: contractMode,
    wmPeakTokens,
    rawToolDumpBytes: 0,
    s1LatencyMs: totalS1LatencyMs > 0 ? totalS1LatencyMs : s1LatencyMs,
    localToolP95Ms,
    ttftMs,
    totalMs,
    rounds,
    cacheHitPct,
    midTurnCompacts,
    duplicateLoopRounds: unblockedDuplicateCalls,
    blockedDuplicateCalls,
    toolSchemaErrors: unknownOrSchemaErrorCount,
    toolErrors,
    proseToolLeaks: PROSE_TOOL_LEAK_RE.test(assistantText) ? 1 : 0,
    emptyReply: !input.aborted && turnNumber > 0 && assistantText.trim().length === 0,
    refusalBoilerplate:
      !input.aborted && prompt.trim().length >= 16 && REFUSAL_BOILERPLATE_RE.test(assistantText),
    falseAnswerStops,
    wrongToolLocks,
    verifyLabel,
    hasWorkspaceMutations,
    zone12Coverage,
    midWordSplits: 0,
    unstreamedS2Dump: false,
    stuckRunningState: false,
    missingCitedPaths: 0,
    gaCostUsd,
    taskBudgetUsd: contractMode === "local_s1" ? 0 : 1.0
  })

  return {
    sessionId: input.sessionId,
    turnNumber,
    severity,
    score,
    contract,
    bucket: contract.inferredBucket,
    metrics: {
      ttftMs,
      totalMs,
      decodeTokPerSec,
      cacheHitPct,
      midTurnCompacts,
      rounds,
      toolCalls: toolCalls.length,
      toolErrors,
      duplicateToolCalls,
      s1LatencyMs,
      s2Escalations,
      gaCostUsd,
      actionZone,
      lockedTool,
      model
    },
    findings,
    critiqueStatus: "idle",
    critiqueModel: config.model,
    config,
    updatedAt: new Date().toISOString()
  }
}

export function buildSanitizedTraceExcerpt(
  snapshot: AnalysisTurnSnapshotInput,
  report: AnalysisReportV1
): string {
  const lines: Array<string> = [
    `Session: ${snapshot.sessionId} | Turn: ${report.turnNumber} | Model: ${report.metrics.model}`,
    `Severity: ${report.severity} | Score: ${report.score}/100 | Contract: ${report.contract.gatesPassed}/6 gates (J=${report.contract.ceilingScore}/100, gap=${report.contract.ceilingGap})${report.contract.failedGates.length > 0 ? ` | Failed: ${report.contract.failedGates.join(", ")}` : ""}${report.bucket ? ` | Bucket: ${report.bucket}` : ""}`,
    `TTFT: ${report.metrics.ttftMs}ms | Total: ${report.metrics.totalMs}ms | KV Cache: ${report.metrics.cacheHitPct}% | Rounds: ${report.metrics.rounds} | Tools: ${report.metrics.toolCalls} (${report.metrics.toolErrors} err, ${report.metrics.duplicateToolCalls} dup) | S2 Esc: ${report.metrics.s2Escalations} | Zone: ${report.metrics.actionZone}${report.metrics.lockedTool ? ` (locked=${report.metrics.lockedTool})` : ""} | GA Cost: $${report.metrics.gaCostUsd.toFixed(4)}`,
    `Findings (${report.findings.length}):`,
    ...(report.findings.length > 0
      ? report.findings.map((f) => `  - [${f.severity}] ${f.code}: ${f.title} — ${f.detail}`)
      : ["  - none (clean turn)"]),
    "",
    `User Prompt:\n${snapshot.prompt.slice(0, 900)}`,
    "",
    `Assistant Reply Excerpt:\n${snapshot.assistantText.slice(0, 1400)}`
  ]
  const tcs = snapshot.toolCalls ?? []
  if (tcs.length > 0) {
    lines.push("", `Recent Tool Calls (${tcs.length} total, showing up to 8):`)
    for (const tc of tcs.slice(-8)) {
      lines.push(
        `  - ${tc.name} ok=${tc.ok} (${tc.durationMs}ms) args=${tc.rawArgs.slice(0, 160)} -> ${tc.preview.slice(0, 180)}`
      )
    }
  }
  return redactAnalysisText(lines.join("\n"))
}

function parseCritiqueJsonPayload(
  rawText: string,
  report: AnalysisReportV1,
  gaCostUsd: number
): AnalysisCritiqueV1 {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim()

  let parsed: Record<string, unknown> | undefined
  const firstBrace = cleaned.indexOf("{")
  const lastBrace = cleaned.lastIndexOf("}")
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const obj = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as unknown
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>
      }
    } catch {
      // fall back to structured text extraction
    }
  }

  const pickStr = (k: string, fallback: string, maxLen: number): string => {
    const v = parsed?.[k]
    if (typeof v === "string" && v.trim().length > 0) {
      return redactAnalysisText(v.trim()).slice(0, maxLen)
    }
    return redactAnalysisText(fallback).slice(0, maxLen)
  }

  const rawFiles = parsed?.["suspectedFiles"]
  const suspectedFiles = Array.isArray(rawFiles)
    ? rawFiles
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((s) => redactAnalysisText(s.trim()).slice(0, 180))
        .slice(0, 6)
    : []

  const fallbackSummary =
    cleaned.length > 0
      ? cleaned.split("\n")[0] ?? "Turn critique completed."
      : report.findings[0]?.title ?? "Turn analyzed cleanly."
  const fallbackRootCause =
    report.findings.length > 0
      ? report.findings.map((f) => `${f.title}: ${f.detail}`).join("; ")
      : "No blocking anomalies detected in this turn."
  const fallbackFixPrompt = `Investigate and fix the Psionic Code turn anomaly in session ${report.sessionId} (turn ${report.turnNumber}): ${fallbackRootCause}`
  const fallbackIssueTitle =
    report.findings.length > 0
      ? `[Analysis] ${report.findings[0]!.title} in ${report.metrics.model}`
      : `[Analysis] Turn ${report.turnNumber} review (${report.metrics.model})`
  const fallbackIssueBody = `## Summary\n${fallbackSummary}\n\n## Root Cause\n${fallbackRootCause}`

  const parsedBucket =
    normalizeFailureBucket(parsed?.["bucket"]) ?? report.contract.inferredBucket ?? "harness_bug"

  let hardNegativeActionTuple: ZeratulHardNegativeActionTupleV1 | null = null
  const rawTuple = parsed?.["hardNegativeActionTuple"]
  if (rawTuple && typeof rawTuple === "object" && !Array.isArray(rawTuple)) {
    const t = rawTuple as Record<string, unknown>
    if (
      typeof t["stateQuery"] === "string" &&
      t["stateQuery"].trim().length > 0 &&
      typeof t["wrongAction"] === "string" &&
      t["wrongAction"].trim().length > 0 &&
      typeof t["goldenAction"] === "string" &&
      t["goldenAction"].trim().length > 0
    ) {
      hardNegativeActionTuple = {
        stateQuery: redactAnalysisText(t["stateQuery"].trim()).slice(0, 320),
        wrongAction: redactAnalysisText(t["wrongAction"].trim()).slice(0, 120),
        goldenAction: redactAnalysisText(t["goldenAction"].trim()).slice(0, 120)
      }
    }
  }

  return {
    summary: pickStr("summary", fallbackSummary, 400),
    rootCause: pickStr("rootCause", fallbackRootCause, 800),
    bucket: parsedBucket,
    hardNegativeActionTuple,
    suspectedFiles,
    fixPrompt: pickStr("fixPrompt", fallbackFixPrompt, 2400),
    issueTitle: pickStr("issueTitle", fallbackIssueTitle, 140),
    issueBody: pickStr("issueBody", fallbackIssueBody, 4000),
    gaCostUsd,
    generatedAt: new Date().toISOString()
  }
}

export interface RunDeepTurnCritiqueOptions {
  readonly snapshot: AnalysisTurnSnapshotInput
  readonly report: AnalysisReportV1
  readonly model: AnalysisModelId
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly endpointOverride?: ChatEndpoint | undefined
}

/**
 * Layer 2 smart-model deep critique Effect — strictly via `#capabilities/cloud` OpenAgents API gateway ONLY.
 */
export const runDeepTurnCritiqueEffect = (
  options: RunDeepTurnCritiqueOptions
): Effect.Effect<AnalysisCritiqueV1, Error> =>
  Effect.tryPromise({
    try: async () => {
      const model = normalizeAnalysisModelId(options.model, ANALYSIS_MODEL_NEON)
      let endpoint = options.endpointOverride
      if (!endpoint) {
        if (!cloudCapabilities.cloudEnabled) {
          throw new Error(
            "Deep Analysis requires OpenAgents Cloud build & authentication (local-psionic bundle has cloud disabled)."
          )
        }
        const storedAuth = cloudCapabilities.readStoredCloudAuth(options.homeDir)
        if (!storedAuth) {
          throw new Error("OpenAgents Cloud auth missing. Log in to OpenAgents to run Deep Analysis.")
        }
        endpoint = cloudCapabilities.buildOpenAgentsCloudEndpoint(storedAuth, model)
      }

      const traceExcerpt = buildSanitizedTraceExcerpt(options.snapshot, options.report)
      const messages = [
        {
          role: "system" as const,
          content: [
            "You are Psionic Code's Live Turn Critic.",
            "Analyze the agent turn telemetry, ZeratulTrajectoryContractV1 gates, and trace excerpt below.",
            "Classify the primary structural failure into STRICTLY ONE bucket (never suggest prompt whack-a-mole or task regexes):",
            '- "harness_bug": tool/UI/stream/WM/dedupe/sandbox/daemon code defect',
            '- "reanchor_threshold": calibration cutoff (action abstention, route-agy over/under-escalation, verify threshold)',
            '- "zct1_cartridge": Zealot ZCT1 ranker/classifier mistake (evidence ranking, wrong Zone-2 tool lock, false ANSWER)',
            '- "executor_model": Dragoon-Compact / Dragoon-Apply / PQ4A executor output defect (prose tool leak, hallucinated path, stripped error)',
            "Return STRICT JSON ONLY (no markdown fences, no prose outside JSON) with keys:",
            '- "summary": concise 1-sentence verdict (<= 28 words)',
            '- "rootCause": concrete technical root cause (<= 60 words)',
            '- "bucket": strictly one of "harness_bug" | "reanchor_threshold" | "zct1_cartridge" | "executor_model"',
            '- "hardNegativeActionTuple": null OR {"stateQuery":"...","wrongAction":"...","goldenAction":"..."} when an S1 action/cartridge ranking mistake occurred',
            '- "suspectedFiles": array of up to 5 likely repo-relative file paths (strings)',
            '- "fixPrompt": actionable engineering prompt to fix the root cause in a fresh coding session',
            '- "issueTitle": concise GitHub issue title (<= 85 chars)',
            '- "issueBody": concise markdown GitHub issue body (never include secrets or tokens)'
          ].join("\n")
        },
        {
          role: "user" as const,
          content: traceExcerpt
        }
      ]

      const ctrl = new AbortController()
      const timeoutMs = options.timeoutMs ?? 45_000
      const timer = setTimeout(() => ctrl.abort(new Error("Deep analysis timed out")), timeoutMs)
      timer.unref?.()
      try {
        const res = await requestNonStreamingChatTurnAsync(endpoint, messages, {
          toolChoice: "none",
          reasoningEffort: "low",
          maxOutputTokens: 1200,
          signal: ctrl.signal,
          fetchImpl: options.fetchImpl
        })
        const inTok = res.usage?.inputTokens ?? 0
        const cachedTok = res.usage?.cachedInputTokens ?? 0
        const outTok = res.usage?.outputTokens ?? 0
        const gaCostUsd = computeGeminiGaListCostUsd(model, inTok, cachedTok, outTok)
        return parseCritiqueJsonPayload(res.text, options.report, gaCostUsd)
      } finally {
        clearTimeout(timer)
      }
    },
    catch: (err) => (err instanceof Error ? err : new Error(String(err)))
  })

/**
 * Per-turn live event collector that hooks into `sessionDriver.ts` with minimal lines.
 */
export interface AnalysisTurnCollector {
  readonly observeEvent: (ev: unknown) => void
  readonly buildSnapshot: (finalInput: {
    readonly prompt: string
    readonly assistantText: string
    readonly aborted: boolean
    readonly model: string
    readonly provider: string
    readonly cwd: string
    readonly transcriptPath?: string | undefined
  }) => AnalysisTurnSnapshotInput
}

export function createAnalysisTurnCollector(
  sessionId: string,
  turnNumber: number,
  nowMs: () => number = () => Date.now()
): AnalysisTurnCollector {
  const startedAtMs = nowMs()
  let firstTokenMs: number | undefined
  let doneMetricsTotalMs: number | undefined
  let doneMetricsTtftMs: number | undefined
  let outputTokens = 0
  let inputTokens = 0
  let cachedInputTokens = 0
  let rounds = 0
  let midTurnCompacts = 0
  let s2Escalations = 0
  let gaCostUsd = 0
  const toolStartTimes = new Map<string, number>()
  const toolCalls: Array<AnalysisObservedToolCall> = []
  const zeratulTraces: Array<AnalysisObservedZeratulTrace> = []

  return {
    observeEvent(rawEv: unknown) {
      if (!rawEv || typeof rawEv !== "object") return
      const ev = rawEv as Record<string, unknown>
      const tag = typeof ev["_tag"] === "string" ? ev["_tag"] : ""

      if ((tag === "Delta" || tag === "ReasoningDelta") && firstTokenMs === undefined) {
        firstTokenMs = Math.max(0, nowMs() - startedAtMs)
      } else if (tag === "ToolCallStart") {
        if (firstTokenMs === undefined) firstTokenMs = Math.max(0, nowMs() - startedAtMs)
        const id = typeof ev["id"] === "string" ? ev["id"] : ""
        if (id) toolStartTimes.set(id, nowMs())
      } else if (tag === "ToolCallResult") {
        const id = typeof ev["id"] === "string" ? ev["id"] : ""
        const t0 = id ? toolStartTimes.get(id) : undefined
        const durationMs =
          typeof ev["durationMs"] === "number"
            ? ev["durationMs"]
            : t0 !== undefined
              ? Math.max(0, nowMs() - t0)
              : 0
        toolCalls.push({
          id: id || undefined,
          name: typeof ev["name"] === "string" ? ev["name"] : "unknown",
          rawArgs: typeof ev["rawArgs"] === "string" ? ev["rawArgs"] : "",
          ok: ev["ok"] !== false,
          preview: typeof ev["preview"] === "string" ? ev["preview"] : "",
          durationMs
        })
      } else if (tag === "SystemOneNotice") {
        const comp = typeof ev["component"] === "string" ? ev["component"] : ""
        const summary = typeof ev["summary"] === "string" ? ev["summary"] : ""
        const lat = typeof ev["latencyMs"] === "number" ? ev["latencyMs"] : 0
        if (comp === "zeratul:escalate") {
          s2Escalations += 1
        } else if (comp === "zeratul:escalate_done") {
          const usdMatch = /\busd=([0-9.]+)/i.exec(summary)
          if (usdMatch) {
            const parsed = Number(usdMatch[1])
            if (Number.isFinite(parsed) && parsed > 0) gaCostUsd += parsed
          }
        } else if (comp.includes("compact")) {
          midTurnCompacts += 1
        } else if (comp.startsWith("zeratul") || comp.startsWith("zealot")) {
          const zoneMatch = /\bzone=([a-zA-Z0-9_-]+)/i.exec(summary)
          const lockMatch = /\block(?:ed)?=([a-zA-Z0-9_-]+)/i.exec(summary)
          if (zoneMatch || lockMatch || lat > 0) {
            zeratulTraces.push({
              actionZone: zoneMatch?.[1],
              lockedTool: lockMatch?.[1],
              s1LatencyMs: lat > 0 ? lat : undefined
            })
          }
        }
      } else if (tag === "Done" || tag === "TurnCompleted") {
        const u = ev["usage"] as Record<string, unknown> | undefined
        if (u && typeof u === "object") {
          if (typeof u["inputTokens"] === "number") inputTokens = u["inputTokens"]
          if (typeof u["cachedInputTokens"] === "number") cachedInputTokens = u["cachedInputTokens"]
          if (typeof u["outputTokens"] === "number") outputTokens = u["outputTokens"]
        }
        const m = ev["metrics"] as Record<string, unknown> | undefined
        if (m && typeof m === "object") {
          if (typeof m["firstTokenMs"] === "number") doneMetricsTtftMs = m["firstTokenMs"]
          if (typeof m["durationMs"] === "number") doneMetricsTotalMs = m["durationMs"]
        }
        if (typeof ev["roundsExecuted"] === "number" && ev["roundsExecuted"] > rounds) {
          rounds = ev["roundsExecuted"]
        }
      }
      void ChatTurnEvent
    },
    buildSnapshot(finalInput) {
      const totalMs = doneMetricsTotalMs ?? Math.max(0, nowMs() - startedAtMs)
      const ttftMs = doneMetricsTtftMs ?? firstTokenMs ?? totalMs
      return {
        sessionId,
        turnNumber,
        prompt: finalInput.prompt,
        assistantText: finalInput.assistantText,
        aborted: finalInput.aborted,
        model: finalInput.model,
        provider: finalInput.provider,
        cwd: finalInput.cwd,
        ttftMs,
        totalMs,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        rounds,
        midTurnCompacts,
        s2Escalations,
        gaCostUsd,
        toolCalls,
        zeratulTraces,
        transcriptPath: finalInput.transcriptPath
      }
    }
  }
}

export interface DaemonAnalysisServiceOptions {
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly getEventFeed?: (() => EventFeedShape | undefined) | undefined
  readonly critiqueFn?:
    | ((options: RunDeepTurnCritiqueOptions) => Effect.Effect<AnalysisCritiqueV1, Error>)
    | undefined
}

export class DaemonAnalysisService {
  private readonly homeDir: string | undefined
  private readonly fetchImpl: typeof fetch | undefined
  private readonly getEventFeed: (() => EventFeedShape | undefined) | undefined
  private readonly critiqueFn: (options: RunDeepTurnCritiqueOptions) => Effect.Effect<AnalysisCritiqueV1, Error>

  private defaultConfig: AnalysisConfigV1 = {
    enabled: false,
    model: ANALYSIS_MODEL_NEON,
    autoOnAnomaly: true
  }
  private readonly sessionConfigs = new Map<string, AnalysisConfigV1>()
  private readonly reports = new Map<string, AnalysisReportV1>()
  private readonly snapshots = new Map<string, AnalysisTurnSnapshotInput>()
  private readonly fixSessionIds = new Set<string>()
  private readonly inFlightCritiqueTurn = new Map<string, number>()
  private latestSessionId: string | undefined

  constructor(options: DaemonAnalysisServiceOptions = {}) {
    this.homeDir = options.homeDir
    this.fetchImpl = options.fetchImpl
    this.getEventFeed = options.getEventFeed
    this.critiqueFn = options.critiqueFn ?? runDeepTurnCritiqueEffect
  }

  getLatestSessionId(): string | undefined {
    return this.latestSessionId
  }

  markFixSession(sessionId: string): void {
    this.fixSessionIds.add(sessionId)
  }

  isFixSession(sessionId: string): boolean {
    return this.fixSessionIds.has(sessionId)
  }

  getConfig(sessionId?: string): AnalysisConfigV1 {
    if (sessionId && this.sessionConfigs.has(sessionId)) {
      return this.sessionConfigs.get(sessionId)!
    }
    return this.defaultConfig
  }

  updateConfig(
    sessionId: string,
    patch: {
      readonly enabled?: boolean | undefined
      readonly model?: unknown
      readonly autoOnAnomaly?: boolean | undefined
    }
  ): AnalysisReportV1 {
    const cur = this.getConfig(sessionId)
    const next: AnalysisConfigV1 = {
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : cur.enabled,
      model: patch.model !== undefined ? normalizeAnalysisModelId(patch.model, cur.model) : cur.model,
      autoOnAnomaly: typeof patch.autoOnAnomaly === "boolean" ? patch.autoOnAnomaly : cur.autoOnAnomaly
    }
    this.defaultConfig = next
    this.sessionConfigs.set(sessionId, next)
    const existing = this.reports.get(sessionId)
    const updated: AnalysisReportV1 = existing
      ? {
          ...existing,
          critiqueModel: next.model,
          config: next,
          updatedAt: new Date().toISOString()
        }
      : this.buildEmptyReport(sessionId, next)
    this.reports.set(sessionId, updated)
    this.publishReport(updated)
    return updated
  }

  buildEmptyReport(sessionId: string, config?: AnalysisConfigV1): AnalysisReportV1 {
    const cfg = config ?? this.getConfig(sessionId)
    const contract = evaluateZeratulTrajectoryContract({ mode: "local_s1" })
    return {
      sessionId,
      turnNumber: 0,
      severity: "ok",
      score: 100,
      contract,
      bucket: contract.inferredBucket,
      metrics: {
        ttftMs: 0,
        totalMs: 0,
        decodeTokPerSec: 0,
        cacheHitPct: 0,
        midTurnCompacts: 0,
        rounds: 0,
        toolCalls: 0,
        toolErrors: 0,
        duplicateToolCalls: 0,
        s1LatencyMs: 0,
        s2Escalations: 0,
        gaCostUsd: 0,
        actionZone: "none",
        lockedTool: "",
        model: "psionic/zeratul"
      },
      findings: [],
      critiqueStatus: "idle",
      critiqueModel: cfg.model,
      config: cfg,
      updatedAt: new Date().toISOString()
    }
  }

  getReport(sessionId: string, fallbackTranscriptPath?: string | undefined): AnalysisReportV1 {
    const existing = this.reports.get(sessionId)
    if (existing) return existing
    if (fallbackTranscriptPath) {
      const sup = readLatestTurnFromTranscriptJsonl(fallbackTranscriptPath)
      if (sup) {
        const snap: AnalysisTurnSnapshotInput = {
          sessionId,
          turnNumber: sup.turnNumber,
          prompt: sup.prompt ?? "",
          assistantText: sup.assistantText ?? "",
          model: sup.model,
          provider: sup.provider,
          ttftMs: sup.ttftMs,
          totalMs: sup.totalMs,
          inputTokens: sup.inputTokens,
          cachedInputTokens: sup.cachedInputTokens,
          outputTokens: sup.outputTokens,
          rounds: sup.rounds,
          midTurnCompacts: sup.midTurnCompacts,
          toolCalls: sup.toolCalls,
          roundUsages: sup.roundUsages,
          zeratulTraces: sup.zeratulTraces,
          transcriptPath: fallbackTranscriptPath
        }
        const rep = analyzeSessionTurn(snap, this.getConfig(sessionId))
        this.snapshots.set(sessionId, snap)
        this.reports.set(sessionId, rep)
        return rep
      }
    }
    return this.buildEmptyReport(sessionId)
  }

  getSnapshot(sessionId: string): AnalysisTurnSnapshotInput | undefined {
    return this.snapshots.get(sessionId)
  }

  recordFixSession(sessionId: string, fixSessionId: string): AnalysisReportV1 {
    this.markFixSession(fixSessionId)
    const cur = this.getReport(sessionId)
    const next: AnalysisReportV1 = {
      ...cur,
      lastFixSessionId: fixSessionId,
      updatedAt: new Date().toISOString()
    }
    this.reports.set(sessionId, next)
    this.publishReport(next)
    return next
  }

  recordFiledIssue(sessionId: string, issueNumber: number, issueUrl: string): AnalysisReportV1 {
    const cur = this.getReport(sessionId)
    const next: AnalysisReportV1 = {
      ...cur,
      lastIssueNumber: issueNumber,
      lastIssueUrl: issueUrl,
      updatedAt: new Date().toISOString()
    }
    this.reports.set(sessionId, next)
    this.publishReport(next)
    return next
  }

  recordGoldenPin(sessionId: string, entryId: string): AnalysisReportV1 {
    const cur = this.getReport(sessionId)
    const next: AnalysisReportV1 = {
      ...cur,
      lastGoldenEntryId: entryId,
      updatedAt: new Date().toISOString()
    }
    this.reports.set(sessionId, next)
    this.publishReport(next)
    return next
  }

  recordFuckedRun(sessionId: string, receiptId: string): AnalysisReportV1 {
    const cur = this.getReport(sessionId)
    const next: AnalysisReportV1 = {
      ...cur,
      lastFuckedReceiptId: receiptId,
      updatedAt: new Date().toISOString()
    }
    this.reports.set(sessionId, next)
    this.publishReport(next)
    return next
  }

  private publishReport(report: AnalysisReportV1): void {
    const feed = this.getEventFeed?.()
    if (!feed) return
    feed.publishSync({
      type: "analysis.updated",
      sessionID: report.sessionId,
      data: { ...report }
    })
  }

  /**
   * Runs instant Layer 1 audit synchronously (`< 5 ms`, `$0.00`), publishes `analysis.updated`,
   * and returns an Effect that forks Layer 2 smart-model critique ONLY when Analysis Mode is
   * enabled, `autoOnAnomaly` is true, `severity !== "ok"`, and the session is NOT a fix session!
   */
  onTurnCompletedEffect(snapshot: AnalysisTurnSnapshotInput): Effect.Effect<AnalysisReportV1> {
    const self = this
    return Effect.gen(function* () {
      self.latestSessionId = snapshot.sessionId
      const cfg = self.getConfig(snapshot.sessionId)
      const prev = self.reports.get(snapshot.sessionId)
      const report: AnalysisReportV1 = {
        ...analyzeSessionTurn(snapshot, cfg),
        ...(prev?.lastFixSessionId ? { lastFixSessionId: prev.lastFixSessionId } : {}),
        ...(prev?.lastIssueNumber !== undefined ? { lastIssueNumber: prev.lastIssueNumber } : {}),
        ...(prev?.lastIssueUrl ? { lastIssueUrl: prev.lastIssueUrl } : {}),
        ...(prev?.lastGoldenEntryId ? { lastGoldenEntryId: prev.lastGoldenEntryId } : {}),
        ...(prev?.lastFuckedReceiptId ? { lastFuckedReceiptId: prev.lastFuckedReceiptId } : {})
      }
      self.snapshots.set(snapshot.sessionId, snapshot)
      self.reports.set(snapshot.sessionId, report)
      self.publishReport(report)

      const shouldAutoCritique =
        !self.isFixSession(snapshot.sessionId) &&
        cfg.enabled &&
        cfg.autoOnAnomaly &&
        report.severity !== "ok" &&
        self.inFlightCritiqueTurn.get(snapshot.sessionId) !== report.turnNumber

      if (shouldAutoCritique) {
        yield* Effect.forkDetach(
          self.runDeepCritiqueEffect(snapshot.sessionId, cfg.model).pipe(Effect.ignore)
        )
      }
      return report
    })
  }

  runDeepCritiqueEffect(
    sessionId: string,
    explicitModel?: unknown,
    fallbackTranscriptPath?: string | undefined
  ): Effect.Effect<AnalysisReportV1> {
    const self = this
    return Effect.gen(function* () {
      const baseReport = self.getReport(sessionId, fallbackTranscriptPath)
      const model =
        explicitModel !== undefined
          ? normalizeAnalysisModelId(explicitModel, baseReport.config.model)
          : baseReport.config.model

      if (self.inFlightCritiqueTurn.get(sessionId) === baseReport.turnNumber && baseReport.critiqueStatus === "running") {
        return baseReport
      }
      self.inFlightCritiqueTurn.set(sessionId, baseReport.turnNumber)

      const runningReport: AnalysisReportV1 = {
        ...baseReport,
        critiqueStatus: "running",
        critiqueModel: model,
        critiqueError: undefined,
        updatedAt: new Date().toISOString()
      }
      self.reports.set(sessionId, runningReport)
      self.publishReport(runningReport)

      const snapshot: AnalysisTurnSnapshotInput = self.snapshots.get(sessionId) ?? {
        sessionId,
        turnNumber: baseReport.turnNumber,
        prompt: "",
        assistantText: "",
        model: baseReport.metrics.model,
        transcriptPath: fallbackTranscriptPath
      }

      const result = yield* self
        .critiqueFn({
          snapshot,
          report: runningReport,
          model,
          homeDir: self.homeDir,
          fetchImpl: self.fetchImpl
        })
        .pipe(
          Effect.match({
            onSuccess: (critique): AnalysisReportV1 => ({
              ...runningReport,
              bucket: critique.bucket,
              critiqueStatus: "ready",
              critiqueModel: model,
              critiqueError: undefined,
              critique,
              updatedAt: new Date().toISOString()
            }),
            onFailure: (err): AnalysisReportV1 => ({
              ...runningReport,
              critiqueStatus: "error",
              critiqueModel: model,
              critiqueError: redactAnalysisText(err.message).slice(0, 240),
              updatedAt: new Date().toISOString()
            })
          })
        )

      self.inFlightCritiqueTurn.delete(sessionId)
      self.reports.set(sessionId, result)
      self.publishReport(result)
      return result
    })
  }
}

export function resolveEvalCorpusPath(
  kind: "golden" | "fucked",
  cwd: string,
  explicitOverride?: string | undefined
): string {
  if (explicitOverride && explicitOverride.trim().length > 0) {
    return path.resolve(explicitOverride.trim())
  }
  const envKey = kind === "golden" ? "PSIONIC_GOLDEN_CORPUS_PATH" : "PSIONIC_FUCKED_CORPUS_PATH"
  const envVal = process.env[envKey]?.trim()
  if (envVal && envVal.length > 0) {
    return path.resolve(envVal)
  }
  const rel =
    kind === "golden"
      ? path.join("evals", "golden-traces", "corpus.jsonl")
      : path.join("evals", "fucked-runs", "corpus.jsonl")

  let cur = path.resolve(cwd || process.cwd())
  for (let depth = 0; depth < 10; depth += 1) {
    if (fs.existsSync(path.join(cur, "evals")) && fs.existsSync(path.join(cur, ".git"))) {
      return path.join(cur, rel)
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return path.join(path.resolve(cwd || process.cwd()), rel)
}

function extractObservedWorkspaceFiles(
  snapshot: AnalysisTurnSnapshotInput,
  report: AnalysisReportV1,
  cwd: string
): ReadonlyArray<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  const pushRel = (raw: string): void => {
    const trimmed = redactAnalysisText(raw.trim())
    if (!trimmed || trimmed.length > 200) return
    let rel = trimmed
    if (path.isAbsolute(trimmed) && cwd) {
      const candidate = path.relative(cwd, trimmed)
      if (!candidate.startsWith("..") && !path.isAbsolute(candidate)) {
        rel = candidate
      }
    }
    rel = rel.replaceAll("\\", "/")
    if (!seen.has(rel) && out.length < 8) {
      seen.add(rel)
      out.push(rel)
    }
  }
  for (const tc of snapshot.toolCalls ?? []) {
    if (!tc.rawArgs.trim()) continue
    try {
      const parsed = JSON.parse(tc.rawArgs) as Record<string, unknown>
      for (const key of ["path", "filePath", "file", "targetPath"]) {
        if (typeof parsed[key] === "string") pushRel(parsed[key] as string)
      }
    } catch {
      // ignore non-JSON tool args
    }
  }
  for (const f of report.critique?.suspectedFiles ?? []) {
    pushRel(f)
  }
  return out
}

function formatUtcStampCompact(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}_${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
}

function sanitizeIdFragment(raw: string): string {
  let out = ""
  for (const ch of raw.toLowerCase()) {
    if ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")) {
      out += ch
      if (out.length >= 12) break
    }
  }
  return out || "turn"
}

export function buildGoldenTraceEntryV1(
  snapshot: AnalysisTurnSnapshotInput,
  report: AnalysisReportV1,
  options: {
    readonly cwd: string
    readonly repoCommit?: string | undefined
    readonly explicitId?: string | undefined
    readonly expectedFiles?: ReadonlyArray<string> | undefined
    readonly requiredSubstrings?: ReadonlyArray<string> | undefined
    readonly now?: Date | undefined
  }
): GoldenTraceEntryV1 {
  const now = options.now ?? new Date()
  const safePrompt = redactAnalysisText(snapshot.prompt || "(empty prompt)").slice(0, 1200)
  const safeReply = redactAnalysisText(snapshot.assistantText || "").slice(0, 1600)
  const digest = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        sessionId: snapshot.sessionId,
        turnNumber: report.turnNumber,
        prompt: safePrompt,
        reply: safeReply,
        metrics: report.metrics
      })
    )
    .digest("hex")
  const observedFiles =
    options.expectedFiles && options.expectedFiles.length > 0
      ? options.expectedFiles.map((f) => redactAnalysisText(f.trim()).slice(0, 180)).filter(Boolean).slice(0, 8)
      : extractObservedWorkspaceFiles(snapshot, report, options.cwd)
  const requiredSubstrings =
    options.requiredSubstrings && options.requiredSubstrings.length > 0
      ? options.requiredSubstrings.map((s) => redactAnalysisText(s.trim()).slice(0, 120)).filter(Boolean).slice(0, 8)
      : observedFiles.slice(0, 4).map((p) => path.basename(p, path.extname(p)))

  const wmPeakTokens =
    snapshot.roundUsages && snapshot.roundUsages.length > 0
      ? snapshot.roundUsages.reduce((mx, r) => Math.max(mx, Math.max(0, r.inputTokens)), 0)
      : Math.max(0, snapshot.inputTokens ?? 0)

  const id =
    options.explicitId && options.explicitId.trim().length > 0
      ? redactAnalysisText(options.explicitId.trim()).slice(0, 64)
      : `gt_${formatUtcStampCompact(now)}_${sanitizeIdFragment(snapshot.sessionId)}`

  return {
    schema: ZERATUL_GOLDEN_TRACE_SCHEMA_ID,
    id,
    pinnedAt: now.toISOString(),
    source: "desktop_analysis_pin",
    repoCommit: options.repoCommit && options.repoCommit.trim().length > 0 ? options.repoCommit.trim().slice(0, 16) : "unknown",
    cwdRel: ".",
    prompt: safePrompt,
    expectedMode: report.contract.mode,
    expectedFiles: observedFiles,
    requiredSubstrings,
    baselineContract: {
      score: report.contract.ceilingScore,
      gatesPassed: report.contract.gatesPassed,
      wmPeakTokens,
      wallMs: report.metrics.totalMs,
      gaCostUsd: report.metrics.gaCostUsd
    },
    atifDigest: `sha256:${digest}`
  }
}

export function buildFuckedRunReceiptV1(
  snapshot: AnalysisTurnSnapshotInput,
  report: AnalysisReportV1,
  options: {
    readonly cwd: string
    readonly trigger?: "user_mark_fucked" | "auto_contract_gate_fail" | undefined
    readonly note?: string | undefined
    readonly now?: Date | undefined
  }
): FuckedRunReceiptV1 {
  const now = options.now ?? new Date()
  const bucket: ZeratulFailureBucket =
    report.critique?.bucket ?? report.bucket ?? report.contract.inferredBucket ?? "harness_bug"
  const rawCause =
    report.critique?.rootCause ||
    (options.note && options.note.trim().length > 0 ? options.note.trim() : "") ||
    (report.findings.length > 0
      ? report.findings.map((f) => `${f.title}: ${f.detail}`).join("; ")
      : report.contract.failedGates.length > 0
        ? `Failed contract gates: ${report.contract.failedGates.join(", ")}`
        : `Marked fucked by user (ceiling J=${report.contract.ceilingScore}/100).`)
  const suspectedFiles =
    report.critique && report.critique.suspectedFiles.length > 0
      ? report.critique.suspectedFiles.map((f) => redactAnalysisText(f).slice(0, 180))
      : extractObservedWorkspaceFiles(snapshot, report, options.cwd)

  return {
    schema: ZERATUL_FUCKED_RUN_SCHEMA_ID,
    id: `fr_${formatUtcStampCompact(now)}_${sanitizeIdFragment(snapshot.sessionId)}`,
    recordedAt: now.toISOString(),
    sessionId: snapshot.sessionId,
    turnNumber: report.turnNumber,
    trigger: options.trigger ?? "user_mark_fucked",
    bucket,
    failedGates: report.contract.failedGates,
    contractScore: report.contract.ceilingScore,
    rootCause: redactAnalysisText(rawCause).slice(0, 800),
    suspectedFiles,
    hardNegativeActionTuple: report.critique?.hardNegativeActionTuple ?? null,
    repairedByCommit: null
  }
}

export function appendAnalysisJsonlRecordEffect(
  filePath: string,
  record: unknown
): Effect.Effect<void, Error> {
  return Effect.tryPromise({
    try: async () => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
      const line = `${JSON.stringify(record)}\n`
      await fs.promises.appendFile(filePath, line, "utf8")
    },
    catch: (err) => (err instanceof Error ? err : new Error(String(err)))
  })
}
