/**
 * Two-stage independent verification model for `/goal`, Routines, and autonomous
 * Project threads (`OpenAgentsInc/openagents.com#14`).
 *
 * Shared across the control plane (`GoalVerifier`, `SessionHub`, `ProjectLifecycle`,
 * `ProjectCoordinator`, `apiRoutes`), wire/snapshot folding (`wire.ts`, `cloud-wire.ts`),
 * and quiet under-message `(i)` receipt drill-down (`src/ui/ai/Message.ts`).
 *
 * Zero Node-only imports so it runs identically in browser bundles, SSR, Vercel
 * serverless functions, and Vitest.
 */
import { Schema } from "effect"
import {
  reconcileSideEffects,
  sha256Hex,
  type SideEffectLedger,
  type SideEffectLedgerEntry
} from "./side-effect-outbox.ts"

export const GOAL_VERIFICATION_RECEIPT_KIND = "goal_verification_receipt" as const
export const GOAL_STATE_EVENT_KIND = "goal_state" as const

export const DEFAULT_GOAL_MAX_ITERATIONS = 3
export const MAX_GOAL_ITERATIONS = 12

export const GoalStatus = Schema.Literals([
  "active",
  "auditing",
  "complete",
  "blocked",
  "budget_limited",
  "failed"
])
export type GoalStatus = typeof GoalStatus.Type

export const GoalSource = Schema.Literals([
  "slash_goal",
  "routine",
  "project_thread",
  "autonomous"
])
export type GoalSource = typeof GoalSource.Type

export const GoalSpecInput = Schema.Struct({
  goalId: Schema.optional(Schema.String),
  objective: Schema.String,
  source: Schema.optional(GoalSource),
  verifyCommand: Schema.optional(Schema.String),
  expectedBranch: Schema.optional(Schema.String),
  expectedFiles: Schema.optional(Schema.Array(Schema.String)),
  requirePushed: Schema.optional(Schema.Boolean),
  requireActionReceipts: Schema.optional(Schema.Boolean),
  acceptanceCriteria: Schema.optional(Schema.Array(Schema.String)),
  maxIterations: Schema.optional(Schema.Number),
  budgetUsd: Schema.optional(Schema.Number),
  maxTurns: Schema.optional(Schema.Number),
  routineId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String)
})
export type GoalSpecInput = typeof GoalSpecInput.Type

export const GoalSpec = Schema.Struct({
  goalId: Schema.String,
  objective: Schema.String,
  source: Schema.optional(GoalSource),
  verifyCommand: Schema.optional(Schema.String),
  expectedBranch: Schema.optional(Schema.String),
  expectedFiles: Schema.optional(Schema.Array(Schema.String)),
  requirePushed: Schema.optional(Schema.Boolean),
  requireActionReceipts: Schema.optional(Schema.Boolean),
  acceptanceCriteria: Schema.optional(Schema.Array(Schema.String)),
  maxIterations: Schema.Number,
  budgetUsd: Schema.optional(Schema.Number),
  maxTurns: Schema.optional(Schema.Number),
  routineId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String)
})
export type GoalSpec = typeof GoalSpec.Type

export const OracleCheckKind = Schema.Literals([
  "verify_command",
  "git_state",
  "file_exists",
  "action_receipts"
])
export type OracleCheckKind = typeof OracleCheckKind.Type

export const OracleCheckReceipt = Schema.Struct({
  receiptId: Schema.String,
  kind: OracleCheckKind,
  label: Schema.String,
  passed: Schema.Boolean,
  summary: Schema.String,
  command: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
  durationMs: Schema.optional(Schema.Number),
  outputTail: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  headSha: Schema.optional(Schema.String),
  remoteSha: Schema.optional(Schema.String),
  pushed: Schema.optional(Schema.Boolean),
  dirtyFiles: Schema.optional(Schema.Array(Schema.String)),
  filePath: Schema.optional(Schema.String),
  fileSizeBytes: Schema.optional(Schema.Number),
  missingClaims: Schema.optional(Schema.Array(Schema.String)),
  committedReceiptIds: Schema.optional(Schema.Array(Schema.String))
})
export type OracleCheckReceipt = typeof OracleCheckReceipt.Type

export const StageAResult = Schema.Struct({
  passed: Schema.Boolean,
  checks: Schema.Array(OracleCheckReceipt),
  failureChecklist: Schema.Array(Schema.String),
  durationMs: Schema.Number,
  checkedAt: Schema.Number
})
export type StageAResult = typeof StageAResult.Type

export const StageBVerdict = Schema.Literals(["approved", "rejected"])
export type StageBVerdict = typeof StageBVerdict.Type

export const StageBResult = Schema.Struct({
  receiptId: Schema.String,
  verdict: StageBVerdict,
  citedReceipts: Schema.Array(Schema.String),
  validCitedReceipts: Schema.optional(Schema.Array(Schema.String)),
  failureChecklist: Schema.Array(Schema.String),
  summary: Schema.String,
  readOnlyEnforced: Schema.Boolean,
  verifierModel: Schema.optional(Schema.String),
  failClosedReason: Schema.optional(Schema.String),
  durationMs: Schema.Number,
  verifiedAt: Schema.Number
})
export type StageBResult = typeof StageBResult.Type

export const GoalVerificationReport = Schema.Struct({
  kind: Schema.Literal(GOAL_VERIFICATION_RECEIPT_KIND),
  goalId: Schema.String,
  turnId: Schema.optional(Schema.String),
  iteration: Schema.Number,
  maxIterations: Schema.Number,
  status: GoalStatus,
  objective: Schema.optional(Schema.String),
  stageA: StageAResult,
  stageB: Schema.optional(StageBResult),
  failureChecklist: Schema.Array(Schema.String),
  verifiedAt: Schema.Number
})
export type GoalVerificationReport = typeof GoalVerificationReport.Type

export interface GoalLifecycleState {
  readonly spec: GoalSpec
  readonly status: GoalStatus
  readonly iteration: number
  readonly turnsUsed: number
  readonly spentUsd: number
  readonly reason?: string | undefined
  readonly lastReport?: GoalVerificationReport | undefined
  readonly updatedAt: number
}

export interface GoalVerificationTurnEventEnvelope {
  readonly kind: "unknown"
  readonly stopReason: typeof GOAL_VERIFICATION_RECEIPT_KIND
  readonly toolId: string
  readonly toolName: string
  readonly toolArgs: string
  readonly text: string
  readonly failed: boolean
  readonly createdAtMs: number
}

// ---- Redaction & normalization helpers ----

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:sk-[a-zA-Z0-9_-]{16,})\b/g, "[REDACTED_KEY]"],
  [/\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[a-zA-Z0-9_]{12,}\b/g, "[REDACTED_GH_TOKEN]"],
  [/\b(?:AIza[0-9A-Za-z_-]{20,})\b/g, "[REDACTED_API_KEY]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED_TOKEN]"],
  [/((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, "$1[REDACTED]"]
]

export const redactSensitiveText = (raw: string, maxChars = 2000): string => {
  let out = raw
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  if (out.length <= maxChars) return out
  return `…${out.slice(out.length - maxChars)}`
}

export const clampMaxIterations = (raw: number | undefined): number => {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_GOAL_MAX_ITERATIONS
  }
  return Math.max(1, Math.min(MAX_GOAL_ITERATIONS, Math.floor(raw)))
}

