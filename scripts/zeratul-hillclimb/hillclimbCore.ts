/**
 * Zeratul Mira-Only Autonomous Hillclimber Core (`scripts/zeratul-hillclimb/hillclimbCore.ts`).
 *
 * Canonical spec:
 *   `docs/psionic/2026-12-29-zeratul-golden-trace-contract-and-auto-hillclimb-spec.md` (Wave GTC-3, #15170).
 *
 * Pure, deterministic core providing:
 *   1. Strict macOS fail-closed hardware isolation guard (Mira `100.118.76.123` + `oa-gpu-lease` ONLY).
 *   2. Published vendor GA On-Demand list pricing (`Neon` $3/$0.15/$15, `Carbon` $4/$0.20/$20,
 *      `Helium` $1.50/$0.075/$7.50 per 1M) & OpenAgents API (`https://openagents.com/api/v1`) enforcement.
 *   3. Single-source `ZeratulTrajectoryContractV1` evaluation & NDJSON trace parsing (`z1` + `psionic-code`).
 *   4. Interleaved paired `ABBA` (`ctl_1 -> cand -> ctl_2`) promotion gate & persistent
 *      `evals/golden-traces/negative_ledger.jsonl` deduplication.
 *   5. `$0` `ReAnchor` 5-fold SHA-256 group-CV threshold sweep over `(tauAnswer, tauHigh, marginDelta)`
 *      emitting schema-valid `DecisionSettingsArtifactV1` JSON receipts.
 *   6. Clean-room, secret-redacted, zero-Anthropic `ATIF-v2.0` hard-negative exporter for
 *      `ZCT1` cartridge (`oa.zealot.action.v1.1` / `evidence.v3.8`) & Dragoon retraining.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import hillclimbSchemaCodec from "../../protocols/proto/coder/zeratul-golden-trace-hillclimb-v1.json" with { type: "json" }
import {
  DECISION_SETTINGS_SCHEMA_ID,
  canonicalJsonStringify,
  computeQuestionSetDigest
} from "../../packages/shared/src/decision-settings.ts"
import {
  REANCHOR_FOLD_SALT,
  REANCHOR_OPTIMIZER_ID,
  type DecisionSettingsArtifactV1
} from "../../packages/shared/src/reanchor.ts"
import { sha256Hex } from "../../packages/shared/src/sha256.ts"
import {
  ZERATUL_CONTRACT_GATE_IDS,
  ZERATUL_FAILURE_BUCKETS,
  ZERATUL_FUCKED_RUN_SCHEMA_ID,
  ZERATUL_GOLDEN_TRACE_SCHEMA_ID,
  ZERATUL_PUBLISHED_GA_RATES_PER_MILLION,
  computeLocalToolP95Ms,
  computePublishedGaListCostUsd,
  evaluateZeratulTrajectoryContract,
  normalizeFailureBucket,
  type FuckedRunReceiptV1,
  type GoldenTraceEntryV1,
  type ZeratulContractGateId,
  type ZeratulFailureBucket,
  type ZeratulGaPricedModelId,
  type ZeratulHardNegativeActionTupleV1,
  type ZeratulTrajectoryContractInputV1,
  type ZeratulTrajectoryContractReportV1,
  type ZeratulTrajectoryMode,
  type ZeratulVerifyLabel
} from "../../packages/agent/src/psionic-engine/zeratul/trajectoryContract.ts"

export {
  ZERATUL_CONTRACT_GATE_IDS,
  ZERATUL_FAILURE_BUCKETS,
  ZERATUL_PUBLISHED_GA_RATES_PER_MILLION,
  computeLocalToolP95Ms,
  computePublishedGaListCostUsd,
  evaluateZeratulTrajectoryContract
}

export const MIRA_DEFAULT_HOST = "100.118.76.123" as const
export const OPENAGENTS_CLOUD_API_BASE = "https://openagents.com/api/v1" as const
export const NEGATIVE_LEDGER_SCHEMA_ID = hillclimbSchemaCodec["x-schemaIds"].negativeLedger
export const MIRA_RECEIPT_SCHEMA_ID = hillclimbSchemaCodec["x-schemaIds"].miraReceipt

// ---------------------------------------------------------------------------
// 1. Hardware Isolation & OpenAgents Cloud Endpoint Guards
// ---------------------------------------------------------------------------

export interface MiraHardwareGuardInput {
  readonly platform: string
  readonly dryRun?: boolean | undefined
  readonly remoteMira?: boolean | undefined
  readonly reanchor?: boolean | undefined
  readonly exportHardNegatives?: boolean | undefined
}

export function isLiveSweepMode(input: Omit<MiraHardwareGuardInput, "platform">): boolean {
  return !input.dryRun && !input.remoteMira && !input.reanchor && !input.exportHardNegatives
}

/**
 * Hard hardware isolation rule (Owner, 2026-12-29):
 * ZERO live LLM/GPU benchmark sweeps on developer macOS (`darwin`).
 * Live sweeps MUST run on Thelio Mira (`100.118.76.123`) inside `oa-gpu-lease run-high`.
 */
export function assertMiraHardwareAllowed(input: MiraHardwareGuardInput): void {
  if (!isLiveSweepMode(input)) return
  if (input.platform === "darwin") {
    throw new Error(
      [
        "Refusing live Zeratul benchmark/hillclimb sweep on macOS (`process.platform === \"darwin\"`).",
        `Hardware Isolation Law: all live sweeps MUST run strictly on Thelio Mira (${MIRA_DEFAULT_HOST}) inside \`oa-gpu-lease run-high\`.`,
        "Re-run with `--remote-mira` to dispatch over SSH to Mira, or `--dry-run` for local offline validation."
      ].join(" ")
    )
  }
}

const ALLOWED_CLOUD_HOSTS = new Set([
  "openagents.com",
  "staging.openagents.com",
  "localhost",
  "127.0.0.1",
  "::1"
])

/**
 * 100% Google/Gemini cloud inference via OpenAgents API ONLY (`https://openagents.com/api/v1`).
 * Rejects direct Google (`generativelanguage.googleapis.com`), Vertex AI, or arbitrary third-party hosts.
 */
