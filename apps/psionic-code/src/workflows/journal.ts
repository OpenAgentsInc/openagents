/**
 * Layer 2/3 — Append-only `journal.jsonl` persistence, SHA-256 script integrity verification,
 * deterministic replay hydration, and run inspection for Psionic Code Workflows (#14767).
 *
 * Storage layout:
 *   `<workflowsDir>/<runId>/journal.jsonl`
 *   default `<workflowsDir>` = `~/.openagents/psionic-code/workflows`
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const WORKFLOW_SCRIPT_MODIFIED_ERROR =
  "Workflow script modified since journaled run; pass forceNewRun or revert script"

const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0

export const WorkflowBudgetSchema = Schema.Struct({
  maxTokens: Schema.optionalKey(Schema.Number),
  maxBudgetUsd: Schema.optionalKey(Schema.Number),
  maxWallClockMs: Schema.optionalKey(Schema.Number)
})
export type WorkflowBudget = typeof WorkflowBudgetSchema.Type

export const WorkflowPhaseEndStatusSchema = Schema.Literals([
  "completed",
  "failed",
  "budget_exhausted"
])
export type WorkflowPhaseEndStatus = typeof WorkflowPhaseEndStatusSchema.Type

export const WorkflowAgentStepStatusSchema = Schema.Literals(["completed", "failed", "replayed"])
export type WorkflowAgentStepStatus = typeof WorkflowAgentStepStatusSchema.Type

export const WorkflowBudgetReasonSchema = Schema.Literals([
  "max_tokens",
  "max_budget_usd",
  "max_wall_clock_ms"
])
export type WorkflowBudgetReason = typeof WorkflowBudgetReasonSchema.Type

export const WorkflowRunStatusSchema = Schema.Literals([
  "completed",
  "failed",
  "budget_exhausted",
  "stopped"
])
export type WorkflowRunStatus = typeof WorkflowRunStatusSchema.Type

export const WorkflowJournalRunStartSchema = Schema.Struct({
  type: Schema.Literal("run_start"),
  runId: Schema.NonEmptyString,
  scriptSha256: Schema.NonEmptyString,
  startedAt: Schema.NonEmptyString,
  budget: WorkflowBudgetSchema,
  label: Schema.optionalKey(Schema.String),
  resumed: Schema.optionalKey(Schema.Boolean)
})
export type WorkflowJournalRunStart = typeof WorkflowJournalRunStartSchema.Type

export const WorkflowJournalPhaseStartSchema = Schema.Struct({
  type: Schema.Literal("phase_start"),
  runId: Schema.NonEmptyString,
  phase: Schema.NonEmptyString,
  timestamp: Schema.NonEmptyString
})
export type WorkflowJournalPhaseStart = typeof WorkflowJournalPhaseStartSchema.Type

export const WorkflowJournalPhaseEndSchema = Schema.Struct({
  type: Schema.Literal("phase_end"),
  runId: Schema.NonEmptyString,
  phase: Schema.NonEmptyString,
  status: WorkflowPhaseEndStatusSchema,
  durationMs: Schema.Number,
  timestamp: Schema.NonEmptyString,
  error: Schema.optionalKey(Schema.String)
})
export type WorkflowJournalPhaseEnd = typeof WorkflowJournalPhaseEndSchema.Type

export const WorkflowJournalAgentStepSchema = Schema.Struct({
  type: Schema.Literal("agent_step"),
  runId: Schema.NonEmptyString,
  stepKey: Schema.NonEmptyString,
  inputDigest: Schema.NonEmptyString,
  status: WorkflowAgentStepStatusSchema,
  output: Schema.String,
  tokensUsed: Schema.Number,
  estimatedCostUsd: Schema.Number,
  durationMs: Schema.Number,
  error: Schema.optionalKey(Schema.String),
  mutated: Schema.optionalKey(Schema.Boolean),
  phase: Schema.optionalKey(Schema.String),
  subagentType: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  timestamp: Schema.NonEmptyString
})
export type WorkflowJournalAgentStep = typeof WorkflowJournalAgentStepSchema.Type

export const WorkflowJournalBudgetExhaustedSchema = Schema.Struct({
  type: Schema.Literal("budget_exhausted"),
  runId: Schema.NonEmptyString,
  reason: WorkflowBudgetReasonSchema,
  tokensUsed: Schema.Number,
  estimatedCostUsd: Schema.Number,
  elapsedMs: Schema.Number,
  limit: Schema.Number,
  stepKey: Schema.optionalKey(Schema.String),
  timestamp: Schema.NonEmptyString
})
export type WorkflowJournalBudgetExhausted = typeof WorkflowJournalBudgetExhaustedSchema.Type

export const WorkflowJournalRunEndSchema = Schema.Struct({
  type: Schema.Literal("run_end"),
  runId: Schema.NonEmptyString,
  status: WorkflowRunStatusSchema,
  finishedAt: Schema.NonEmptyString,
  durationMs: Schema.Number,
  totalTokensUsed: Schema.Number,
  totalEstimatedCostUsd: Schema.Number,
  stepsExecuted: Schema.Number,
  stepsReplayed: Schema.Number,
  output: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String)
})
export type WorkflowJournalRunEnd = typeof WorkflowJournalRunEndSchema.Type

export const WorkflowJournalRecordSchema = Schema.Union([
  WorkflowJournalRunStartSchema,
  WorkflowJournalPhaseStartSchema,
  WorkflowJournalPhaseEndSchema,
  WorkflowJournalAgentStepSchema,
  WorkflowJournalBudgetExhaustedSchema,
  WorkflowJournalRunEndSchema
])
export type WorkflowJournalRecord = typeof WorkflowJournalRecordSchema.Type

const decodeJournalRecordOption = Schema.decodeUnknownOption(WorkflowJournalRecordSchema)

export interface WorkflowStorageOptions {
  readonly workflowsDir?: string | undefined
  readonly homeDir?: string | undefined
}

export function resolveDefaultWorkflowsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "workflows")
}

export function resolveWorkflowsRoot(options: WorkflowStorageOptions = {}): string {
  if (options.workflowsDir && options.workflowsDir.trim().length > 0) {
    return path.resolve(options.workflowsDir)
  }
  return resolveDefaultWorkflowsDir(options.homeDir)
}

export function sanitizeWorkflowRunId(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]/g, "_")
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid workflow runId '${raw}'.`)
  }
  return cleaned.slice(0, 96)
}

export function generateWorkflowRunId(): string {
  const ts = Date.now().toString(36)
  const rand = crypto.randomBytes(4).toString("hex")
  return `wf_${ts}_${rand}`
}

export function resolveWorkflowRunDir(runId: string, options: WorkflowStorageOptions = {}): string {
  const root = resolveWorkflowsRoot(options)
  const safeId = sanitizeWorkflowRunId(runId)
  return path.join(root, safeId)
}

export function resolveWorkflowJournalPath(
  runId: string,
  options: WorkflowStorageOptions = {}
): string {
  return path.join(resolveWorkflowRunDir(runId, options), "journal.jsonl")
}

export function computeScriptSha256(script: string): string {
  return crypto.createHash("sha256").update(script, "utf8").digest("hex")
}

function canonicalizeForDigest(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === "boolean" || typeof value === "string") return value
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value)
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeForDigest)
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
    for (const [k, v] of entries) {
      out[k] = canonicalizeForDigest(v)
    }
    return out
  }
  return String(value)
}

export function computeInputDigest(input: unknown): string {
  const canonical = JSON.stringify(canonicalizeForDigest(input))
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex")
}

export function makeReplayCacheKey(stepKey: string, inputDigest: string): string {
  return `${stepKey}::${inputDigest}`
}

/**
 * Append a single validated `WorkflowJournalRecord` line to `journal.jsonl` with
 * restricted `0o700` directory and `0o600` file permissions.
 */