export const makeGoalId = (objective: string, salt?: string): string => {
  const seed = `${objective.trim()}:${salt ?? Date.now().toString(36)}`
  return `goal_${sha256Hex(seed).slice(0, 16)}`
}

export const normalizeGoalSpec = (
  input: GoalSpecInput,
  defaults?: {
    readonly source?: GoalSource | undefined
    readonly projectId?: string | undefined
    readonly routineId?: string | undefined
    readonly expectedBranch?: string | undefined
    readonly cwd?: string | undefined
  }
): GoalSpec => {
  const objective = input.objective.trim()
  const goalId =
    typeof input.goalId === "string" && input.goalId.trim().length > 0
      ? input.goalId.trim()
      : makeGoalId(objective)
  const source = input.source ?? defaults?.source
  const verifyCommand =
    typeof input.verifyCommand === "string" && input.verifyCommand.trim().length > 0
      ? input.verifyCommand.trim()
      : undefined
  const expectedBranch =
    typeof input.expectedBranch === "string" && input.expectedBranch.trim().length > 0
      ? input.expectedBranch.trim()
      : defaults?.expectedBranch && defaults.expectedBranch.trim().length > 0
        ? defaults.expectedBranch.trim()
        : undefined
  const expectedFiles =
    Array.isArray(input.expectedFiles)
      ? Array.from(
          new Set(
            input.expectedFiles
              .map((f) => f.trim())
              .filter((f) => f.length > 0)
          )
        )
      : undefined
  const acceptanceCriteria =
    Array.isArray(input.acceptanceCriteria)
      ? input.acceptanceCriteria.map((c) => c.trim()).filter((c) => c.length > 0)
      : undefined
  const maxIterations = clampMaxIterations(input.maxIterations)
  const budgetUsd =
    typeof input.budgetUsd === "number" && Number.isFinite(input.budgetUsd) && input.budgetUsd > 0
      ? input.budgetUsd
      : undefined
  const maxTurns =
    typeof input.maxTurns === "number" && Number.isFinite(input.maxTurns) && input.maxTurns >= 1
      ? Math.floor(input.maxTurns)
      : undefined
  const routineId =
    typeof input.routineId === "string" && input.routineId.trim().length > 0
      ? input.routineId.trim()
      : defaults?.routineId
  const projectId =
    typeof input.projectId === "string" && input.projectId.trim().length > 0
      ? input.projectId.trim()
      : defaults?.projectId
  const cwd =
    typeof input.cwd === "string" && input.cwd.trim().length > 0
      ? input.cwd.trim()
      : defaults?.cwd

  return {
    goalId,
    objective,
    ...(source !== undefined ? { source } : {}),
    ...(verifyCommand !== undefined ? { verifyCommand } : {}),
    ...(expectedBranch !== undefined ? { expectedBranch } : {}),
    ...(expectedFiles !== undefined && expectedFiles.length > 0 ? { expectedFiles } : {}),
    ...(input.requirePushed === true ? { requirePushed: true } : {}),
    ...(input.requireActionReceipts === true ? { requireActionReceipts: true } : {}),
    ...(acceptanceCriteria !== undefined && acceptanceCriteria.length > 0
      ? { acceptanceCriteria }
      : {}),
    maxIterations,
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(routineId !== undefined ? { routineId } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(cwd !== undefined ? { cwd } : {})
  }
}

// ---- `/goal` slash command & inline directive parser ----

export type ParsedGoalCommand =
  | { readonly kind: "start"; readonly spec: GoalSpec }
  | { readonly kind: "clear" | "status" | "pause" | "resume" }

const GOAL_CLEAR_WORDS = new Set(["clear", "stop", "off", "reset", "none", "cancel"])

const tokenizeShellStyle = (raw: string): Array<string> => {
  const tokens: Array<string> = []
  let cur = ""
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (escaped) {
      cur += ch
      escaped = false
      continue
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true
      continue
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null
      } else {
        cur += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur)
        cur = ""
      }
      continue
    }
    cur += ch
  }
  if (cur.length > 0) tokens.push(cur)
  return tokens
}

export const extractGoalDirectives = (
  raw: string
): {
  readonly objective: string
  readonly verifyCommand?: string | undefined
  readonly expectedBranch?: string | undefined
  readonly expectedFiles?: ReadonlyArray<string> | undefined
  readonly requirePushed?: boolean | undefined
  readonly requireActionReceipts?: boolean | undefined
  readonly acceptanceCriteria?: ReadonlyArray<string> | undefined
  readonly maxIterations?: number | undefined
  readonly budgetUsd?: number | undefined
  readonly maxTurns?: number | undefined
} => {
  const tokens = tokenizeShellStyle(raw.trim())
  const objectiveParts: Array<string> = []
  let verifyCommand: string | undefined
  let expectedBranch: string | undefined
  const expectedFiles: Array<string> = []
  let requirePushed = false
  let requireActionReceipts = false
  const acceptanceCriteria: Array<string> = []
  let maxIterations: number | undefined
  let budgetUsd: number | undefined
  let maxTurns: number | undefined

  const readArg = (idx: number, eqVal: string | undefined): { readonly val: string | undefined; readonly advance: number } => {
    if (eqVal !== undefined) return { val: eqVal, advance: 0 }
    if (idx + 1 < tokens.length) return { val: tokens[idx + 1], advance: 1 }
    return { val: undefined, advance: 0 }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    const eqIdx = tok.startsWith("--") ? tok.indexOf("=") : -1
    const flag = eqIdx > 0 ? tok.slice(0, eqIdx).toLowerCase() : tok.toLowerCase()
    const eqVal = eqIdx > 0 ? tok.slice(eqIdx + 1) : undefined

    if (flag === "--verify" || flag === "--verify-command") {
      const { val, advance } = readArg(i, eqVal)
      if (val && val.trim().length > 0) verifyCommand = val.trim()
      i += advance
      continue
    }
    if (flag === "--branch" || flag === "--expected-branch") {
      const { val, advance } = readArg(i, eqVal)
      if (val && val.trim().length > 0) expectedBranch = val.trim()
      i += advance
      continue
    }
    if (flag === "--files" || flag === "--expected-files" || flag === "--file") {
      const { val, advance } = readArg(i, eqVal)
      if (val) {
        for (const item of val.split(",")) {
          const clean = item.trim()
          if (clean.length > 0) expectedFiles.push(clean)
        }
      }
      i += advance
      continue
    }
    if (flag === "--require-pushed" || flag === "--pushed") {
      requirePushed = true
      continue
    }
    if (flag === "--require-receipts" || flag === "--require-action-receipts") {
      requireActionReceipts = true
      continue
    }
    if (flag === "--criteria" || flag === "--criterion" || flag === "--acceptance") {
      const { val, advance } = readArg(i, eqVal)
      if (val && val.trim().length > 0) {
        for (const piece of val.split(";")) {
          const clean = piece.trim()
          if (clean.length > 0) acceptanceCriteria.push(clean)
        }
      }
      i += advance
      continue
    }
    if (flag === "--max-iterations") {
      const { val, advance } = readArg(i, eqVal)
      if (val) {
        const parsed = Number(val)
        if (Number.isFinite(parsed) && parsed >= 1) maxIterations = Math.floor(parsed)
      }
      i += advance
      continue
    }
    if (flag === "--budget" || flag === "--budget-usd") {
      const { val, advance } = readArg(i, eqVal)
      if (val) {
        const parsed = Number(val.replace(/^\$/, ""))
        if (Number.isFinite(parsed) && parsed > 0) budgetUsd = parsed
      }
      i += advance
      continue
    }
    if (flag === "--max-turns") {
      const { val, advance } = readArg(i, eqVal)
      if (val) {
        const parsed = Number(val)
        if (Number.isFinite(parsed) && parsed >= 1) maxTurns = Math.floor(parsed)
      }
      i += advance
      continue
    }

    objectiveParts.push(tok)
  }

  return {
    objective: objectiveParts.join(" ").trim(),
    ...(verifyCommand !== undefined ? { verifyCommand } : {}),
    ...(expectedBranch !== undefined ? { expectedBranch } : {}),
    ...(expectedFiles.length > 0 ? { expectedFiles } : {}),
    ...(requirePushed ? { requirePushed: true } : {}),
    ...(requireActionReceipts ? { requireActionReceipts: true } : {}),
    ...(acceptanceCriteria.length > 0 ? { acceptanceCriteria } : {}),
    ...(maxIterations !== undefined ? { maxIterations } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {})
  }
}