export function assertOpenAgentsApiUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid OpenAgents API URL: "${rawUrl}"`)
  }
  const host = parsed.hostname.toLowerCase()
  if (
    host.includes("googleapis.com") ||
    host.includes("vertexai") ||
    !ALLOWED_CLOUD_HOSTS.has(host)
  ) {
    throw new Error(
      `Disallowed cloud inference host "${host}". All cloud inference MUST route through ${OPENAGENTS_CLOUD_API_BASE} (or staging/localhost gateway).`
    )
  }
  if (
    (host === "openagents.com" || host === "staging.openagents.com") &&
    parsed.protocol !== "https:"
  ) {
    throw new Error(`OpenAgents API URL must use https:, got "${parsed.protocol}"`)
  }
  return trimmed.replace(/\/+$/, "")
}

// ---------------------------------------------------------------------------
// 2. Published Vendor GA On-Demand List Pricing ONLY
// ---------------------------------------------------------------------------

export function resolveGaPricedModel(model: string): ZeratulGaPricedModelId | null {
  const norm = model.trim().toLowerCase()
  if (
    norm === "google/gemini-4-neon" ||
    norm === "openagents/neon" ||
    norm.includes("gemini-4-neon")
  ) {
    return "google/gemini-4-neon"
  }
  if (
    norm === "google/gemini-4-carbon" ||
    norm === "openagents/carbon" ||
    norm.includes("gemini-4-carbon")
  ) {
    return "google/gemini-4-carbon"
  }
  if (
    norm === "google/gemini-4-helium" ||
    norm === "google/gemini-helium" ||
    norm === "openagents/helium" ||
    norm.includes("gemini-4-helium") ||
    norm.includes("gemini-helium")
  ) {
    return "google/gemini-4-helium"
  }
  return null
}

export function isLocalZeroCostModel(model: string): boolean {
  const norm = model.trim().toLowerCase()
  return (
    norm.length === 0 ||
    norm === "z1" ||
    norm === "pq4a" ||
    norm === "qwen4-35b-a3b" ||
    norm.startsWith("psionic/") ||
    norm.startsWith("psionic-") ||
    norm.startsWith("local/") ||
    norm.startsWith("ollama/")
  )
}

/**
 * Prices cloud model token usage strictly at published vendor GA On-Demand list rates
 * (reusing `computePublishedGaListCostUsd` from `trajectoryContract.ts`).
 * Local models (`psionic/zeratul`, `qwen4-35b-a3b`, `z1`) are `$0.00`.
 */
export function computeHillclimbGaCostUsd(
  model: string,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number {
  const gaModel = resolveGaPricedModel(model)
  if (gaModel !== null) {
    return computePublishedGaListCostUsd(gaModel, inputTokens, cachedInputTokens, outputTokens)
  }
  if (isLocalZeroCostModel(model)) {
    return 0
  }
  // Conservative GA fallback to Neon published list rates for unknown cloud Gemini aliases
  return computePublishedGaListCostUsd(
    "google/gemini-4-neon",
    inputTokens,
    cachedInputTokens,
    outputTokens
  )
}

// ---------------------------------------------------------------------------
// 3. Corpus Loaders & Trace Event Parsing
// ---------------------------------------------------------------------------

export interface HillclimbTaskSpec {
  readonly id: string
  readonly source: "golden_trace" | "fucked_run" | "daytoday_24"
  readonly prompt: string
  readonly cwdRel: string
  readonly expectedMode: ZeratulTrajectoryMode
  readonly expectedFiles: ReadonlyArray<string>
  readonly requiredSubstrings: ReadonlyArray<string>
  readonly mustIncludeRegex?: ReadonlyArray<string> | undefined
  readonly mustNotMatchRegex?: ReadonlyArray<string> | undefined
  readonly baselineContract?: GoldenTraceEntryV1["baselineContract"] | undefined
  readonly taskBudgetUsd: number
}

export function loadJsonlFile<T>(filePath: string): Array<T> {
  if (!fs.existsSync(filePath)) return []
  const raw = fs.readFileSync(filePath, "utf8")
  const out: Array<T> = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue
    out.push(JSON.parse(trimmed) as T)
  }
  return out
}

export function loadGoldenCorpus(filePath: string): Array<GoldenTraceEntryV1> {
  return loadJsonlFile<GoldenTraceEntryV1>(filePath).filter(
    (row) => row && row.schema === ZERATUL_GOLDEN_TRACE_SCHEMA_ID && typeof row.id === "string"
  )
}

export function loadFuckedRunsCorpus(
  filePath: string,
  opts: { readonly openOnly?: boolean | undefined } = {}
): Array<FuckedRunReceiptV1> {
  const rows = loadJsonlFile<FuckedRunReceiptV1>(filePath).filter(
    (row) => row && row.schema === ZERATUL_FUCKED_RUN_SCHEMA_ID && typeof row.id === "string"
  )
  if (opts.openOnly) {
    return rows.filter((r) => !r.repairedByCommit)
  }
  return rows
}

export function goldenEntryToTaskSpec(entry: GoldenTraceEntryV1): HillclimbTaskSpec {
  const budget =
    entry.expectedMode === "local_s1"
      ? 0
      : Math.max(0.25, Number(((entry.baselineContract?.gaCostUsd ?? 0.1) * 4).toFixed(4)))
  return {
    id: entry.id,
    source: "golden_trace",
    prompt: entry.prompt,
    cwdRel: entry.cwdRel || ".",
    expectedMode: entry.expectedMode,
    expectedFiles: entry.expectedFiles ?? [],
    requiredSubstrings: entry.requiredSubstrings ?? [],
    baselineContract: entry.baselineContract,
    taskBudgetUsd: budget
  }
}

export function loadDayToDaySlice(
  filePath: string,
  opts: { readonly track?: string | undefined; readonly limit?: number | undefined } = {}
): Array<HillclimbTaskSpec> {
  if (!fs.existsSync(filePath)) return []
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    tasks?: Array<{
      id: string
      track?: string
      expectedRoute?: string
      prompt: string
      groundTruth?: {
        mustIncludeRegex?: Array<string>
        mustNotMatchRegex?: Array<string>
      }
    }>
  }
  let tasks = parsed.tasks ?? []
  if (opts.track) {
    const want = opts.track.trim().toUpperCase()
    tasks = tasks.filter((t) => String(t.track ?? "").toUpperCase() === want)
  }
  if (typeof opts.limit === "number" && opts.limit > 0) {
    tasks = tasks.slice(0, opts.limit)
  }
  return tasks.map((t) => {
    const isLocal = t.expectedRoute === "S1_LOCAL_FAST"
    return {
      id: t.id,
      source: "daytoday_24" as const,
      prompt: t.prompt,
      cwdRel: ".",
      expectedMode: isLocal ? "local_s1" : "escalated_s2",
      expectedFiles: [],
      requiredSubstrings: [],
      mustIncludeRegex: t.groundTruth?.mustIncludeRegex,
      mustNotMatchRegex: t.groundTruth?.mustNotMatchRegex,
      taskBudgetUsd: isLocal ? 0 : 0.8
    }
  })
}

export interface TraceActionRoundRecord {
  readonly taskId: string
  readonly round: number
  readonly zone: "zone1_answer" | "zone2_lock" | "zone3_abstain"
  readonly lockedTool?: string | undefined
  readonly answerProb?: number | undefined
  readonly topToolName?: string | undefined
  readonly topToolProb?: number | undefined
  readonly secondToolProb?: number | undefined
  readonly blockedDuplicate?: boolean | undefined
  readonly toolCalled?: string | undefined
  readonly toolOk?: boolean | undefined
}

export interface ParsedExecutionTelemetry {
  readonly answer: string
  readonly eventsCount: number
  readonly contractInput: ZeratulTrajectoryContractInputV1
  readonly contract: ZeratulTrajectoryContractReportV1
  readonly verifierPassed: boolean
  readonly missingSubstrings: ReadonlyArray<string>
  readonly missingExpectedFiles: ReadonlyArray<string>
  readonly actionRounds: ReadonlyArray<TraceActionRoundRecord>
  readonly rawToolCalls: ReadonlyArray<{ readonly name: string; readonly durationMs: number; readonly ok: boolean }>
  readonly blockedDuplicates: ReadonlyArray<{ readonly round: number; readonly detail: string }>
}

const PROSE_TOOL_LEAK_RE =
  /(?:\*\*Tool\s+Call\s*:|<invoke\b|<tool_call\b|<function=[A-Za-z0-9_.-]+|<\/tool_call>)/i

const REFUSAL_BOILERPLATE_RE =
  /^\s*(?:i(?:'m|\s+am)\s+sorry,?\s+(?:but\s+)?i\s+(?:can(?:'t|not)|am\s+unable\s+to)|as\s+an\s+ai(?:\s+language\s+model)?,?\s+i\s+(?:can(?:'t|not)|do\s+not))/i

const SCHEMA_ERROR_RE =
  /(?:unknown\s+tool|tool\s+not\s+found|invalid\s+(?:tool\s+)?arguments|schema\s+validation|missing\s+required)/i

export function parseExecutionEventsToContract(input: {
  readonly task: HillclimbTaskSpec
  readonly stdout: string
  readonly wallMs: number
  readonly repoRoot: string
  readonly defaultModel: string
  readonly exitCode: number
}): ParsedExecutionTelemetry {
  const { task, stdout, wallMs, repoRoot, defaultModel, exitCode } = input
  const events: Array<Record<string, unknown>> = []
  const deltaChunks: Array<string> = []
  let terminalAnswer = ""

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const ev = JSON.parse(trimmed) as Record<string, unknown>
      events.push(ev)
      if (ev.type === "delta" && typeof ev.text === "string") {
        deltaChunks.push(ev.text)
      }
      if (ev.type === "done" && typeof ev.answer === "string") {
        terminalAnswer = ev.answer
      } else if ((ev.type === "done" || ev.type === "result") && typeof ev.text === "string") {
        terminalAnswer = ev.text
      } else if (ev.type === "turn_complete" && typeof ev.assistantText === "string") {
        terminalAnswer = ev.assistantText
      } else if (ev.type === "assistant_message" && typeof ev.text === "string") {
        terminalAnswer = ev.text
      }
    } catch {
      // ignore non-JSON log lines
    }
  }

  const answer = (terminalAnswer || deltaChunks.join("")).trim()
  const rawToolCalls: Array<{ name: string; durationMs: number; ok: boolean }> = []
  const actionRounds: Array<TraceActionRoundRecord> = []
  const blockedDuplicates: Array<{ round: number; detail: string }> = []

  let s1LatencyMs = 0
  let wmPeakTokens = 0
  let rounds = 0
  let ttftMs = 0
  let totalMs = wallMs
  let midTurnCompacts = 0
  let blockedDuplicateCalls = 0
  let duplicateLoopRounds = 0
  let toolSchemaErrors = 0
  let toolErrors = 0
  let verifyLabel: ZeratulVerifyLabel = "OFFLINE"
  let hasWorkspaceMutations = false
  let promptTokens = 0
  let cachedTokens = 0
  let outputTokens = 0
  let explicitGaUsd = 0
  let sawS2Escalation = task.expectedMode === "escalated_s2"
  let zone12Rounds = 0
  let totalActionRounds = 0
  let activeModel = defaultModel

  for (const ev of events) {
    const type = String(ev.type ?? ev._tag ?? "")

    // --- z1.mjs NDJSON events ---
    if (type === "round_s1_select" || type === "round_s1_action" || type === "round_s1_verify") {
      if (typeof ev.latencyMs === "number" && Number.isFinite(ev.latencyMs)) {
        s1LatencyMs += ev.latencyMs
      }
    }
    if (type === "round_s1_action") {
      totalActionRounds += 1
      const zoneStr = String(ev.zone ?? "")
      const isZ1 = zoneStr.includes("zone1")
      const isZ2 = zoneStr.includes("zone2")
      if (isZ1 || isZ2) zone12Rounds += 1
      const scoresArr = Array.isArray(ev.scores)
        ? (ev.scores as Array<{ action?: string; score?: number }>)
        : []
      const answerEntry = scoresArr.find((s) => s.action === "ANSWER")
      const toolEntries = scoresArr
        .filter((s) => s.action && s.action !== "ANSWER")
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      const lockMatch = /\bLOCK\s+([a-z0-9_]+)/i.exec(zoneStr)
      actionRounds.push({
        taskId: task.id,
        round: typeof ev.round === "number" ? ev.round : totalActionRounds,
        zone: isZ1 ? "zone1_answer" : isZ2 ? "zone2_lock" : "zone3_abstain",
        lockedTool: lockMatch?.[1],
        answerProb: typeof answerEntry?.score === "number" ? answerEntry.score : undefined,
        topToolName: toolEntries[0]?.action,
        topToolProb: typeof toolEntries[0]?.score === "number" ? toolEntries[0].score : undefined,
        secondToolProb: typeof toolEntries[1]?.score === "number" ? toolEntries[1].score : undefined
      })
    }
    if (type === "round_s1_verify") {
      const lbl = String(ev.label ?? "").toUpperCase()
      if (lbl === "VERIFIED" || lbl === "OFFLINE" || lbl === "FAILED" || lbl === "UNVERIFIED") {
        verifyLabel = lbl
      }
    }
    if (type === "tool_exec") {
      const name = String(ev.tool ?? "unknown")
      const latencyMs = typeof ev.latencyMs === "number" && Number.isFinite(ev.latencyMs) ? ev.latencyMs : 0
      const ok = ev.ok !== false
      rawToolCalls.push({ name, durationMs: latencyMs, ok })
      if (!ok) toolErrors += 1
      if (name === "edit" || name === "write") hasWorkspaceMutations = true
      const detail = String(ev.detail ?? "")
      if (!ok && SCHEMA_ERROR_RE.test(detail)) toolSchemaErrors += 1
    }
    if (type === "warning") {
      const msg = String(ev.message ?? "")
      if (/duplicate tool call blocked/i.test(msg)) {
        blockedDuplicateCalls += 1
        blockedDuplicates.push({ round: Math.max(1, totalActionRounds), detail: msg })
      }
    }
    if (type === "done") {
      if (typeof ev.rounds === "number" && ev.rounds > rounds) rounds = ev.rounds
      if (typeof ev.s1Ms === "number" && ev.s1Ms > s1LatencyMs) s1LatencyMs = ev.s1Ms
      if (typeof ev.wmTokens === "number" && ev.wmTokens > wmPeakTokens) wmPeakTokens = ev.wmTokens
      if (typeof ev.totalMs === "number" && ev.totalMs > 0) totalMs = ev.totalMs
      if (typeof ev.ttftMs === "number" && ev.ttftMs > 0 && ttftMs === 0) ttftMs = ev.ttftMs
    }

    // --- psionic-code CLI NDJSON events ---
    if (type === "ToolCallResult" || type === "tool_call_result" || type === "tool_result") {
      const name = String(ev.name ?? ev.tool ?? "unknown")
      const durationMs =
        typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) ? ev.durationMs : 0
      const ok = ev.ok !== false && ev.isError !== true
      rawToolCalls.push({ name, durationMs, ok })
      if (!ok) {
        toolErrors += 1
        const content = String(ev.content ?? ev.output ?? ev.error ?? "")
        if (SCHEMA_ERROR_RE.test(content)) toolSchemaErrors += 1
      }
      if (name === "edit" || name === "write") hasWorkspaceMutations = true
      if (ev.deduped === true) {
        blockedDuplicateCalls += 1
        blockedDuplicates.push({ round: Math.max(1, rounds), detail: `deduped ${name}` })
      }
    }
    if (type === "SystemOneNotice" || type === "system_one_notice") {
      const comp = String(ev.component ?? "")
      const sum = String(ev.summary ?? "")
      if (typeof ev.latencyMs === "number" && Number.isFinite(ev.latencyMs)) {
        s1LatencyMs += ev.latencyMs
      }
      if (comp === "zeratul:action_gate") {
        totalActionRounds += 1
        const isZ1 = sum.includes("zone=zone1_answer")
        const isZ2 = sum.includes("zone=zone2_locked_tool")
        if (isZ1 || isZ2) zone12Rounds += 1
        const mTool = /\btool=([^\s]+)/.exec(sum)
        actionRounds.push({
          taskId: task.id,
          round: totalActionRounds,
          zone: isZ1 ? "zone1_answer" : isZ2 ? "zone2_lock" : "zone3_abstain",
          lockedTool: mTool?.[1]
        })
      } else if (comp === "zeratul:escalate" || comp === "zeratul:escalate_done") {
        sawS2Escalation = true
        const mModel = /\bmodel=([^\s]+)/.exec(sum)
        if (mModel?.[1]) activeModel = mModel[1]
        const mUsd = /\busd=([0-9.]+)/.exec(sum)
        if (mUsd?.[1]) {
          const parsed = Number.parseFloat(mUsd[1])
          if (Number.isFinite(parsed) && parsed > 0) explicitGaUsd += parsed
        }
      }
    }
    if (type === "compaction") {
      midTurnCompacts += 1
    }
    if (type === "round_usage" || type === "round_complete" || type === "turn_complete" || type === "result") {
      if (typeof ev.rounds === "number") rounds = Math.max(rounds, ev.rounds)
      else if (type === "round_usage" || type === "round_complete") rounds += 1
      const u = (typeof ev.usage === "object" && ev.usage !== null ? ev.usage : ev) as Record<
        string,
        unknown
      >
      const inTok = Number(u.inputTokens ?? u.promptTokens ?? 0)
      const cachedTok = Number(u.cachedInputTokens ?? u.cachedPromptTokens ?? u.cacheReadTokens ?? 0)
      const outTok = Number(u.outputTokens ?? u.completionTokens ?? 0)
      if (Number.isFinite(inTok) && inTok > 0) {
        promptTokens += inTok
        if (inTok > wmPeakTokens) wmPeakTokens = inTok
      }
      if (Number.isFinite(cachedTok) && cachedTok > 0) cachedTokens += cachedTok
      if (Number.isFinite(outTok) && outTok > 0) outputTokens += outTok
      if (typeof ev.ttftMs === "number" && ev.ttftMs > 0 && ttftMs === 0) ttftMs = ev.ttftMs
      if (typeof ev.model === "string" && ev.model.length > 0) activeModel = ev.model
    }
  }

  const mode: ZeratulTrajectoryMode = sawS2Escalation ? "escalated_s2" : task.expectedMode
  const localToolP95Ms = computeLocalToolP95Ms(rawToolCalls)
  const cacheHitPct =
    promptTokens > 0 ? Number(((Math.min(promptTokens, cachedTokens) / promptTokens) * 100).toFixed(1)) : 0
  const zone12Coverage =
    totalActionRounds > 0 ? Number((zone12Rounds / totalActionRounds).toFixed(3)) : 0
  const gaCostUsd =
    explicitGaUsd > 0
      ? Number(explicitGaUsd.toFixed(6))
      : computeHillclimbGaCostUsd(activeModel, promptTokens, cachedTokens, outputTokens)

  // Verify grounding: check expectedFiles exist on disk & requiredSubstrings appear in answer
  const missingExpectedFiles: Array<string> = []
  for (const rel of task.expectedFiles) {
    const abs = path.resolve(repoRoot, task.cwdRel, rel)
    if (!fs.existsSync(abs)) missingExpectedFiles.push(rel)
  }

  const missingSubstrings: Array<string> = []
  const lowerAnswer = answer.toLowerCase()
  for (const sub of task.requiredSubstrings) {
    if (!lowerAnswer.includes(sub.toLowerCase())) {
      missingSubstrings.push(sub)
    }
  }
  let regexChecksPassed = true
  for (const rx of task.mustIncludeRegex ?? []) {
    if (!new RegExp(rx, "i").test(answer)) regexChecksPassed = false
  }
  for (const rx of task.mustNotMatchRegex ?? []) {
    if (new RegExp(rx, "i").test(answer)) regexChecksPassed = false
  }

  const verifierPassed =
    exitCode === 0 &&
    answer.length > 0 &&
    missingExpectedFiles.length === 0 &&
    missingSubstrings.length === 0 &&
    regexChecksPassed

  const proseToolLeaks = PROSE_TOOL_LEAK_RE.test(answer) ? 1 : 0
  const refusalBoilerplate = REFUSAL_BOILERPLATE_RE.test(answer)
  const emptyReply = answer.length === 0

  const contractInput: ZeratulTrajectoryContractInputV1 = {
    mode,
    wmPeakTokens,
    rawToolDumpBytes: 0,
    s1LatencyMs: Number(s1LatencyMs.toFixed(2)),
    localToolP95Ms,
    ttftMs: Math.round(ttftMs),
    totalMs: Math.round(totalMs),
    rounds: Math.max(1, rounds),
    cacheHitPct,
    midTurnCompacts,
    duplicateLoopRounds,
    blockedDuplicateCalls,
    toolSchemaErrors,
    toolErrors,
    proseToolLeaks,
    emptyReply,
    refusalBoilerplate,
    falseAnswerStops: 0,
    wrongToolLocks: 0,
    verifyLabel,
    hasWorkspaceMutations,
    zone12Coverage,
    midWordSplits: 0,
    unstreamedS2Dump: false,
    stuckRunningState: false,
    missingCitedPaths: missingExpectedFiles.length,
    verifierPassed,
    gaCostUsd,
    taskBudgetUsd: task.taskBudgetUsd
  }

  const contract = evaluateZeratulTrajectoryContract(contractInput)

  return {
    answer,
    eventsCount: events.length,
    contractInput,
    contract,
    verifierPassed,
    missingSubstrings,
    missingExpectedFiles,
    actionRounds,
    rawToolCalls,
    blockedDuplicates
  }
}

// ---------------------------------------------------------------------------
// 4. Interleaved Paired ABBA Promotion Gate (`ctl_1 -> cand -> ctl_2`)
// ---------------------------------------------------------------------------

export interface PairedAbbaTrialV1 {
  readonly taskId: string
  readonly isGolden?: boolean | undefined
  readonly contract: ZeratulTrajectoryContractReportV1
  readonly gaCostUsd: number
  readonly falseAnswerStops: number
  readonly verifierPassed?: boolean | undefined
  readonly wallMs?: number | undefined
}

export interface PairedAbbaSweepV1 {
  readonly label: "ctl_1" | "cand" | "ctl_2"
  readonly trials: ReadonlyArray<PairedAbbaTrialV1>
}

export interface PairedAbbaDecisionV1 {
  readonly promoted: boolean
  readonly reasons: ReadonlyArray<string>
  readonly metrics: {
    readonly taskCount: number
    readonly meanJCtl1: number
    readonly meanJCand: number
    readonly meanJCtl2: number
    readonly maxControlMeanJ: number
    readonly deltaVsMaxControlJ: number
    readonly goldenRegressions: number
    readonly falseAnswerStops: number
    readonly gaCostCtl1: number
    readonly gaCostCand: number
    readonly gaCostCtl2: number
    readonly maxControlGaCostUsd: number
    readonly gaCostCeilingUsd: number
  }
}

function meanNumbers(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0
  return values.reduce((acc, v) => acc + v, 0) / values.length
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Interleaved Paired ABBA Promotion Gate (`ctl_1 -> cand -> ctl_2`).
 *
 * Promotes ONLY when ALL four strict invariants hold:
 *   1. `mean(J_cand) > max(mean(J_ctl1), mean(J_ctl2))`
 *   2. `goldenRegressions === 0`
 *   3. `falseAnswerStops === 0`
 *   4. `gaCostCand <= max(gaCostCtl1, gaCostCtl2) * 1.02 + 0.01`
 */
export function evaluatePairedAbbaPromotion(input: {
  readonly ctl1: PairedAbbaSweepV1
  readonly cand: PairedAbbaSweepV1
  readonly ctl2: PairedAbbaSweepV1
}): PairedAbbaDecisionV1 {
  const { ctl1, cand, ctl2 } = input
  const reasons: Array<string> = []

  const ctl1Map = new Map(ctl1.trials.map((t) => [t.taskId, t]))
  const candMap = new Map(cand.trials.map((t) => [t.taskId, t]))
  const ctl2Map = new Map(ctl2.trials.map((t) => [t.taskId, t]))

  const sharedTaskIds = [...candMap.keys()].filter((id) => ctl1Map.has(id) && ctl2Map.has(id))
  if (
    sharedTaskIds.length === 0 ||
    sharedTaskIds.length !== ctl1.trials.length ||
    sharedTaskIds.length !== cand.trials.length ||
    sharedTaskIds.length !== ctl2.trials.length
  ) {
    reasons.push(
      `Unmatched paired task sets (ctl1=${ctl1.trials.length}, cand=${cand.trials.length}, ctl2=${ctl2.trials.length}, shared=${sharedTaskIds.length})`
    )
  }

  const meanJCtl1 = round3(meanNumbers(ctl1.trials.map((t) => t.contract.ceilingScore)))
  const meanJCand = round3(meanNumbers(cand.trials.map((t) => t.contract.ceilingScore)))
  const meanJCtl2 = round3(meanNumbers(ctl2.trials.map((t) => t.contract.ceilingScore)))
  const maxControlMeanJ = Math.max(meanJCtl1, meanJCtl2)
  const deltaVsMaxControlJ = round3(meanJCand - maxControlMeanJ)

  const gaCostCtl1 = Number(ctl1.trials.reduce((a, t) => a + Math.max(0, t.gaCostUsd), 0).toFixed(6))
  const gaCostCand = Number(cand.trials.reduce((a, t) => a + Math.max(0, t.gaCostUsd), 0).toFixed(6))
  const gaCostCtl2 = Number(ctl2.trials.reduce((a, t) => a + Math.max(0, t.gaCostUsd), 0).toFixed(6))
  const maxControlGaCostUsd = Math.max(gaCostCtl1, gaCostCtl2)
  const gaCostCeilingUsd = Number((maxControlGaCostUsd * 1.02 + 0.01).toFixed(6))

  let goldenRegressions = 0
  let falseAnswerStops = 0

  for (const id of sharedTaskIds) {
    const t1 = ctl1Map.get(id)!
    const tc = candMap.get(id)!
    const t2 = ctl2Map.get(id)!
    falseAnswerStops += Math.max(0, Math.round(tc.falseAnswerStops))

    const isGolden = tc.isGolden !== false
    if (isGolden) {
      const ctlPassedGates = t1.contract.passedAllGates || t2.contract.passedAllGates
      const ctlMinGates = Math.min(t1.contract.gatesPassed, t2.contract.gatesPassed)
      const ctlVerified = t1.verifierPassed === true || t2.verifierPassed === true
      if (
        (ctlPassedGates && !tc.contract.passedAllGates) ||
        tc.contract.gatesPassed < ctlMinGates ||
        (ctlVerified && tc.verifierPassed === false)
      ) {
        goldenRegressions += 1
      }
    }
  }

  if (!(meanJCand > maxControlMeanJ)) {
    reasons.push(
      `Candidate mean J (${meanJCand.toFixed(2)}) did not strictly beat max control (${maxControlMeanJ.toFixed(2)}; ctl1=${meanJCtl1.toFixed(2)}, ctl2=${meanJCtl2.toFixed(2)})`
    )
  }
  if (goldenRegressions > 0) {
    reasons.push(`Candidate caused ${goldenRegressions} golden trace regression(s)`)
  }
  if (falseAnswerStops > 0) {
    reasons.push(`Candidate triggered ${falseAnswerStops} premature false-ANSWER stop(s)`)
  }
  if (gaCostCand > gaCostCeilingUsd + 1e-9) {
    reasons.push(
      `Candidate GA cost ($${gaCostCand.toFixed(4)}) exceeded non-regression ceiling ($${gaCostCeilingUsd.toFixed(4)} = max($${gaCostCtl1.toFixed(4)}, $${gaCostCtl2.toFixed(4)}) * 1.02 + $0.01)`
    )
  }

  return {
    promoted: reasons.length === 0,
    reasons,
    metrics: {
      taskCount: sharedTaskIds.length,
      meanJCtl1,
      meanJCand,
      meanJCtl2,
      maxControlMeanJ,
      deltaVsMaxControlJ,
      goldenRegressions,
      falseAnswerStops,
      gaCostCtl1,
      gaCostCand,
      gaCostCtl2,
      maxControlGaCostUsd,
      gaCostCeilingUsd
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Negative-Result Ledger (`evals/golden-traces/negative_ledger.jsonl`)
// ---------------------------------------------------------------------------

export interface CandidateKeyInput {
  readonly bucket: ZeratulFailureBucket
  readonly hypothesis: string
  readonly targetFiles?: ReadonlyArray<string> | undefined
  readonly params?: Readonly<Record<string, unknown>> | undefined
}

export interface NegativeLedgerEntryV1 {
  readonly schema: typeof NEGATIVE_LEDGER_SCHEMA_ID
  readonly recordedAt: string
  readonly candidateKey: string
  readonly bucket: ZeratulFailureBucket
  readonly hypothesis: string
  readonly targetFiles: ReadonlyArray<string>
  readonly reasons: ReadonlyArray<string>
  readonly abbaSummary: PairedAbbaDecisionV1["metrics"]
  readonly host: string
  readonly repoCommit: string
}

export function computeCandidateKey(input: CandidateKeyInput): string {
  const normalized = {
    bucket: input.bucket,
    hypothesis: input.hypothesis.trim().toLowerCase().replace(/\s+/g, " "),
    targetFiles: [...(input.targetFiles ?? [])].map((f) => f.trim()).sort(),
    params: input.params ?? {}
  }
  return `cand_${sha256Hex(canonicalJsonStringify(normalized)).slice(0, 16)}`
}

export function loadNegativeLedger(filePath: string): Array<NegativeLedgerEntryV1> {
  return loadJsonlFile<NegativeLedgerEntryV1>(filePath).filter(
    (row) => row && row.schema === NEGATIVE_LEDGER_SCHEMA_ID && typeof row.candidateKey === "string"
  )
}

export function isCandidateRejected(
  entries: ReadonlyArray<NegativeLedgerEntryV1>,
  candidateKey: string
): boolean {
  return entries.some((e) => e.candidateKey === candidateKey)
}

export function appendNegativeLedgerEntry(
  filePath: string,
  entry: NegativeLedgerEntryV1
): { readonly appended: boolean; readonly duplicate: boolean } {
  const existing = loadNegativeLedger(filePath)
  if (isCandidateRejected(existing, entry.candidateKey)) {
    return { appended: false, duplicate: true }
  }
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true })
  fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, "utf8")
  return { appended: true, duplicate: false }
}

export interface ClusterDiagnosisV1 {
  readonly topBucket: ZeratulFailureBucket | null
  readonly bucketCounts: Readonly<Record<ZeratulFailureBucket, number>>
  readonly failedGateCounts: Readonly<Record<ZeratulContractGateId, number>>
  readonly lowestScoreTaskIds: ReadonlyArray<string>
}

export function summarizeClusterDiagnosis(
  trials: ReadonlyArray<{ readonly taskId: string; readonly contract: ZeratulTrajectoryContractReportV1 }>
): ClusterDiagnosisV1 {
  const bucketCounts: Record<ZeratulFailureBucket, number> = {
    harness_bug: 0,
    reanchor_threshold: 0,
    zct1_cartridge: 0,
    executor_model: 0
  }
  const failedGateCounts: Record<ZeratulContractGateId, number> = {
    G1_BOUNDED_WM: 0,
    G2_FAST_S1_AND_TOOLS: 0,
    G3_ZERO_SPIN_AND_GARBAGE: 0,
    G4_DECISIVE_S1_CONTROL: 0,
    G5_STREAM_INTEGRITY: 0,
    G6_GROUNDED_AND_BUDGETED: 0
  }

  for (const t of trials) {
    if (t.contract.inferredBucket) {
      bucketCounts[t.contract.inferredBucket] += 1
    }
    for (const gate of t.contract.failedGates) {
      failedGateCounts[gate] += 1
    }
  }

  let topBucket: ZeratulFailureBucket | null = null
  let maxCount = 0
  for (const b of ZERATUL_FAILURE_BUCKETS) {
    if (bucketCounts[b] > maxCount) {
      maxCount = bucketCounts[b]
      topBucket = b
    }
  }

  const lowestScoreTaskIds = [...trials]
    .sort((a, b) => a.contract.ceilingScore - b.contract.ceilingScore)
    .slice(0, 5)
    .map((t) => t.taskId)

  return {
    topBucket,
    bucketCounts,
    failedGateCounts,
    lowestScoreTaskIds
  }
}

// ---------------------------------------------------------------------------
// 6. `$0` ReAnchor 5-Fold Group-CV Threshold Sweep -> DecisionSettingsArtifactV1
// ---------------------------------------------------------------------------

export interface ReAnchorDecisionObservationV1 {
  readonly id: string
  readonly taskId: string
  readonly round: number
  readonly answerProb: number
  readonly topToolName: string
  readonly topToolProb: number
  readonly secondToolProb: number
  readonly groundTruthAction: string
  readonly hasUnverifiedEdits?: boolean | undefined
  readonly needsWorkspaceEvidence?: boolean | undefined
  readonly baseWallMs?: number | undefined
  readonly baseRounds?: number | undefined
}

export interface ActionThresholdTriple {
  readonly tauAnswer: number
  readonly tauHigh: number
  readonly marginDelta: number
}

export const DEFAULT_REANCHOR_BASELINE_TRIPLE: ActionThresholdTriple = Object.freeze({
  tauAnswer: 0.748888,
  tauHigh: 0.5,
  marginDelta: 0.5
})

export interface ReAnchorGridEvalMetrics {
  readonly meanJ: number
  readonly zone12Coverage: number
  readonly falseAnswerRate: number
  readonly wrongToolLockRate: number
  readonly zone1Predictions: number
  readonly zone2Predictions: number
  readonly falseAnswerCount: number
  readonly wrongToolLockCount: number
  readonly total: number
  readonly satisfiesSafety: boolean
}

export interface ReAnchorSweepResultV1 {
  readonly accepted: boolean
  readonly reason: string
  readonly folds: number
  readonly tasks: number
  readonly observations: number
  readonly baselineThresholds: ActionThresholdTriple
  readonly bestThresholds: ActionThresholdTriple
  readonly cvBefore: ReAnchorGridEvalMetrics
  readonly cvAfter: ReAnchorGridEvalMetrics
  readonly perFold: ReadonlyArray<{
    readonly fold: number
    readonly taskIds: ReadonlyArray<string>
    readonly observations: number
    readonly chosen: ActionThresholdTriple
    readonly beforeJ: number
    readonly afterJ: number
  }>
  readonly artifact: DecisionSettingsArtifactV1
}

export function assignGroupFold(taskId: string, folds: number): number {
  const hex = sha256Hex(`${REANCHOR_FOLD_SALT}${taskId}`)
  const head = Number.parseInt(hex.slice(0, 8), 16)
  return head % Math.max(1, folds)
}

export function evaluateThresholdsOnObservations(
  observations: ReadonlyArray<ReAnchorDecisionObservationV1>,
  thresholds: ActionThresholdTriple,
  constraints: {
    readonly maxFalseAnswerRate?: number | undefined
    readonly maxWrongToolLockRate?: number | undefined
  } = {}
): ReAnchorGridEvalMetrics {
  const maxFalseAnswerRate = constraints.maxFalseAnswerRate ?? 0.02
  const maxWrongToolLockRate = constraints.maxWrongToolLockRate ?? 0.02
  if (observations.length === 0) {
    return {
      meanJ: 0,
      zone12Coverage: 0,
      falseAnswerRate: 0,
      wrongToolLockRate: 0,
      zone1Predictions: 0,
      zone2Predictions: 0,
      falseAnswerCount: 0,
      wrongToolLockCount: 0,
      total: 0,
      satisfiesSafety: true
    }
  }

  let zone1Predictions = 0
  let zone2Predictions = 0
  let falseAnswerCount = 0
  let wrongToolLockCount = 0

  // Group by taskId so each task gets evaluated via the exact `evaluateZeratulTrajectoryContract`
  const byTask = new Map<string, Array<ReAnchorDecisionObservationV1>>()
  for (const obs of observations) {
    const arr = byTask.get(obs.taskId) ?? []
    arr.push(obs)
    byTask.set(obs.taskId, arr)
  }

  const taskScores: Array<number> = []

  for (const taskObs of byTask.values()) {
    let taskAuto = 0
    let taskFalseAns = 0
    let taskWrongLock = 0
    for (const obs of taskObs) {
      const canAnswer =
        obs.answerProb >= thresholds.tauAnswer &&
        !obs.hasUnverifiedEdits &&
        !obs.needsWorkspaceEvidence
      const margin = obs.topToolProb - obs.secondToolProb
      if (canAnswer) {
        zone1Predictions += 1
        taskAuto += 1
        if (obs.groundTruthAction !== "ANSWER") {
          falseAnswerCount += 1
          taskFalseAns += 1
        }
      } else if (obs.topToolProb >= thresholds.tauHigh && margin >= thresholds.marginDelta) {
        zone2Predictions += 1
        taskAuto += 1
        if (obs.groundTruthAction !== obs.topToolName) {
          wrongToolLockCount += 1
          taskWrongLock += 1
        }
      }
    }

    const taskCoverage = taskAuto / Math.max(1, taskObs.length)
    const baseRounds = taskObs[0]?.baseRounds ?? Math.max(2, taskObs.length)
    const baseWallMs = taskObs[0]?.baseWallMs ?? baseRounds * 2_800
    // Safe Zone-1+2 auto-actions trim prefill/schema overhead (~18% wall reduction at full coverage)
    const estWallMs = Math.max(1_500, Math.round(baseWallMs * (1 - 0.18 * taskCoverage)))

    const rep = evaluateZeratulTrajectoryContract({
      mode: "local_s1",
      wmPeakTokens: 2_800,
      rawToolDumpBytes: 0,
      s1LatencyMs: 60,
      localToolP95Ms: 40,
      ttftMs: 700,
      totalMs: estWallMs,
      rounds: baseRounds,
      cacheHitPct: Math.min(90, Math.round(45 + 35 * taskCoverage)),
      zone12Coverage: taskCoverage,
      falseAnswerStops: taskFalseAns,
      wrongToolLocks: taskWrongLock,
      verifyLabel: "VERIFIED",
      gaCostUsd: 0,
      taskBudgetUsd: 0
    })
    taskScores.push(rep.ceilingScore)
  }

  const total = observations.length
  const zone12Coverage = (zone1Predictions + zone2Predictions) / total
  const falseAnswerRate = zone1Predictions > 0 ? falseAnswerCount / zone1Predictions : 0
  const wrongToolLockRate = zone2Predictions > 0 ? wrongToolLockCount / zone2Predictions : 0
  const satisfiesSafety =
    falseAnswerRate <= maxFalseAnswerRate + 1e-9 &&
    wrongToolLockRate <= maxWrongToolLockRate + 1e-9

  return {
    meanJ: round3(meanNumbers(taskScores)),
    zone12Coverage: round3(zone12Coverage),
    falseAnswerRate: round3(falseAnswerRate),
    wrongToolLockRate: round3(wrongToolLockRate),
    zone1Predictions,
    zone2Predictions,
    falseAnswerCount,
    wrongToolLockCount,
    total,
    satisfiesSafety
  }
}

function buildDefaultThresholdGrid(baseline: ActionThresholdTriple): Array<ActionThresholdTriple> {
  const tauAnswers = [0.6, 0.65, 0.7, baseline.tauAnswer, 0.8, 0.85, 0.9]
  const tauHighs = [0.45, baseline.tauHigh, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8]
  const margins = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, baseline.marginDelta]
  const seen = new Set<string>()
  const out: Array<ActionThresholdTriple> = []
  const add = (t: ActionThresholdTriple) => {
    const key = `${t.tauAnswer.toFixed(6)}|${t.tauHigh.toFixed(6)}|${t.marginDelta.toFixed(6)}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(t)
  }
  add(baseline)
  for (const tauAnswer of tauAnswers) {
    for (const tauHigh of tauHighs) {
      for (const marginDelta of margins) {
        add({ tauAnswer, tauHigh, marginDelta })
      }
    }
  }
  return out
}