export function appendWorkflowJournalRecord(
  journalPath: string,
  record: WorkflowJournalRecord
): void {
  const validated = decodeJournalRecordOption(record)
  if (Option.isNone(validated)) {
    throw new Error(`Refused to append invalid workflow journal record (type=${record.type}).`)
  }
  const dir = path.dirname(journalPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const line = `${JSON.stringify(validated.value)}\n`
  const fd = fs.openSync(
    journalPath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | OPEN_NOFOLLOW,
    0o600
  )
  try {
    fs.writeSync(fd, line, undefined, "utf8")
    try {
      fs.fchmodSync(fd, 0o600)
    } catch {
      // Best-effort on platforms without POSIX fchmod
    }
  } finally {
    fs.closeSync(fd)
  }
}

export type ReadWorkflowJournalResult =
  | {
      readonly ok: true
      readonly journalPath: string
      readonly records: ReadonlyArray<WorkflowJournalRecord>
    }
  | {
      readonly ok: false
      readonly journalPath: string
      readonly error: string
    }

/**
 * Read and strictly validate every NDJSON record in a workflow's `journal.jsonl`.
 */
export function readWorkflowJournal(journalPath: string): ReadWorkflowJournalResult {
  let fd: number | null = null
  let raw: string
  try {
    fd = fs.openSync(journalPath, fs.constants.O_RDONLY | OPEN_NOFOLLOW)
    const st = fs.fstatSync(fd)
    if (!st.isFile()) {
      return { ok: false, journalPath, error: `Workflow journal is not a regular file: ${journalPath}` }
    }
    raw = fs.readFileSync(fd, "utf8")
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "ENOENT") {
      return { ok: false, journalPath, error: `Workflow journal not found: ${journalPath}` }
    }
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, journalPath, error: `Failed to read workflow journal: ${detail}` }
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close errors
      }
    }
  }

  const lines = raw.split(/\r?\n/)
  const records: Array<WorkflowJournalRecord> = []
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]?.trim() ?? ""
    if (trimmed.length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        journalPath,
        error: `Corrupted JSON on line ${i + 1} of workflow journal '${journalPath}': ${detail}`
      }
    }
    const decoded = decodeJournalRecordOption(parsed)
    if (Option.isNone(decoded)) {
      return {
        ok: false,
        journalPath,
        error: `Invalid schema on line ${i + 1} of workflow journal '${journalPath}'.`
      }
    }
    records.push(decoded.value)
  }

  return { ok: true, journalPath, records }
}