/**
 * Parses a `/goal ...` user prompt aligned with `apps/openagents-desktop/page/goal.coax`.
 * Returns `null` for ordinary non-`/goal` prompts.
 */
export const parseGoalCommand = (
  rawTask: string,
  defaults?: {
    readonly source?: GoalSource | undefined
    readonly projectId?: string | undefined
    readonly routineId?: string | undefined
    readonly expectedBranch?: string | undefined
    readonly cwd?: string | undefined
  }
): ParsedGoalCommand | null => {
  const trimmed = rawTask.trim()
  if (!/^\/goal(?:\s|$)/i.test(trimmed)) return null
  const rest = trimmed.slice(5).trim()
  if (rest.length === 0) return { kind: "status" }

  const lower = rest.toLowerCase()
  if (GOAL_CLEAR_WORDS.has(lower)) return { kind: "clear" }
  if (lower === "status") return { kind: "status" }
  if (lower === "pause") return { kind: "pause" }
  if (lower === "resume") return { kind: "resume" }

  const extracted = extractGoalDirectives(rest)
  const objective = extracted.objective.length > 0 ? extracted.objective : rest
  return {
    kind: "start",
    spec: normalizeGoalSpec(
      {
        objective,
        source: defaults?.source ?? "slash_goal",
        ...(extracted.verifyCommand !== undefined ? { verifyCommand: extracted.verifyCommand } : {}),
        ...(extracted.expectedBranch !== undefined
          ? { expectedBranch: extracted.expectedBranch }
          : {}),
        ...(extracted.expectedFiles !== undefined
          ? { expectedFiles: [...extracted.expectedFiles] }
          : {}),
        ...(extracted.requirePushed === true ? { requirePushed: true } : {}),
        ...(extracted.requireActionReceipts === true ? { requireActionReceipts: true } : {}),
        ...(extracted.acceptanceCriteria !== undefined
          ? { acceptanceCriteria: [...extracted.acceptanceCriteria] }
          : {}),
        ...(extracted.maxIterations !== undefined ? { maxIterations: extracted.maxIterations } : {}),
        ...(extracted.budgetUsd !== undefined ? { budgetUsd: extracted.budgetUsd } : {}),
        ...(extracted.maxTurns !== undefined ? { maxTurns: extracted.maxTurns } : {})
      },
      defaults
    )
  }
}

/**
 * Builds a structured `GoalSpec` for an autonomous routine or project thread prompt,
 * honoring explicit `goalSpec` overrides first and falling back to `/goal` or inline directives.
 */
export const resolveAutonomousGoalSpec = (opts: {
  readonly prompt: string
  readonly explicitSpec?: GoalSpecInput | undefined
  readonly source: GoalSource
  readonly projectId?: string | undefined
  readonly routineId?: string | undefined
  readonly expectedBranch?: string | undefined
  readonly cwd?: string | undefined
}): GoalSpec => {
  if (opts.explicitSpec) {
    return normalizeGoalSpec(opts.explicitSpec, {
      source: opts.source,
      projectId: opts.projectId,
      routineId: opts.routineId,
      expectedBranch: opts.expectedBranch,
      cwd: opts.cwd
    })
  }
  const parsed = parseGoalCommand(opts.prompt, {
    source: opts.source,
    projectId: opts.projectId,
    routineId: opts.routineId,
    expectedBranch: opts.expectedBranch,
    cwd: opts.cwd
  })
  if (parsed && parsed.kind === "start") {
    return parsed.spec
  }
  const extracted = extractGoalDirectives(opts.prompt)
  return normalizeGoalSpec(
    {
      objective: extracted.objective.length > 0 ? extracted.objective : opts.prompt.trim(),
      source: opts.source,
      ...(extracted.verifyCommand !== undefined ? { verifyCommand: extracted.verifyCommand } : {}),
      ...(extracted.expectedBranch !== undefined ? { expectedBranch: extracted.expectedBranch } : {}),
      ...(extracted.expectedFiles !== undefined ? { expectedFiles: [...extracted.expectedFiles] } : {}),
      ...(extracted.requirePushed === true ? { requirePushed: true } : {}),
      ...(extracted.requireActionReceipts === true ? { requireActionReceipts: true } : {}),
      ...(extracted.acceptanceCriteria !== undefined
        ? { acceptanceCriteria: [...extracted.acceptanceCriteria] }
        : {}),
      ...(extracted.maxIterations !== undefined ? { maxIterations: extracted.maxIterations } : {}),
      ...(extracted.budgetUsd !== undefined ? { budgetUsd: extracted.budgetUsd } : {}),
      ...(extracted.maxTurns !== undefined ? { maxTurns: extracted.maxTurns } : {})
    },
    {
      source: opts.source,
      projectId: opts.projectId,
      routineId: opts.routineId,
      expectedBranch: opts.expectedBranch,
      cwd: opts.cwd
    }
  )
}

// ---- Lifecycle State Machine ----

export const createGoalState = (spec: GoalSpec, nowMs = Date.now()): GoalLifecycleState => ({
  spec,
  status: "active",
  iteration: 0,
  turnsUsed: 0,
  spentUsd: 0,
  updatedAt: nowMs
})

export const beginGoalAudit = (
  state: GoalLifecycleState,
  nowMs = Date.now()
): GoalLifecycleState => ({
  ...state,
  status: "auditing",
  updatedAt: nowMs
})