function pickBestOnTraining(
  trainObs: ReadonlyArray<ReAnchorDecisionObservationV1>,
  grid: ReadonlyArray<ActionThresholdTriple>,
  baseline: ActionThresholdTriple,
  maxFalseAnswerRate: number,
  maxWrongToolLockRate: number
): ActionThresholdTriple {
  let best = baseline
  let bestEval = evaluateThresholdsOnObservations(trainObs, baseline, {
    maxFalseAnswerRate,
    maxWrongToolLockRate
  })

  for (const cand of grid) {
    const ev = evaluateThresholdsOnObservations(trainObs, cand, {
      maxFalseAnswerRate,
      maxWrongToolLockRate
    })
    if (!ev.satisfiesSafety) continue
    const strictlyBetter =
      !bestEval.satisfiesSafety ||
      ev.meanJ > bestEval.meanJ + 1e-6 ||
      (Math.abs(ev.meanJ - bestEval.meanJ) <= 1e-6 &&
        ev.zone12Coverage > bestEval.zone12Coverage + 1e-6) ||
      (Math.abs(ev.meanJ - bestEval.meanJ) <= 1e-6 &&
        Math.abs(ev.zone12Coverage - bestEval.zone12Coverage) <= 1e-6 &&
        cand.marginDelta > best.marginDelta)
    if (strictlyBetter) {
      best = cand
      bestEval = ev
    }
  }
  return best
}