export interface HydratedWorkflowReplayState {
  readonly runId: string
  readonly journalPath: string
  readonly scriptSha256: string
  readonly records: ReadonlyArray<WorkflowJournalRecord>
  readonly completedSteps: ReadonlyMap<string, WorkflowJournalAgentStep>
}

export type LoadWorkflowReplayResult =
  | { readonly ok: true; readonly state: HydratedWorkflowReplayState }
  | {
      readonly ok: false
      readonly error: string
      readonly code: "not_found" | "corrupt_journal" | "script_mismatch"
    }

/**
 * Load and validate an existing workflow `journal.jsonl` for resume:
 * - Verifies `run_start` exists and `scriptSha256` matches the submitted script (fail-closed!).
 * - Hydrates a deterministic replay table keyed by `(stepKey, inputDigest)` for all completed
 *   `agent_step` entries so unchanged completed steps replay with 0 duplicate model calls.
 */
export function loadWorkflowReplayState(input: {
  readonly resumeRunId: string
  readonly script: string
  readonly workflowsDir?: string | undefined
  readonly homeDir?: string | undefined
}): LoadWorkflowReplayResult {
  let journalPath: string
  try {
    journalPath = resolveWorkflowJournalPath(input.resumeRunId, {
      workflowsDir: input.workflowsDir,
      homeDir: input.homeDir
    })
  } catch (err) {
    return {
      ok: false,
      code: "not_found",
      error: err instanceof Error ? err.message : String(err)
    }
  }

  const read = readWorkflowJournal(journalPath)
  if (!read.ok) {
    return {
      ok: false,
      code: read.error.includes("not found") ? "not_found" : "corrupt_journal",
      error: read.error
    }
  }

  const runStart = read.records.find(
    (r): r is WorkflowJournalRunStart => r.type === "run_start"
  )
  if (!runStart) {
    return {
      ok: false,
      code: "corrupt_journal",
      error: `Workflow journal '${journalPath}' is missing an initial 'run_start' record.`
    }
  }

  const submittedSha256 = computeScriptSha256(input.script)
  if (runStart.scriptSha256 !== submittedSha256) {
    return {
      ok: false,
      code: "script_mismatch",
      error: `${WORKFLOW_SCRIPT_MODIFIED_ERROR} (journal=${runStart.scriptSha256.slice(0, 12)}, submitted=${submittedSha256.slice(0, 12)}).`
    }
  }

  const completedSteps = new Map<string, WorkflowJournalAgentStep>()
  for (const rec of read.records) {
    if (rec.type === "agent_step" && rec.status === "completed") {
      completedSteps.set(makeReplayCacheKey(rec.stepKey, rec.inputDigest), rec)
    }
  }

  return {
    ok: true,
    state: {
      runId: runStart.runId,
      journalPath,
      scriptSha256: runStart.scriptSha256,
      records: read.records,
      completedSteps
    }
  }
}