export const isGoalBudgetExhausted = (opts: {
  readonly spec: GoalSpec
  readonly iteration: number
  readonly turnsUsed?: number | undefined
  readonly spentUsd?: number | undefined
}): boolean => {
  const maxIter = clampMaxIterations(opts.spec.maxIterations)
  if (opts.iteration >= maxIter) return true
  if (
    opts.spec.maxTurns !== undefined &&
    opts.turnsUsed !== undefined &&
    opts.turnsUsed >= opts.spec.maxTurns
  ) {
    return true
  }
  if (
    opts.spec.budgetUsd !== undefined &&
    opts.spentUsd !== undefined &&
    opts.spentUsd >= opts.spec.budgetUsd
  ) {
    return true
  }
  return false
}

export const applyGoalVerificationReport = (
  state: GoalLifecycleState,
  report: GoalVerificationReport,
  opts?: {
    readonly spentUsd?: number | undefined
    readonly turnsUsed?: number | undefined
    readonly nowMs?: number | undefined
  }
): GoalLifecycleState => {
  const nowMs = opts?.nowMs ?? report.verifiedAt ?? Date.now()
  const nextTurnsUsed = opts?.turnsUsed ?? state.turnsUsed
  const nextSpentUsd = opts?.spentUsd ?? state.spentUsd

  // Hard invariant: never allow `complete` unless Stage A passed AND Stage B (if run) approved.
  const canComplete =
    report.status === "complete" &&
    report.stageA.passed === true &&
    (report.stageB === undefined || report.stageB.verdict === "approved")

  let nextStatus: GoalStatus
  if (canComplete) {
    nextStatus = "complete"
  } else if (report.status === "failed") {
    nextStatus = "failed"
  } else if (report.status === "blocked") {
    nextStatus = "blocked"
  } else if (
    report.status === "budget_limited" ||
    isGoalBudgetExhausted({
      spec: state.spec,
      iteration: report.iteration,
      turnsUsed: nextTurnsUsed,
      spentUsd: nextSpentUsd
    })
  ) {
    nextStatus = "budget_limited"
  } else {
    nextStatus = "active"
  }

  const reason =
    nextStatus === "complete"
      ? undefined
      : report.failureChecklist[0] ??
        report.stageB?.summary ??
        (nextStatus === "budget_limited"
          ? `Verification failed and reached iteration/budget limit (${report.iteration}/${report.maxIterations}).`
          : "Verification failed; re-opening worker loop.")

  return {
    ...state,
    status: nextStatus,
    iteration: report.iteration,
    turnsUsed: nextTurnsUsed,
    spentUsd: nextSpentUsd,
    ...(reason !== undefined ? { reason } : {}),
    lastReport: {
      ...report,
      status: nextStatus
    },
    updatedAt: nowMs
  }
}

const redactReopenPromptSecrets = (raw: string, maxChars = 600): string => {
  const redacted = raw
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{16,})\b/g, "[REDACTED_KEY]")
    .replace(/\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[a-zA-Z0-9_]{12,}\b/g, "[REDACTED_GH_TOKEN]")
    .replace(/\b(?:AIza[0-9A-Za-z_-]{20,})\b/g, "[REDACTED_API_KEY]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED_TOKEN]")
  if (redacted.length <= maxChars) return redacted
  return `…${redacted.slice(redacted.length - maxChars)}`
}

/**
 * Builds the worker continuation prompt when `/goal` verification rejects completion.
 *
 * Enforces the Judge Channel-Break Law (`MASTER_SPEC.md` §8.2, #14380):
 * - NEVER injects verbatim `report.stageB.summary` subjective LLM-judge rubric commentary
 *   into the agent's continuation prompt (`0` substring leakage), preventing rubric-gaming.
 * - Surfaces strictly deterministic Stage-A oracle failures (with `exitCode` + secret-redacted
 *   `outputTail`) and objective acceptance criteria / checklist items, while keeping full
 *   `report.stageB` intact on `GoalVerificationReport` for the human `(i)` UI receipt.
 */
export const buildGoalReopenPrompt = (
  spec: GoalSpec,
  report: GoalVerificationReport
): string => {
  const stageBSummaryTrimmed = report.stageB?.summary?.trim() ?? ""
  const safeChecklist = report.failureChecklist
    .map((item) => item.trim())
    .filter(
      (item) =>
        item.length > 0 &&
        (stageBSummaryTrimmed.length === 0 || item !== stageBSummaryTrimmed)
    )
    .map((item) => redactReopenPromptSecrets(item, 400))

  const lines: Array<string> = [
    `[Independent Verification Rejected Completion — Iteration ${report.iteration}/${report.maxIterations}]`,
    "",
    `Goal: ${redactReopenPromptSecrets(spec.objective, 600)}`,
    ""
  ]

  if (safeChecklist.length > 0) {
    lines.push(
      "Do NOT claim completion until every blocking verification check below passes:",
      ...safeChecklist.map((item, idx) => `${idx + 1}. ${item}`)
    )
  } else {
    lines.push(
      "Do NOT claim completion until all objective acceptance criteria and deterministic checks pass."
    )
  }

  if (spec.acceptanceCriteria && spec.acceptanceCriteria.length > 0 && report.stageA.passed) {
    lines.push("", "Objective acceptance criteria to verify with concrete tests/commands:")
    for (const ac of spec.acceptanceCriteria) {
      lines.push(`- ${redactReopenPromptSecrets(ac, 300)}`)
    }
  }

  const failedStageA = report.stageA.checks.filter((c) => !c.passed)
  if (failedStageA.length > 0) {
    lines.push("", "Failed deterministic oracles (Stage A):")
    for (const check of failedStageA) {
      const exitPart =
        typeof check.exitCode === "number" ? ` (exit=${check.exitCode})` : ""
      lines.push(
        `- [${check.receiptId}] ${check.label}${exitPart}: ${redactReopenPromptSecrets(check.summary, 400)}`
      )
      if (check.outputTail && check.outputTail.trim().length > 0) {
        lines.push(`  output: ${redactReopenPromptSecrets(check.outputTail.trim(), 600)}`)
      }
    }
  } else if (report.stageB && report.stageB.verdict === "rejected") {
    const cited =
      report.stageB.validCitedReceipts && report.stageB.validCitedReceipts.length > 0
        ? report.stageB.validCitedReceipts
        : report.stageB.citedReceipts
    if (cited.length > 0) {
      lines.push("", `Cited verification receipt IDs: ${cited.join(", ")}`)
    }
  }

  lines.push(
    "",
    "Fix every item above, re-run verification checks, and ensure all required commits, files, and external side effects are genuinely executed before finishing."
  )
  return lines.join("\n")
}

// ---- Deterministic Claim Detectors (Git/Push + External Actions) ----

const NEGATION_PREFIX_RE =
  /\b(?:not|no|never|didn'?t|did not|haven'?t|have not|hasn'?t|has not|unable to|cannot|can'?t|failed to|couldn'?t|could not|won'?t|will not|without|skip(?:ped)?|pending|need to|needs to|will|going to|plan to|should)\s+(?:yet\s+)?$/i