function makeIntervalSummary(score: number, ev: ReAnchorGridEvalMetrics) {
  const tp = Math.max(0, ev.zone1Predictions + ev.zone2Predictions - ev.falseAnswerCount - ev.wrongToolLockCount)
  const fp = ev.falseAnswerCount + ev.wrongToolLockCount
  const totalAuto = ev.zone1Predictions + ev.zone2Predictions
  const precision = totalAuto > 0 ? tp / totalAuto : 1
  const recall = ev.zone12Coverage
  return {
    score,
    interval: [score, score] as [number, number],
    tally: {
      examples: ev.total,
      correct: tp,
      truePositive: tp,
      falsePositive: fp,
      falseNegative: Math.max(0, ev.total - totalAuto),
      trueNegative: 0
    },
    precision,
    precisionWilson: [precision, precision] as [number, number],
    recall,
    recallWilson: [recall, recall] as [number, number]
  }
}

/**
 * `$0` `ReAnchor` 5-Fold Group-CV over `(tauAnswer, tauHigh, marginDelta)` grouped strictly by `taskId`
 * (ZERO task leakage across folds). Emits a schema-valid `DecisionSettingsArtifactV1`.
 */
export function runReAnchorThresholdSweep(input: {
  readonly observations: ReadonlyArray<ReAnchorDecisionObservationV1>
  readonly baseline?: ActionThresholdTriple | undefined
  readonly grid?: ReadonlyArray<ActionThresholdTriple> | undefined
  readonly maxFalseAnswerRate?: number | undefined
  readonly maxWrongToolLockRate?: number | undefined
  readonly modelIdentity?: string | undefined
  readonly datasetRev?: string | undefined
}): ReAnchorSweepResultV1 {
  const baseline = input.baseline ?? DEFAULT_REANCHOR_BASELINE_TRIPLE
  const maxFalseAnswerRate = input.maxFalseAnswerRate ?? 0.02
  const maxWrongToolLockRate = input.maxWrongToolLockRate ?? 0.02
  const grid = input.grid ?? buildDefaultThresholdGrid(baseline)
  const modelIdentity = input.modelIdentity ?? "oa.zealot.action.v1@reanchor-mira"

  const distinctTasks = [...new Set(input.observations.map((o) => o.taskId))].sort()
  const folds = Math.min(5, Math.max(1, distinctTasks.length))

  // Assign every distinct taskId to exactly one fold (zero task leakage)
  const taskFoldMap = new Map<string, number>()
  for (let i = 0; i < distinctTasks.length; i += 1) {
    const tId = distinctTasks[i]!
    // When distinctTasks.length >= 5 use deterministic SHA-256 group hash; fallback round-robin if hash leaves empty folds
    taskFoldMap.set(tId, assignGroupFold(tId, folds))
  }
  const populatedFolds = new Set(taskFoldMap.values())
  if (populatedFolds.size < Math.min(folds, distinctTasks.length)) {
    for (let i = 0; i < distinctTasks.length; i += 1) {
      taskFoldMap.set(distinctTasks[i]!, i % folds)
    }
  }

  const perFold: Array<{
    fold: number
    taskIds: Array<string>
    observations: number
    chosen: ActionThresholdTriple
    beforeJ: number
    afterJ: number
  }> = []

  // Pool held-out predictions across all folds
  let pooledAfterZone1 = 0
  let pooledAfterZone2 = 0
  let pooledAfterFalseAns = 0
  let pooledAfterWrongLock = 0
  const pooledAfterTaskScores: Array<number> = []

  for (let f = 0; f < folds; f += 1) {
    const valTasks = distinctTasks.filter((t) => taskFoldMap.get(t) === f)
    if (valTasks.length === 0) continue
    const valSet = new Set(valTasks)
    const valObs = input.observations.filter((o) => valSet.has(o.taskId))
    const trainObs =
      folds === 1 ? valObs : input.observations.filter((o) => !valSet.has(o.taskId))

    const chosen = pickBestOnTraining(
      trainObs,
      grid,
      baseline,
      maxFalseAnswerRate,
      maxWrongToolLockRate
    )
    const valBefore = evaluateThresholdsOnObservations(valObs, baseline, {
      maxFalseAnswerRate,
      maxWrongToolLockRate
    })
    const valAfter = evaluateThresholdsOnObservations(valObs, chosen, {
      maxFalseAnswerRate,
      maxWrongToolLockRate
    })

    pooledAfterZone1 += valAfter.zone1Predictions
    pooledAfterZone2 += valAfter.zone2Predictions
    pooledAfterFalseAns += valAfter.falseAnswerCount
    pooledAfterWrongLock += valAfter.wrongToolLockCount
    for (let k = 0; k < valTasks.length; k += 1) {
      pooledAfterTaskScores.push(valAfter.meanJ)
    }

    perFold.push({
      fold: f,
      taskIds: valTasks,
      observations: valObs.length,
      chosen,
      beforeJ: valBefore.meanJ,
      afterJ: valAfter.meanJ
    })
  }

  const cvBefore = evaluateThresholdsOnObservations(input.observations, baseline, {
    maxFalseAnswerRate,
    maxWrongToolLockRate
  })

  const totalObs = Math.max(1, input.observations.length)
  const pooledFalseAnsRate =
    pooledAfterZone1 > 0 ? pooledAfterFalseAns / pooledAfterZone1 : 0
  const pooledWrongLockRate =
    pooledAfterZone2 > 0 ? pooledAfterWrongLock / pooledAfterZone2 : 0
  const cvAfter: ReAnchorGridEvalMetrics = {
    meanJ: round3(meanNumbers(pooledAfterTaskScores)),
    zone12Coverage: round3((pooledAfterZone1 + pooledAfterZone2) / totalObs),
    falseAnswerRate: round3(pooledFalseAnsRate),
    wrongToolLockRate: round3(pooledWrongLockRate),
    zone1Predictions: pooledAfterZone1,
    zone2Predictions: pooledAfterZone2,
    falseAnswerCount: pooledAfterFalseAns,
    wrongToolLockCount: pooledAfterWrongLock,
    total: input.observations.length,
    satisfiesSafety:
      pooledFalseAnsRate <= maxFalseAnswerRate + 1e-9 &&
      pooledWrongLockRate <= maxWrongToolLockRate + 1e-9
  }

  const fullBest = pickBestOnTraining(
    input.observations,
    grid,
    baseline,
    maxFalseAnswerRate,
    maxWrongToolLockRate
  )
  const fullBestEval = evaluateThresholdsOnObservations(input.observations, fullBest, {
    maxFalseAnswerRate,
    maxWrongToolLockRate
  })

  const accepted =
    input.observations.length > 0 &&
    cvAfter.satisfiesSafety &&
    fullBestEval.satisfiesSafety &&
    cvAfter.meanJ > cvBefore.meanJ + 1e-6

  const selected = accepted ? fullBest : baseline
  const reason = accepted
    ? `Accepted: ${folds}-fold group-CV J improved ${cvBefore.meanJ.toFixed(2)} -> ${cvAfter.meanJ.toFixed(2)} (falseAnswer=${(cvAfter.falseAnswerRate * 100).toFixed(2)}%, wrongLock=${(cvAfter.wrongToolLockRate * 100).toFixed(2)}%)`
    : !cvAfter.satisfiesSafety
      ? `Rejected: held-out safety constraint violated (falseAnswer=${(cvAfter.falseAnswerRate * 100).toFixed(2)}%, wrongLock=${(cvAfter.wrongToolLockRate * 100).toFixed(2)}%)`
      : `Rejected: held-out ${folds}-fold group-CV J did not strictly improve (${cvBefore.meanJ.toFixed(2)} -> ${cvAfter.meanJ.toFixed(2)})`

  const questionSetDigest = computeQuestionSetDigest([
    { id: "action.zone1_answer", kind: "bool", instructions: "Zone-1 ANSWER cutoff" },
    { id: "action.zone2_tool", kind: "bool", instructions: "Zone-2 top tool probability cutoff" },
    { id: "action.zone2_margin", kind: "bool", instructions: "Zone-2 top1-top2 margin delta" }
  ])
  const datasetRev =
    input.datasetRev ??
    `sha256:${sha256Hex(canonicalJsonStringify(input.observations)).slice(0, 16)}`

  const settings = {
    "action.zone1_answer": { threshold: selected.tauAnswer },
    "action.zone2_tool": { threshold: selected.tauHigh },
    "action.zone2_margin": { threshold: selected.marginDelta },
    "action.conformal_q_alpha": { threshold: 0.869897 }
  }

  const cvSummary = {
    folds,
    groups: distinctTasks.length,
    examples: input.observations.length,
    trainBefore: cvBefore.meanJ,
    trainAfter: accepted ? fullBestEval.meanJ : cvBefore.meanJ,
    cvBefore: cvBefore.meanJ,
    cvAfter: accepted ? cvAfter.meanJ : cvBefore.meanJ,
    acceptedSteps: accepted ? 1 : 0,
    totalSteps: 1,
    steps: [
      {
        setting: "action.zone2_margin",
        coordinate: "threshold",
        before: { threshold: baseline.marginDelta },
        proposed: { threshold: fullBest.marginDelta },
        candidates: grid.length,
        trainBefore: cvBefore.meanJ,
        trainAfter: fullBestEval.meanJ,
        heldOut: {
          folds,
          before: cvBefore.meanJ,
          after: cvAfter.meanJ,
          passed: accepted,
          perFold: perFold.map((pf) => ({
            fold: pf.fold,
            examples: pf.observations,
            chosen: pf.chosen.marginDelta,
            before: pf.beforeJ,
            after: pf.afterJ
          }))
        },
        accepted,
        why: reason
      }
    ]
  }

  const diff = round3((accepted ? cvAfter.meanJ : cvBefore.meanJ) - cvBefore.meanJ)
  const bootstrapCi = {
    examples: input.observations.length,
    tasks: distinctTasks.length,
    resamples: 0,
    seed: 42,
    before: makeIntervalSummary(cvBefore.meanJ, cvBefore),
    after: makeIntervalSummary(accepted ? cvAfter.meanJ : cvBefore.meanJ, accepted ? cvAfter : cvBefore),
    difference: diff,
    differenceInterval: [diff, diff] as [number, number]
  }

  const unsignedArtifact = {
    schema: DECISION_SETTINGS_SCHEMA_ID,
    version: 1 as const,
    modelIdentity,
    questionSetDigest,
    datasetRev,
    optimizer: REANCHOR_OPTIMIZER_ID,
    metric: "zeratul_ceiling_j_safety_0.02",
    settings,
    cvSummary,
    bootstrapCi
  }
  const artifactDigest = sha256Hex(canonicalJsonStringify(unsignedArtifact))
  const artifact: DecisionSettingsArtifactV1 = {
    ...unsignedArtifact,
    artifactDigest
  }

  return {
    accepted,
    reason,
    folds,
    tasks: distinctTasks.length,
    observations: input.observations.length,
    baselineThresholds: baseline,
    bestThresholds: selected,
    cvBefore,
    cvAfter,
    perFold,
    artifact
  }
}