export interface WorkflowRunSummary {
  readonly runId: string
  readonly label?: string | undefined
  readonly status: WorkflowRunStatus | "running"
  readonly scriptSha256: string
  readonly startedAt: string
  readonly finishedAt?: string | undefined
  readonly durationMs?: number | undefined
  readonly phases: ReadonlyArray<string>
  readonly completedSteps: number
  readonly failedSteps: number
  readonly replayedSteps: number
  readonly totalTokensUsed: number
  readonly totalEstimatedCostUsd: number
  readonly journalPath: string
}

export interface WorkflowRunInspection {
  readonly summary: WorkflowRunSummary
  readonly budget: WorkflowBudget
  readonly records: ReadonlyArray<WorkflowJournalRecord>
  readonly steps: ReadonlyArray<WorkflowJournalAgentStep>
  readonly budgetExhausted?: WorkflowJournalBudgetExhausted | undefined
  readonly lastRunEnd?: WorkflowJournalRunEnd | undefined
}

export function inspectWorkflowRun(
  runId: string,
  options: WorkflowStorageOptions = {}
): WorkflowRunInspection | undefined {
  let journalPath: string
  try {
    journalPath = resolveWorkflowJournalPath(runId, options)
  } catch {
    return undefined
  }
  const read = readWorkflowJournal(journalPath)
  if (!read.ok || read.records.length === 0) return undefined

  const firstStart = read.records.find(
    (r): r is WorkflowJournalRunStart => r.type === "run_start"
  )
  if (!firstStart) return undefined

  const phases: Array<string> = []
  const seenPhases = new Set<string>()
  const steps: Array<WorkflowJournalAgentStep> = []
  let completedSteps = 0
  let failedSteps = 0
  let replayedSteps = 0
  let sumTokens = 0
  let sumCost = 0
  let lastRunEnd: WorkflowJournalRunEnd | undefined
  let lastBudgetExhausted: WorkflowJournalBudgetExhausted | undefined
  let latestLabel = firstStart.label
  let latestBudget = firstStart.budget

  for (const rec of read.records) {
    if (rec.type === "run_start") {
      if (rec.label) latestLabel = rec.label
      latestBudget = rec.budget
      lastRunEnd = undefined
    } else if (rec.type === "phase_start") {
      if (!seenPhases.has(rec.phase)) {
        seenPhases.add(rec.phase)
        phases.push(rec.phase)
      }
    } else if (rec.type === "agent_step") {
      steps.push(rec)
      if (rec.status === "completed") completedSteps += 1
      else if (rec.status === "failed") failedSteps += 1
      else if (rec.status === "replayed") replayedSteps += 1
      sumTokens += rec.tokensUsed
      sumCost += rec.estimatedCostUsd
    } else if (rec.type === "budget_exhausted") {
      lastBudgetExhausted = rec
    } else if (rec.type === "run_end") {
      lastRunEnd = rec
    }
  }

  const summary: WorkflowRunSummary = {
    runId: firstStart.runId,
    ...(latestLabel !== undefined ? { label: latestLabel } : {}),
    status: lastRunEnd ? lastRunEnd.status : "running",
    scriptSha256: firstStart.scriptSha256,
    startedAt: firstStart.startedAt,
    ...(lastRunEnd ? { finishedAt: lastRunEnd.finishedAt, durationMs: lastRunEnd.durationMs } : {}),
    phases,
    completedSteps,
    failedSteps,
    replayedSteps,
    totalTokensUsed: sumTokens,
    totalEstimatedCostUsd: Math.round(sumCost * 1_000_000_000) / 1_000_000_000,
    journalPath
  }

  return {
    summary,
    budget: latestBudget,
    records: read.records,
    steps,
    ...(lastBudgetExhausted ? { budgetExhausted: lastBudgetExhausted } : {}),
    ...(lastRunEnd ? { lastRunEnd } : {})
  }
}