const isNegatedAt = (text: string, matchIndex: number): boolean => {
  const windowStart = Math.max(0, matchIndex - 48)
  const prefix = text.slice(windowStart, matchIndex)
  const lastSentenceBreak = Math.max(
    prefix.lastIndexOf("."),
    prefix.lastIndexOf("\n"),
    prefix.lastIndexOf(";"),
    prefix.lastIndexOf("!")
  )
  const clause = lastSentenceBreak >= 0 ? prefix.slice(lastSentenceBreak + 1) : prefix
  return NEGATION_PREFIX_RE.test(clause)
}

export interface ReplyGitClaim {
  readonly claimedCommit: boolean
  readonly claimedPush: boolean
  readonly claimedBranch?: string | undefined
}

const COMMIT_CLAIM_RE =
  /\b(?:committed(?:\s+(?:and\s+pushed|changes|the\s+changes|to))?|created\s+commit|git\s+commit)\b/gi
const PUSH_CLAIM_RE =
  /\b(?:pushed(?:\s+(?:to|changes|commits|the\s+branch|branch|head))?|git\s+push)\b/gi
const BRANCH_TARGET_RE =
  /\b(?:pushed|committed(?:\s+and\s+pushed)?)\s+(?:to\s+)?(?:origin\/)?([A-Za-z0-9._/-]{2,80})\b/i

export const detectReplyCommitOrPushClaim = (replyText: string): ReplyGitClaim => {
  if (replyText.trim().length === 0) {
    return { claimedCommit: false, claimedPush: false }
  }
  let claimedCommit = false
  let claimedPush = false
  let claimedBranch: string | undefined

  COMMIT_CLAIM_RE.lastIndex = 0
  for (const m of replyText.matchAll(COMMIT_CLAIM_RE)) {
    if (m.index !== undefined && !isNegatedAt(replyText, m.index)) {
      claimedCommit = true
      break
    }
  }

  PUSH_CLAIM_RE.lastIndex = 0
  for (const m of replyText.matchAll(PUSH_CLAIM_RE)) {
    if (m.index !== undefined && !isNegatedAt(replyText, m.index)) {
      claimedPush = true
      const slice = replyText.slice(Math.max(0, m.index - 16), m.index + 96)
      const branchMatch = slice.match(BRANCH_TARGET_RE)
      if (branchMatch && branchMatch[1]) {
        const candidate = branchMatch[1].replace(/[.,;:!?)]+$/, "")
        if (
          candidate.length > 0 &&
          !["the", "all", "changes", "commits", "remote", "upstream", "origin"].includes(
            candidate.toLowerCase()
          )
        ) {
          claimedBranch = candidate
        }
      }
      break
    }
  }

  return {
    claimedCommit,
    claimedPush,
    ...(claimedBranch !== undefined ? { claimedBranch } : {})
  }
}

export type ExternalActionClaimCategory =
  | "github_pr"
  | "issue_tracker"
  | "deploy"
  | "webhook_or_mcp"

export interface ExternalActionClaim {
  readonly category: ExternalActionClaimCategory
  readonly rawMatch: string
  readonly externalRef?: string | undefined
}