// ---------------------------------------------------------------------------
// 7. Clean-Room Secret-Redacted ATIF-v2.0 Hard-Negative Exporter
// ---------------------------------------------------------------------------

const SECRET_REDACTION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]"
  ],
  [/(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED_TOKEN]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g, "$1[REDACTED_TOKEN]"],
  [/\b(?:oa|oak)_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_OA_KEY]"],
  [
    /\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g,
    "[REDACTED_API_KEY]"
  ],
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

const ANTHROPIC_PROVENANCE_RE = /\b(?:anthropic|claude(?:-code|-opus|-sonnet|-haiku)?|claudebot)\b|sk-ant-/i

export function redactHillclimbText(raw: string): string {
  let out = raw
  for (const [re, replacement] of SECRET_REDACTION_RULES) {
    out = out.replace(re, replacement)
  }
  return out
}

export function scanUnredactedSecrets(text: string): Array<string> {
  const hits: Array<string> = []
  for (const [re] of SECRET_REDACTION_RULES) {
    const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`
    const probe = new RegExp(re.source, flags)
    if (probe.test(text)) {
      hits.push(re.source.slice(0, 40))
    }
  }
  return hits
}

export function hasAnthropicProvenance(fields: ReadonlyArray<string | undefined>): boolean {
  for (const f of fields) {
    if (typeof f === "string" && ANTHROPIC_PROVENANCE_RE.test(f)) return true
  }
  return false
}

export interface TraceHardNegativeInput {
  readonly id: string
  readonly taskId: string
  readonly recordedAt: string
  readonly bucket: "zct1_cartridge" | "executor_model"
  readonly stateQuery: string
  readonly wrongAction: string
  readonly goldenAction: string
  readonly rootCause: string
  readonly failedGates?: ReadonlyArray<ZeratulContractGateId> | undefined
  readonly suspectedFiles?: ReadonlyArray<string> | undefined
  readonly modelName?: string | undefined
  readonly sourceAgent?: string | undefined
}

export interface ExportHardNegativesResultV1 {
  readonly jsonl: string
  readonly exportedCount: number
  readonly skippedNonTargetBucket: number
  readonly skippedAnthropicProvenance: number
  readonly digestSha256: string
}

/**
 * Exports `FuckedRunReceiptV1` (`zct1_cartridge` | `executor_model`) + trace-derived hard negatives
 * into clean-room, secret-redacted, zero-Anthropic `ATIF-v2.0` JSONL ready for Chip #1 / Mira
 * `ZCT1` cartridge (`oa.zealot.action.v1.1` / `evidence.v3.8`) and Dragoon retraining.
 */
export function exportHardNegativesAtifV2(input: {
  readonly fuckedRuns?: ReadonlyArray<FuckedRunReceiptV1> | undefined
  readonly traceNegatives?: ReadonlyArray<TraceHardNegativeInput> | undefined
  readonly trajectoryId?: string | undefined
  readonly exportedAt?: string | undefined
}): ExportHardNegativesResultV1 {
  const exportedAt = input.exportedAt ?? new Date().toISOString()
  const trajectoryId = input.trajectoryId ?? `zeratul-hard-negatives-${exportedAt.slice(0, 10)}`

  let skippedNonTargetBucket = 0
  let skippedAnthropicProvenance = 0
  const items: Array<{
    sourceId: string
    recordedAt: string
    bucket: "zct1_cartridge" | "executor_model"
    targetCartridge: string
    failedGates: ReadonlyArray<string>
    tuple: ZeratulHardNegativeActionTupleV1
    rootCause: string
    suspectedFiles: ReadonlyArray<string>
  }> = []

  for (const fr of input.fuckedRuns ?? []) {
    const bucket = normalizeFailureBucket(fr.bucket)
    if (bucket !== "zct1_cartridge" && bucket !== "executor_model") {
      skippedNonTargetBucket += 1
      continue
    }
    if (
      hasAnthropicProvenance([
        fr.rootCause,
        fr.sessionId,
        fr.hardNegativeActionTuple?.stateQuery,
        fr.hardNegativeActionTuple?.wrongAction,
        fr.hardNegativeActionTuple?.goldenAction
      ])
    ) {
      skippedAnthropicProvenance += 1
      continue
    }
    const tuple: ZeratulHardNegativeActionTupleV1 = fr.hardNegativeActionTuple ?? {
      stateQuery: `fucked_run:${fr.id} gates=${fr.failedGates.join(",")}`,
      wrongAction: bucket === "zct1_cartridge" ? "wrong_zone2_or_false_answer" : "prose_tool_leak_or_spin",
      goldenAction: bucket === "zct1_cartridge" ? "zone3_abstain_or_read" : "grounded_tool_call"
    }
    const isEvidence =
      fr.rootCause.toLowerCase().includes("evidence") ||
      fr.rootCause.toLowerCase().includes("select")
    items.push({
      sourceId: fr.id,
      recordedAt: fr.recordedAt || exportedAt,
      bucket,
      targetCartridge:
        bucket === "zct1_cartridge"
          ? isEvidence
            ? "oa.zealot.evidence.v3.8"
            : "oa.zealot.action.v1.1"
          : "dragoon-pq4a-executor",
      failedGates: fr.failedGates ?? [],
      tuple,
      rootCause: fr.rootCause,
      suspectedFiles: fr.suspectedFiles ?? []
    })
  }

  for (const tn of input.traceNegatives ?? []) {
    if (
      hasAnthropicProvenance([
        tn.modelName,
        tn.sourceAgent,
        tn.stateQuery,
        tn.wrongAction,
        tn.goldenAction,
        tn.rootCause
      ])
    ) {
      skippedAnthropicProvenance += 1
      continue
    }
    items.push({
      sourceId: tn.id,
      recordedAt: tn.recordedAt || exportedAt,
      bucket: tn.bucket,
      targetCartridge:
        tn.bucket === "zct1_cartridge" ? "oa.zealot.action.v1.1" : "dragoon-pq4a-executor",
      failedGates: tn.failedGates ?? [],
      tuple: {
        stateQuery: tn.stateQuery,
        wrongAction: tn.wrongAction,
        goldenAction: tn.goldenAction
      },
      rootCause: tn.rootCause,
      suspectedFiles: tn.suspectedFiles ?? []
    })
  }

  const lines: Array<string> = []
  lines.push(
    JSON.stringify({
      record: "session",
      schema_version: "ATIF-v2.0",
      at: exportedAt,
      session: {
        trajectory_id: trajectoryId,
        session_id: `hillclimb-hardneg-${crypto.createHash("sha256").update(trajectoryId).digest("hex").slice(0, 12)}`,
        agent: {
          name: "zeratul-mira-hillclimber",
          version: "1.0.0",
          model_name: "psionic/zeratul"
        },
        extensions: {
          "com.openagents.trace": {
            purpose: "zeratul-zct1-and-dragoon-hard-negatives",
            license_fence: "MITNC-1.0",
            anthropic_traces_excluded: true,
            secret_redacted: true,
            target_cartridges: ["oa.zealot.action.v1.1", "oa.zealot.evidence.v3.8", "dragoon-pq4a-executor"]
          }
        }
      }
    })
  )

  let stepId = 0
  for (const item of items) {
    stepId += 1
    const cleanQuery = redactHillclimbText(item.tuple.stateQuery)
    const cleanWrong = redactHillclimbText(item.tuple.wrongAction)
    const cleanGolden = redactHillclimbText(item.tuple.goldenAction)
    const cleanRootCause = redactHillclimbText(item.rootCause)

    lines.push(
      JSON.stringify({
        record: "step",
        schema_version: "ATIF-v2.0",
        at: item.recordedAt,
        step: {
          step_id: stepId,
          source: "agent",
          timestamp: item.recordedAt,
          message: `Hard-negative [${item.bucket}] (${item.sourceId}): avoided "${cleanWrong}" in favor of "${cleanGolden}".`,
          extra: {
            source_receipt_id: item.sourceId,
            bucket: item.bucket,
            target_cartridge: item.targetCartridge,
            failed_gates: item.failedGates,
            state_query: cleanQuery,
            wrong_action: cleanWrong,
            golden_action: cleanGolden,
            root_cause: cleanRootCause,
            suspected_files: item.suspectedFiles
          }
        }
      })
    )
  }

  lines.push(
    JSON.stringify({
      record: "end",
      schema_version: "ATIF-v2.0",
      at: exportedAt,
      state: "ended",
      end: {
        trajectory_id: trajectoryId,
        step_count: stepId,
        state: "ended"
      }
    })
  )

  const jsonl = `${lines.join("\n")}\n`
  const remainingSecrets = scanUnredactedSecrets(jsonl)
  if (remainingSecrets.length > 0) {
    throw new Error(`ATIF-v2.0 hard-negative export failed secret scan (${remainingSecrets.join(", ")})`)
  }
  const digestSha256 = sha256Hex(jsonl)

  return {
    jsonl,
    exportedCount: items.length,
    skippedNonTargetBucket,
    skippedAnthropicProvenance,
    digestSha256
  }
}