export function listWorkflowRuns(
  options: WorkflowStorageOptions = {}
): ReadonlyArray<WorkflowRunSummary> {
  const root = resolveWorkflowsRoot(options)
  let entries: Array<fs.Dirent>
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }

  const summaries: Array<WorkflowRunSummary> = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const inspected = inspectWorkflowRun(entry.name, options)
    if (inspected) {
      summaries.push(inspected.summary)
    }
  }

  summaries.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  return summaries
}

export function formatWorkflowRunsList(runs: ReadonlyArray<WorkflowRunSummary>): string {
  if (runs.length === 0) {
    return "No workflow runs recorded yet. Invoke the `workflow` tool (or load the `workflow-authoring` skill) to run a deterministic replayable workflow."
  }
  const lines: Array<string> = [`Workflow runs (${runs.length}):`]
  for (const run of runs) {
    const labelPart = run.label ? ` — ${run.label}` : ""
    const phasePart = run.phases.length > 0 ? ` phases=[${run.phases.join(", ")}]` : ""
    const stepPart = `${run.completedSteps} ok${run.replayedSteps > 0 ? `/${run.replayedSteps} replay` : ""}${run.failedSteps > 0 ? `/${run.failedSteps} fail` : ""}`
    const tokPart = `${run.totalTokensUsed.toLocaleString("en-US")} tok`
    const costPart = `$${run.totalEstimatedCostUsd.toFixed(4)}`
    lines.push(
      `  • ${run.runId} [${run.status}] (${stepPart} · ${tokPart} · ${costPart})${phasePart}${labelPart}`
    )
    lines.push(`      journal: ${run.journalPath}`)
  }
  lines.push("")
  lines.push("Commands: /workflows [list | inspect <runId>]")
  return lines.join("\n")
}

export function formatWorkflowRunInspection(inspection: WorkflowRunInspection): string {
  const { summary, budget, steps, budgetExhausted, lastRunEnd } = inspection
  const lines: Array<string> = [
    `Workflow run: ${summary.runId}${summary.label ? ` (${summary.label})` : ""}`,
    `Status:       ${summary.status}`,
    `Script SHA:   ${summary.scriptSha256}`,
    `Started:      ${summary.startedAt}`,
    ...(summary.finishedAt ? [`Finished:     ${summary.finishedAt}`] : []),
    ...(summary.durationMs !== undefined ? [`Duration:     ${summary.durationMs}ms`] : []),
    `Journal:      ${summary.journalPath}`,
    `Totals:       ${summary.completedSteps} completed, ${summary.replayedSteps} replayed, ${summary.failedSteps} failed · ${summary.totalTokensUsed.toLocaleString("en-US")} tok · $${summary.totalEstimatedCostUsd.toFixed(6)}`
  ]

  const budgetParts: Array<string> = []
  if (budget.maxTokens !== undefined) budgetParts.push(`maxTokens=${budget.maxTokens}`)
  if (budget.maxBudgetUsd !== undefined) budgetParts.push(`maxBudgetUsd=$${budget.maxBudgetUsd}`)
  if (budget.maxWallClockMs !== undefined) budgetParts.push(`maxWallClockMs=${budget.maxWallClockMs}ms`)
  if (budgetParts.length > 0) {
    lines.push(`Budget:       ${budgetParts.join(", ")}`)
  }

  if (summary.phases.length > 0) {
    lines.push(`Phases:       ${summary.phases.join(" -> ")}`)
  }

  if (budgetExhausted) {
    lines.push(
      `Budget halt:  ${budgetExhausted.reason} (limit=${budgetExhausted.limit}, tokens=${budgetExhausted.tokensUsed}, cost=$${budgetExhausted.estimatedCostUsd.toFixed(6)}, elapsed=${budgetExhausted.elapsedMs}ms)`
    )
  }

  if (steps.length > 0) {
    lines.push("")
    lines.push(`Steps (${steps.length}):`)
    for (const step of steps) {
      const phaseTag = step.phase ? ` [${step.phase}]` : ""
      const preview = step.output.replace(/\s+/g, " ").trim().slice(0, 72)
      lines.push(
        `  • ${step.stepKey}${phaseTag} ${step.status} (${step.tokensUsed} tok · $${step.estimatedCostUsd.toFixed(6)} · ${step.durationMs}ms) — ${preview || step.error || "(empty)"}`
      )
    }
  }

  if (lastRunEnd?.error) {
    lines.push("")
    lines.push(`Error: ${lastRunEnd.error}`)
  }

  return lines.join("\n")
}