const EXTERNAL_CLAIM_PATTERNS: ReadonlyArray<{
  readonly category: ExternalActionClaimCategory
  readonly pattern: RegExp
  readonly refGroup?: number | undefined
}> = [
  {
    category: "github_pr",
    pattern:
      /\b(?:opened|created|submitted|merged|closed|updated)\s+(?:a\s+|the\s+)?(?:github\s+)?(?:pull\s+request|pr)(?:\s+#?(\d+))?\b/gi,
    refGroup: 1
  },
  {
    category: "github_pr",
    pattern: /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+)\b/gi,
    refGroup: 1
  },
  {
    category: "issue_tracker",
    pattern:
      /\b(?:created|opened|updated|closed|resolved|commented\s+on|transitioned)\s+(?:the\s+|a\s+)?(?:linear|jira|github|sentry)\s+(?:ticket|issue|bug|task)(?:\s+#?([A-Za-z0-9_-]+))?\b/gi,
    refGroup: 1
  },
  {
    category: "issue_tracker",
    pattern:
      /\b(?:closed|opened|created|updated)\s+(?:the\s+|a\s+)?(?:issue|ticket)\s+#?(\d+|[A-Z]{2,10}-\d+)\b/gi,
    refGroup: 1
  },
  {
    category: "deploy",
    pattern:
      /\b(?:deployed|released|published)\s+(?:to\s+)?(?:production|prod|staging|vercel|fly|cloud\s+run|npm)\b/gi
  },
  {
    category: "webhook_or_mcp",
    pattern:
      /\b(?:triggered|dispatched|sent|posted)\s+(?:the\s+|a\s+)?(?:webhook|slack\s+message|email|notification|mcp\s+mutation)\b/gi
  }
]

export const detectExternalActionClaims = (
  replyText: string
): ReadonlyArray<ExternalActionClaim> => {
  if (replyText.trim().length === 0) return []
  const claims: Array<ExternalActionClaim> = []
  const seen = new Set<string>()

  for (const { category, pattern, refGroup } of EXTERNAL_CLAIM_PATTERNS) {
    pattern.lastIndex = 0
    for (const m of replyText.matchAll(pattern)) {
      if (m.index === undefined) continue
      if (isNegatedAt(replyText, m.index)) continue
      const rawMatch = m[0].trim()
      const refRaw = refGroup !== undefined ? m[refGroup]?.trim() : undefined
      const key = `${category}:${(refRaw ?? rawMatch).toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      claims.push({
        category,
        rawMatch,
        ...(refRaw && refRaw.length > 0 ? { externalRef: refRaw } : {})
      })
    }
  }

  return claims
}

// ---- Stage B Fresh-Context Verifier Input Builder (Zero Worker CoT / History) ----

export interface VerifierToolReceipt {
  readonly receiptId: string
  readonly toolName: string
  readonly toolArgs: string
  readonly failed: boolean
  readonly stopReason: string
  readonly outputTail: string
}

export interface VerifierSideEffectReceipt {
  readonly receiptId: string
  readonly idempotencyKey: string
  readonly target: string
  readonly toolName: string
  readonly state: SideEffectLedgerEntry["state"]
  readonly externalId?: string | undefined
  readonly commitSha?: string | undefined
  readonly httpStatus?: number | undefined
  readonly error?: string | undefined
}

export interface FreshVerifierInput {
  readonly goal: {
    readonly goalId: string
    readonly objective: string
    readonly acceptanceCriteria: ReadonlyArray<string>
    readonly verifyCommand?: string | undefined
    readonly expectedBranch?: string | undefined
    readonly expectedFiles?: ReadonlyArray<string> | undefined
    readonly requirePushed?: boolean | undefined
    readonly requireActionReceipts?: boolean | undefined
  }
  readonly iteration: number
  readonly stageAReceipts: ReadonlyArray<OracleCheckReceipt>
  readonly toolReceipts: ReadonlyArray<VerifierToolReceipt>
  readonly sideEffectReceipts: ReadonlyArray<VerifierSideEffectReceipt>
  readonly gitDiffSummary: string
  readonly validReceiptIds: ReadonlyArray<string>
  readonly systemPrompt: string
  readonly userPrompt: string
}

const extractImmutableToolReceipts = (
  turnEvents: ReadonlyArray<unknown>
): ReadonlyArray<VerifierToolReceipt> => {
  const out: Array<VerifierToolReceipt> = []
  let idx = 0
  for (const raw of turnEvents) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue
    const rec = raw as Record<string, unknown>
    // STRICT ISOLATION: ONLY `tool_result` events are read here.
    // `thinking_delta`, `text_delta`, `user_message`, `completed`, `failed`,
    // `approval`, and any assistant narrative / conversation history are NEVER read.
    if (rec["kind"] !== "tool_result") continue
    idx += 1
    const eventId =
      typeof rec["eventId"] === "number" && Number.isFinite(rec["eventId"])
        ? `event:${Math.floor(rec["eventId"])}`
        : typeof rec["toolId"] === "string" && rec["toolId"].trim().length > 0
          ? `tool:${rec["toolId"].trim()}`
          : `tool_result:${idx}`
    const toolName = typeof rec["toolName"] === "string" ? rec["toolName"].trim() : "tool"
    const toolArgs =
      typeof rec["toolArgs"] === "string" ? redactSensitiveText(rec["toolArgs"].trim(), 400) : ""
    const rawOutput =
      typeof rec["text"] === "string" && rec["text"].length > 0
        ? rec["text"]
        : typeof rec["diff"] === "string"
          ? rec["diff"]
          : ""
    const stopReason = typeof rec["stopReason"] === "string" ? rec["stopReason"].trim() : ""
    const failed = rec["failed"] === true

    out.push({
      receiptId: eventId,
      toolName: toolName || "tool",
      toolArgs,
      failed,
      stopReason,
      outputTail: redactSensitiveText(rawOutput.trim(), 800)
    })
  }
  return out.slice(-40)
}

const extractImmutableSideEffectReceipts = (
  ledger: SideEffectLedger
): ReadonlyArray<VerifierSideEffectReceipt> =>
  ledger.entries.map((entry) => ({
    receiptId: `side_effect:${entry.idempotencyKey}`,
    idempotencyKey: entry.idempotencyKey,
    target: entry.target,
    toolName: entry.toolName,
    state: entry.state,
    ...(entry.receipt?.externalId !== undefined ? { externalId: entry.receipt.externalId } : {}),
    ...(entry.receipt?.commitSha !== undefined ? { commitSha: entry.receipt.commitSha } : {}),
    ...(entry.receipt?.httpStatus !== undefined ? { httpStatus: entry.receipt.httpStatus } : {}),
    ...(entry.receipt?.error !== undefined ? { error: entry.receipt.error } : {})
  }))

/**
 * Pure structural builder for the Stage B independent read-only verifier payload.
 *
 * Security / Anti-Reward-Hacking Invariant:
 * - Includes ONLY `GoalSpec`, Stage A deterministic oracle receipts, actual git diff
 *   summary captured from disk, and immutable `turnEvents` tool & side-effect receipts.
 * - STRUCTURALLY EXCLUDES all worker chain-of-thought (`thinking_delta`), assistant
 *   reply prose (`text_delta`, `completed`), and prior chat history (`user_message`).
 */
export const buildFreshVerifierInput = (params: {
  readonly spec: GoalSpec
  readonly iteration: number
  readonly stageA: StageAResult
  readonly gitDiffSummary?: string | undefined
  readonly turnEvents: ReadonlyArray<unknown>
  readonly turnId?: string | undefined
}): FreshVerifierInput => {
  const toolReceipts = extractImmutableToolReceipts(params.turnEvents)
  const sideEffectLedger = reconcileSideEffects(
    params.turnEvents,
    params.turnId ? { turnId: params.turnId } : undefined
  )
  const sideEffectReceipts = extractImmutableSideEffectReceipts(sideEffectLedger)
  const gitDiffSummary = redactSensitiveText((params.gitDiffSummary ?? "").trim(), 16_000)

  const validReceiptIds: Array<string> = []
  const seen = new Set<string>()
  const pushId = (id: string) => {
    const clean = id.trim()
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean)
      validReceiptIds.push(clean)
    }
  }
  for (const check of params.stageA.checks) pushId(check.receiptId)
  for (const tr of toolReceipts) pushId(tr.receiptId)
  for (const sr of sideEffectReceipts) pushId(sr.receiptId)

  const criteria = params.spec.acceptanceCriteria ?? []

  const systemPrompt = [
    "You are a fresh-context, strictly READ-ONLY independent verification auditor.",
    "You have NO access to mutating tools and NO access to the worker's reasoning or narrative.",
    "Evaluate the goal strictly against the immutable Stage A oracle receipts, git diff, and tool/side-effect receipts provided below.",
    "Do NOT assume anything that is not proven by a concrete receipt or diff.",
    "Respond ONLY with a single JSON object matching this exact schema:",
    '{ "verdict": "approved" | "rejected", "citedReceipts": ["<exact receiptId from input>"], "failureChecklist": ["<concrete unmet item if rejected>"], "summary": "<concise 1-2 sentence audit verdict>" }',
    "Rules:",
    "1. You MUST cite at least one valid exact receiptId from the provided receipts to approve.",
    "2. Never invent or forge receipt IDs.",
    "3. If ANY acceptance criterion is unmet, incomplete, mocked/stubbed, or unproven by evidence, return verdict \"rejected\" with concrete actionable items in failureChecklist."
  ].join("\n")

  const promptSections: Array<string> = [
    `## Goal (${params.spec.goalId}, iteration ${params.iteration}/${params.spec.maxIterations})`,
    `Objective: ${params.spec.objective}`,
    ...(criteria.length > 0
      ? ["", "Acceptance Criteria:", ...criteria.map((c, idx) => `${idx + 1}. ${c}`)]
      : []),
    "",
    "## Stage A Deterministic Oracle Receipts",
    ...(params.stageA.checks.length > 0
      ? params.stageA.checks.map((c) => {
          const extras: Array<string> = []
          if (c.command) extras.push(`cmd=${JSON.stringify(c.command)}`)
          if (c.exitCode !== undefined && c.exitCode !== null) extras.push(`exit=${c.exitCode}`)
          if (c.branch) extras.push(`branch=${c.branch}`)
          if (c.headSha) extras.push(`head=${c.headSha.slice(0, 12)}`)
          if (c.pushed !== undefined) extras.push(`pushed=${c.pushed}`)
          if (c.filePath) extras.push(`file=${c.filePath} (${c.fileSizeBytes ?? 0}B)`)
          return `- [${c.receiptId}] (${c.passed ? "PASS" : "FAIL"}) ${c.label}: ${c.summary}${extras.length > 0 ? ` | ${extras.join(", ")}` : ""}`
        })
      : ["- (no Stage A checks configured)"]),
    "",
    "## Git Diff & Changed Files (Captured From Disk)",
    gitDiffSummary.length > 0 ? gitDiffSummary : "(no git diff available)",
    "",
    "## Immutable Tool Receipts",
    ...(toolReceipts.length > 0
      ? toolReceipts.map(
          (t) =>
            `- [${t.receiptId}] ${t.toolName}(${t.toolArgs}) failed=${t.failed}${t.stopReason ? ` stop=${t.stopReason}` : ""}${t.outputTail ? `\n  output: ${t.outputTail}` : ""}`
        )
      : ["- (none)"]),
    "",
    "## Immutable External Side-Effect Receipts",
    ...(sideEffectReceipts.length > 0
      ? sideEffectReceipts.map((s) => {
          const details: Array<string> = [`state=${s.state}`, `target=${s.target}`]
          if (s.externalId) details.push(`externalId=${s.externalId}`)
          if (s.commitSha) details.push(`commitSha=${s.commitSha}`)
          if (s.httpStatus !== undefined) details.push(`http=${s.httpStatus}`)
          if (s.error) details.push(`error=${s.error}`)
          return `- [${s.receiptId}] ${s.toolName}: ${details.join(", ")}`
        })
      : ["- (none)"]),
    "",
    `## Valid Receipt IDs Available For Citation`,
    validReceiptIds.length > 0 ? validReceiptIds.join(", ") : "(none)"
  ]

  return {
    goal: {
      goalId: params.spec.goalId,
      objective: params.spec.objective,
      acceptanceCriteria: criteria,
      ...(params.spec.verifyCommand !== undefined ? { verifyCommand: params.spec.verifyCommand } : {}),
      ...(params.spec.expectedBranch !== undefined
        ? { expectedBranch: params.spec.expectedBranch }
        : {}),
      ...(params.spec.expectedFiles !== undefined ? { expectedFiles: params.spec.expectedFiles } : {}),
      ...(params.spec.requirePushed !== undefined ? { requirePushed: params.spec.requirePushed } : {}),
      ...(params.spec.requireActionReceipts !== undefined
        ? { requireActionReceipts: params.spec.requireActionReceipts }
        : {})
    },
    iteration: params.iteration,
    stageAReceipts: params.stageA.checks,
    toolReceipts,
    sideEffectReceipts,
    gitDiffSummary,
    validReceiptIds,
    systemPrompt,
    userPrompt: promptSections.join("\n")
  }
}

// ---- Stage B Fail-Closed Verdict Parser ----

const extractJsonCandidate = (rawText: string): string | null => {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) return null
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch && fenceMatch[1]) {
    const inner = fenceMatch[1].trim()
    if (inner.startsWith("{") && inner.endsWith("}")) return inner
  }
  const firstBrace = trimmed.indexOf("{")
  const lastBrace = trimmed.lastIndexOf("}")
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1)
  }
  return null
}

export const parseStageBVerdictResponse = (params: {
  readonly rawText: string
  readonly validReceiptIds: ReadonlyArray<string>
  readonly receiptId: string
  readonly readOnlyEnforced: boolean
  readonly verifierModel?: string | undefined
  readonly durationMs: number
  readonly verifiedAt?: number | undefined
}): StageBResult => {
  const verifiedAt = params.verifiedAt ?? Date.now()
  const baseMeta = {
    receiptId: params.receiptId,
    readOnlyEnforced: params.readOnlyEnforced,
    ...(params.verifierModel ? { verifierModel: params.verifierModel } : {}),
    durationMs: Math.max(0, Math.round(params.durationMs)),
    verifiedAt
  }

  // Fail-closed if read-only isolation was not enforced
  if (!params.readOnlyEnforced) {
    const reason = "Stage B verifier did not enforce read-only isolation (fail-closed)."
    return {
      ...baseMeta,
      verdict: "rejected",
      citedReceipts: [],
      validCitedReceipts: [],
      failureChecklist: [reason],
      summary: reason,
      failClosedReason: "read_only_not_enforced"
    }
  }

  const candidate = extractJsonCandidate(params.rawText)
  if (candidate === null) {
    const reason = "Stage B verifier returned malformed non-JSON verdict (fail-closed)."
    return {
      ...baseMeta,
      verdict: "rejected",
      citedReceipts: [],
      validCitedReceipts: [],
      failureChecklist: [reason],
      summary: reason,
      failClosedReason: "malformed_verdict"
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(candidate)
  } catch {
    const reason = "Stage B verifier returned unparseable JSON verdict (fail-closed)."
    return {
      ...baseMeta,
      verdict: "rejected",
      citedReceipts: [],
      validCitedReceipts: [],
      failureChecklist: [reason],
      summary: reason,
      failClosedReason: "malformed_verdict"
    }
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const reason = "Stage B verifier verdict must be a JSON object (fail-closed)."
    return {
      ...baseMeta,
      verdict: "rejected",
      citedReceipts: [],
      validCitedReceipts: [],
      failureChecklist: [reason],
      summary: reason,
      failClosedReason: "malformed_verdict"
    }
  }

  const rec = parsed as Record<string, unknown>
  const verdict = rec["verdict"]
  if (verdict !== "approved" && verdict !== "rejected") {
    const reason = `Stage B verifier returned invalid verdict "${String(verdict)}" (fail-closed).`
    return {
      ...baseMeta,
      verdict: "rejected",
      citedReceipts: [],
      validCitedReceipts: [],
      failureChecklist: [reason],
      summary: reason,
      failClosedReason: "invalid_verdict"
    }
  }

  const citedReceipts = Array.isArray(rec["citedReceipts"])
    ? rec["citedReceipts"]
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim())
    : []

  const failureChecklist = Array.isArray(rec["failureChecklist"])
    ? rec["failureChecklist"]
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim())
    : []

  const summary =
    typeof rec["summary"] === "string" && rec["summary"].trim().length > 0
      ? rec["summary"].trim().slice(0, 600)
      : verdict === "approved"
        ? "Independent verifier approved completion."
        : "Independent verifier rejected completion."

  const validSet = new Set(params.validReceiptIds)
  const validCitedReceipts = citedReceipts.filter((id) => validSet.has(id))
  const forgedCitedReceipts = citedReceipts.filter((id) => !validSet.has(id))

  if (verdict === "approved") {
    if (citedReceipts.length === 0) {
      const reason =
        "Stage B verifier attempted to approve without citing any Stage A or turnEvents receipt ID (fail-closed)."
      return {
        ...baseMeta,
        verdict: "rejected",
        citedReceipts: [],
        validCitedReceipts: [],
        failureChecklist: [reason],
        summary: reason,
        failClosedReason: "missing_receipt_citations"
      }
    }
    if (forgedCitedReceipts.length > 0 || validCitedReceipts.length === 0) {
      const reason = `Stage B verifier cited invalid/forged receipt ID(s): ${forgedCitedReceipts.join(", ")} (fail-closed).`
      return {
        ...baseMeta,
        verdict: "rejected",
        citedReceipts,
        validCitedReceipts,
        failureChecklist: [reason],
        summary: reason,
        failClosedReason: "forged_receipt_citation"
      }
    }
    return {
      ...baseMeta,
      verdict: "approved",
      citedReceipts,
      validCitedReceipts,
      failureChecklist: [],
      summary
    }
  }

  const effectiveChecklist =
    failureChecklist.length > 0
      ? failureChecklist
      : ["Independent verification did not approve completion; re-verify all objective acceptance criteria."]

  return {
    ...baseMeta,
    verdict: "rejected",
    citedReceipts,
    validCitedReceipts,
    failureChecklist: effectiveChecklist,
    summary
  }
}

// ---- turnEvents Persistence Envelope Codecs ----

export const encodeGoalVerificationReceiptForTurnEvent = (
  report: GoalVerificationReport
): GoalVerificationTurnEventEnvelope => ({
  kind: "unknown",
  stopReason: GOAL_VERIFICATION_RECEIPT_KIND,
  toolId: report.goalId,
  toolName: `goal_verification:${report.status}`,
  toolArgs: `iteration:${report.iteration}/${report.maxIterations}`,
  text: JSON.stringify(report),
  failed: report.status !== "complete",
  createdAtMs: report.verifiedAt
})

const decodeGoalVerificationReportSync = Schema.decodeUnknownOption(GoalVerificationReport)

export const parseGoalVerificationReceipt = (raw: unknown): GoalVerificationReport | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>

  if (rec["kind"] === GOAL_VERIFICATION_RECEIPT_KIND) {
    const decoded = decodeGoalVerificationReportSync(rec)
    if (decoded._tag === "Some") return decoded.value
  }

  const stopReason = typeof rec["stopReason"] === "string" ? rec["stopReason"] : ""
  const kind = typeof rec["kind"] === "string" ? rec["kind"] : ""
  if (
    stopReason !== GOAL_VERIFICATION_RECEIPT_KIND &&
    kind !== GOAL_VERIFICATION_RECEIPT_KIND &&
    kind !== "unknown"
  ) {
    return null
  }
  const text = typeof rec["text"] === "string" ? rec["text"].trim() : ""
  if (text.length === 0 || text[0] !== "{") return null

  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    if ((parsed as Record<string, unknown>)["kind"] !== GOAL_VERIFICATION_RECEIPT_KIND) {
      return null
    }
    const decoded = decodeGoalVerificationReportSync(parsed)
    return decoded._tag === "Some" ? decoded.value : null
  } catch {
    return null
  }
}

export const extractGoalVerificationReceipts = (
  events: ReadonlyArray<unknown>,
  opts?: { readonly turnId?: string | undefined; readonly goalId?: string | undefined }
): ReadonlyArray<GoalVerificationReport> => {
  const filterTurn = opts?.turnId?.trim() || ""
  const filterGoal = opts?.goalId?.trim() || ""
  const out: Array<GoalVerificationReport> = []
  for (const ev of events) {
    if (filterTurn.length > 0 && typeof ev === "object" && ev !== null && !Array.isArray(ev)) {
      const rec = ev as Record<string, unknown>
      const outerTurn =
        typeof rec["turn"] === "string"
          ? rec["turn"].trim()
          : typeof rec["turnId"] === "string"
            ? rec["turnId"].trim()
            : ""
      if (outerTurn.length > 0 && outerTurn !== filterTurn) continue
    }
    const parsed = parseGoalVerificationReceipt(ev)
    if (!parsed) continue
    if (filterTurn.length > 0 && parsed.turnId && parsed.turnId !== filterTurn) continue
    if (filterGoal.length > 0 && parsed.goalId !== filterGoal) continue
    out.push(parsed)
  }
  return out
}

export const formatGoalVerificationSummary = (report: GoalVerificationReport): string => {
  const passedChecks = report.stageA.checks.filter((c) => c.passed).length
  const totalChecks = report.stageA.checks.length
  const stageAPart =
    totalChecks > 0
      ? `Stage A ${passedChecks}/${totalChecks}`
      : report.stageA.passed
        ? "Stage A ok"
        : "Stage A failed"
  const stageBPart = report.stageB ? ` · Stage B ${report.stageB.verdict}` : ""
  return `Verified (${report.status} · ${report.iteration}/${report.maxIterations} · ${stageAPart}${stageBPart})`
}

// ---- Race-Free `/goal` Continuation & Clean-Room `verify` Subagent Gate (#14266) ----

export interface GoalContinuationSnapshot {
  readonly goalStatus: GoalStatus | string | null | undefined
  readonly goalOwnerSessionId: string
  readonly activeSessionId: string
  readonly hasBlockingPendingToolCalls: boolean
  readonly hasPendingApprovals?: boolean | undefined
  readonly hasActiveBackgroundJobs?: boolean | undefined
  readonly assistantReply?: string | undefined
  readonly hasCleanVerifyReceipt?: boolean | undefined
  readonly requireVerifySubagentReceipt?: boolean | undefined
}

export type GoalContinuationDecision =
  | {
      readonly action: "reject_not_active"
      readonly reason: "goal_not_active" | "session_mismatch"
    }
  | {
      readonly action: "defer_pending"
      readonly reason: "pending_tool_calls" | "pending_approvals" | "active_background_jobs"
    }
  | {
      readonly action: "require_verify_subagent"
      readonly prompt: string
    }
  | {
      readonly action: "complete_verified"
    }
  | {
      readonly action: "continue_goal"
      readonly prompt: string
    }

/**
 * Evaluates whether an autonomous `/goal` session may safely inject a continuation turn
 * or honor `[GOAL_COMPLETE]` (#14266):
 * 1. Requires `goalStatus === "active"` and strict `sessionID` ownership (`goalOwnerSessionId === activeSessionId`).
 * 2. Never races in-flight blocking tool calls, pending interactive approvals/questions, or active background jobs.
 * 3. Requires a clean `verify` subagent receipt before honoring `[GOAL_COMPLETE]` when `requireVerifySubagentReceipt !== false`.
 */
export const evaluateGoalContinuation = (
  snapshot: GoalContinuationSnapshot
): GoalContinuationDecision => {
  if (snapshot.goalStatus !== "active") {
    return { action: "reject_not_active", reason: "goal_not_active" }
  }
  const ownerId = snapshot.goalOwnerSessionId.trim()
  const activeId = snapshot.activeSessionId.trim()
  if (!ownerId || !activeId || ownerId !== activeId) {
    return { action: "reject_not_active", reason: "session_mismatch" }
  }
  if (snapshot.hasBlockingPendingToolCalls) {
    return { action: "defer_pending", reason: "pending_tool_calls" }
  }
  if (snapshot.hasPendingApprovals) {
    return { action: "defer_pending", reason: "pending_approvals" }
  }
  if (snapshot.hasActiveBackgroundJobs) {
    return { action: "defer_pending", reason: "active_background_jobs" }
  }
  const reply = snapshot.assistantReply ?? ""
  if (reply.includes("[GOAL_COMPLETE]")) {
    if (snapshot.requireVerifySubagentReceipt !== false && !snapshot.hasCleanVerifyReceipt) {
      return {
        action: "require_verify_subagent",
        prompt:
          '[Goal Verification Gate] Do NOT conclude with `[GOAL_COMPLETE]` without an independent clean-room `verify` subagent receipt. Spawn `subagent` with `agent: "verify"` to independently inspect all modified files and run the real build/test verification suite, wait for its `<background-result kind="subagent">` receipt, and emit `[GOAL_COMPLETE]` only after `verify` confirms PASS.'
      }
    }
    return { action: "complete_verified" }
  }
  return {
    action: "continue_goal",
    prompt:
      "Continue executing the active `/goal` objective. Before emitting `[GOAL_COMPLETE]`, run an independent `verify` subagent check confirming all acceptance criteria pass."
  }
}
