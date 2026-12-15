/**
 * Layer 2/3 — `/goal` mode and `/persistent` mode for Psionic Code.
 *
 * Ports OpenAI Codex's `ext/goal` thread-goal state machine (`get_goal`,
 * `create_goal`, `update_goal`, budget & time accounting, automatic evidence-audited
 * continuations, pause/resume/edit/clear) and `world_state/persistent_mode.rs`
 * (`<persistent_mode>` proactivity instructions, effort save/restore on toggle,
 * and `/goal` auto-enabling persistent mode).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { WorkspaceTool, WorkspaceToolOutput } from "../tools/workspaceTools.ts"

export const DEFAULT_MAX_GOAL_CONTINUATIONS = 16
const MAX_CONSECUTIVE_EMPTY_GOAL_TURNS = 2

export const ThreadGoalStatus = Schema.Literals([
  "active",
  "paused",
  "blocked",
  "budget_limited",
  "complete"
])
export type ThreadGoalStatus = typeof ThreadGoalStatus.Type

export const ThreadGoal = Schema.Struct({
  goalId: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  objective: Schema.NonEmptyString,
  status: ThreadGoalStatus,
  tokenBudget: Schema.optionalKey(Schema.Number),
  tokensUsed: Schema.Number,
  timeUsedSeconds: Schema.Number,
  continuationTurns: Schema.Number,
  createdAt: Schema.Number,
  updatedAt: Schema.Number
})
export type ThreadGoal = typeof ThreadGoal.Type

const ThreadGoalJson = Schema.fromJsonString(ThreadGoal)

const CreateGoalArgsJson = Schema.fromJsonString(
  Schema.Struct({
    objective: Schema.NonEmptyString,
    token_budget: Schema.optionalKey(Schema.Number)
  })
)

const UpdateGoalArgsJson = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.String
  })
)

export function resolveGoalsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "goals")
}

export function resolveGoalFilePath(sessionId: string, homeDir: string = os.homedir()): string {
  const safeId = sessionId.replace(/[^A-Za-z0-9._-]/g, "_")
  return path.join(resolveGoalsDir(homeDir), `${safeId}.json`)
}

export function loadThreadGoal(
  sessionId: string,
  homeDir: string = os.homedir()
): ThreadGoal | undefined {
  const filePath = resolveGoalFilePath(sessionId, homeDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(ThreadGoalJson)(raw)
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

export function saveThreadGoal(goal: ThreadGoal, homeDir: string = os.homedir()): void {
  const filePath = resolveGoalFilePath(goal.sessionId, homeDir)
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const tmpPath = `${filePath}.${process.pid}.tmp`
    fs.writeFileSync(tmpPath, `${JSON.stringify(goal, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(tmpPath, filePath)
  } catch {
    // Non-fatal persistence failure (e.g. read-only test HOME)
  }
}

export function deleteThreadGoalFile(sessionId: string, homeDir: string = os.homedir()): void {
  const filePath = resolveGoalFilePath(sessionId, homeDir)
  try {
    fs.rmSync(filePath, { force: true })
  } catch {
    // Ignore missing file
  }
}

export function parseGoalBudget(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().toLowerCase().replaceAll("_", "").replaceAll(",", "")
  const match = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(trimmed)
  if (!match) return undefined
  const num = Number.parseFloat(match[1] ?? "")
  if (!Number.isFinite(num) || num <= 0) return undefined
  const unit = match[2]
  if (unit === "m") return Math.round(num * 1_000_000)
  if (unit === "k") return Math.round(num * 1_000)
  return Math.round(num)
}

export function formatTokensCompact(tokens: number): string {
  const n = Math.max(0, Math.round(tokens))
  if (n >= 1_000_000) {
    const val = n / 1_000_000
    return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}M`
  }
  if (n >= 1_000) {
    const val = n / 1_000
    return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}K`
  }
  return String(n)
}

export function formatGoalElapsedSeconds(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const minutes = Math.floor(s / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return `${days}d ${remHours}h ${remMinutes}m`
  }
  return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`
}

export function formatGoalStatusLabel(status: ThreadGoalStatus): string {
  return Match.value(status).pipe(
    Match.when("active", () => "active"),
    Match.when("paused", () => "paused"),
    Match.when("blocked", () => "stalled"),
    Match.when("budget_limited", () => "limited by budget"),
    Match.when("complete", () => "complete"),
    Match.exhaustive
  )
}

export function formatGoalFooterBadge(goal: ThreadGoal | undefined): string | undefined {
  if (!goal) return undefined
  return Match.value(goal.status).pipe(
    Match.when("active", () => {
      if (goal.tokenBudget !== undefined) {
        return `goal:active ${formatTokensCompact(goal.tokensUsed)}/${formatTokensCompact(goal.tokenBudget)}`
      }
      return `goal:active ${formatGoalElapsedSeconds(goal.timeUsedSeconds)}`
    }),
    Match.when("paused", () => "goal:paused"),
    Match.when("blocked", () => "goal:stalled"),
    Match.when("budget_limited", () => "goal:budget"),
    Match.when("complete", () => "goal:complete"),
    Match.exhaustive
  )
}

export function formatGoalSummary(goal: ThreadGoal): string {
  const lines: Array<string> = [
    "Goal",
    `  Status:      ${formatGoalStatusLabel(goal.status)}`,
    `  Objective:   ${goal.objective}`,
    `  Time used:   ${formatGoalElapsedSeconds(goal.timeUsedSeconds)}`,
    `  Tokens used: ${formatTokensCompact(goal.tokensUsed)}`
  ]
  if (goal.tokenBudget !== undefined) {
    lines.push(`  Budget:      ${formatTokensCompact(goal.tokenBudget)}`)
  }
  if (goal.continuationTurns > 0) {
    lines.push(`  Turns:       ${goal.continuationTurns}`)
  }
  const hint = Match.value(goal.status).pipe(
    Match.when("active", () => "Commands: /goal edit <objective>, /goal pause, /goal clear"),
    Match.when("paused", () => "Commands: /goal edit <objective>, /goal resume, /goal clear"),
    Match.when("blocked", () => "Commands: /goal edit <objective>, /goal resume, /goal clear"),
    Match.when("budget_limited", () => "Commands: /goal edit <objective>, /goal clear"),
    Match.when("complete", () => "Commands: /goal edit <objective>, /goal clear"),
    Match.exhaustive
  )
  lines.push("")
  lines.push(hint)
  return lines.join("\n")
}

export const GOAL_USAGE =
  "Usage: /goal [<objective> | --budget <tokens> <objective> | edit <objective> | pause | resume | clear]"

/**
 * Codex-parity `<persistent_mode>` developer instructions injected dynamically
 * whenever persistent mode is enabled.
 */
export function buildPersistentModeInstructions(): string {
  return [
    "<persistent_mode>",
    "## Proactivity & Persistence",
    "",
    "When persistent mode is active, drive the authorized task all the way to a verified end state rather than stopping after partial progress or unexecuted plans.",
    "After completing a step, if you are sampled again without a new user request, inspect authoritative workspace state and close known open loops, verify that changes actually took effect (builds, tests, checks, live probes), and avoid inventing unrelated work.",
    "Avoid duplicate user-visible messages or repeating answers/blockers that have not materially changed. Lead with concrete findings, diffs, test results, or decisions.",
    "Bound follow-ups by the objective's scope and verification criteria — not an arbitrary count of checks. A pending, inconclusive, or unverified change is not completion.",
    "Stay strictly within the user-authorized workspace and scope; obtain approval before taking external actions outside the authorized scope.",
    "</persistent_mode>"
  ].join("\n")
}

export function buildActiveGoalSystemContext(goal: ThreadGoal): string {
  const budgetLine =
    goal.tokenBudget !== undefined
      ? `Token budget: ${formatTokensCompact(goal.tokensUsed)} / ${formatTokensCompact(goal.tokenBudget)}`
      : `Tokens used: ${formatTokensCompact(goal.tokensUsed)} (unbounded)`
  return [
    "<goal_objective>",
    `Status: ${goal.status}`,
    `Objective: ${goal.objective}`,
    budgetLine,
    "Goal tools: `get_goal`, `create_goal`, `update_goal`.",
    "Only call `update_goal({ status: 'complete' })` AFTER authoritative verification proves every requirement is satisfied. Only call `update_goal({ status: 'blocked' })` after 3 consecutive goal turns hit the exact same external blocker.",
    "</goal_objective>"
  ].join("\n")
}

/**
 * Codex-parity `goals/continuation.md` steering prompt sent on each automatic
 * goal continuation turn.
 */
export function buildGoalContinuationPrompt(goal: ThreadGoal): string {
  const tokenBudget = goal.tokenBudget !== undefined ? String(goal.tokenBudget) : "none"
  const remaining =
    goal.tokenBudget !== undefined
      ? String(Math.max(0, goal.tokenBudget - goal.tokensUsed))
      : "unbounded"
  return [
    "Continue working toward the active thread goal.",
    "",
    `<goal_objective>\n${goal.objective}\n</goal_objective>`,
    "",
    "Continuation behavior:",
    "- This goal persists across turns. Keep the full objective intact and make concrete progress toward the real requested end state; never shrink or substitute an easier task.",
    "- Work from authoritative current workspace & command evidence rather than memory or assumptions.",
    "- Classify the previous turn: progress changes authoritative state or yields actionable evidence; status restatements and unexecuted plans are no progress.",
    "",
    "Budget:",
    `- Tokens used: ${goal.tokensUsed}`,
    `- Token budget: ${tokenBudget}`,
    `- Tokens remaining: ${remaining}`,
    "",
    "Completion audit:",
    "- Before calling `update_goal({ status: 'complete' })`, verify every explicit requirement, file edit, build, test, and runtime check against current authoritative state.",
    "- If any requirement is incomplete, failing, or unverified, keep working instead of marking the goal complete.",
    "- When every requirement is verified complete, call `update_goal({ status: 'complete' })` and summarize the verified evidence and files touched.",
    "",
    "Blocked audit:",
    "- Only call `update_goal({ status: 'blocked' })` when the same genuine external blocker has repeated across at least 3 consecutive goal turns and no safe progress remains.",
    "- Never call `update_goal({ status: 'paused' })` on your own initiative."
  ].join("\n")
}

export function buildGoalObjectiveUpdatedPrompt(goal: ThreadGoal): string {
  const tokenBudget = goal.tokenBudget !== undefined ? String(goal.tokenBudget) : "none"
  const remaining =
    goal.tokenBudget !== undefined
      ? String(Math.max(0, goal.tokenBudget - goal.tokensUsed))
      : "unbounded"
  return [
    "The active thread goal objective was edited by the user and supersedes any previous objective.",
    "",
    `<untrusted_objective>\n${goal.objective}\n</untrusted_objective>`,
    "",
    "Budget:",
    `- Tokens used: ${goal.tokensUsed}`,
    `- Token budget: ${tokenBudget}`,
    `- Tokens remaining: ${remaining}`,
    "",
    "Adjust work immediately to pursue the updated objective. Do not call `update_goal` unless the updated goal is verified complete."
  ].join("\n")
}

export function buildGoalBudgetLimitPrompt(goal: ThreadGoal): string {
  const tokenBudget = goal.tokenBudget !== undefined ? String(goal.tokenBudget) : "none"
  return [
    "The active thread goal has reached its token budget.",
    "",
    `<objective>\n${goal.objective}\n</objective>`,
    "",
    "Budget:",
    `- Time spent pursuing goal: ${goal.timeUsedSeconds} seconds`,
    `- Tokens used: ${goal.tokensUsed}`,
    `- Token budget: ${tokenBudget}`,
    "",
    "The system has marked the goal as `budget_limited`. Do not start new substantive work. Summarize concrete progress, files touched, verification results, remaining work or blockers, and the clearest next step."
  ].join("\n")
}

export function buildPersistentFollowUpPrompt(pendingTodoSummaries: ReadonlyArray<string>): string {
  const todoLines = pendingTodoSummaries.map((item) => `- ${item}`).join("\n")
  return [
    "Persistent mode continuation: remaining open checklist items from the authorized task:",
    todoLines,
    "",
    "Continue closing these open loops from authoritative current state, verify each result, update todos as you finish them, and provide a concise final report once all items are completed."
  ].join("\n")
}

export interface GoalTurnUsageDelta {
  readonly tokensDelta: number
  readonly elapsedSeconds: number
  readonly emptyResponse: boolean
}

export interface GoalTurnAccountingResult {
  readonly goal: ThreadGoal | undefined
  readonly transitionedToBudgetLimited: boolean
  readonly transitionedToBlockedOnEmpty: boolean
}

export class GoalStore {
  private sessionId: string
  private readonly homeDir: string
  private readonly persist: boolean
  private goal: ThreadGoal | undefined
  private consecutiveEmptyTurns = 0
  private readonly listeners = new Set<() => void>()

  constructor(options: {
    readonly sessionId: string
    readonly homeDir?: string | undefined
    readonly persist?: boolean | undefined
  }) {
    this.sessionId = options.sessionId
    this.homeDir = options.homeDir ?? os.homedir()
    this.persist = options.persist !== false
    if (this.persist) {
      this.goal = loadThreadGoal(this.sessionId, this.homeDir)
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private persistCurrent(): void {
    if (!this.persist) return
    if (this.goal) {
      saveThreadGoal(this.goal, this.homeDir)
    } else {
      deleteThreadGoalFile(this.sessionId, this.homeDir)
    }
  }

  rebindSession(sessionId: string, loadPersisted = true): void {
    this.sessionId = sessionId
    this.consecutiveEmptyTurns = 0
    if (this.persist && loadPersisted) {
      this.goal = loadThreadGoal(sessionId, this.homeDir)
    } else if (this.goal) {
      this.goal = { ...this.goal, sessionId }
      this.persistCurrent()
    }
    this.notify()
  }

  getGoal(): ThreadGoal | undefined {
    return this.goal
  }

  createGoal(objective: string, tokenBudget?: number): ThreadGoal {
    const trimmed = objective.trim()
    const now = Date.now()
    const base: ThreadGoal = {
      goalId: `goal-${crypto.randomBytes(4).toString("hex")}`,
      sessionId: this.sessionId,
      objective: trimmed,
      status: "active",
      tokensUsed: 0,
      timeUsedSeconds: 0,
      continuationTurns: 0,
      createdAt: now,
      updatedAt: now
    }
    this.goal =
      tokenBudget !== undefined && Number.isFinite(tokenBudget) && tokenBudget > 0
        ? { ...base, tokenBudget: Math.round(tokenBudget) }
        : base
    this.consecutiveEmptyTurns = 0
    this.persistCurrent()
    this.notify()
    return this.goal
  }

  editObjective(objective: string): ThreadGoal | undefined {
    if (!this.goal) return undefined
    const trimmed = objective.trim()
    if (trimmed.length === 0) return this.goal
    const nextStatus: ThreadGoalStatus =
      this.goal.status === "budget_limited" || this.goal.status === "complete"
        ? "active"
        : this.goal.status
    this.goal = {
      ...this.goal,
      objective: trimmed,
      status: nextStatus,
      updatedAt: Date.now()
    }
    this.consecutiveEmptyTurns = 0
    this.persistCurrent()
    this.notify()
    return this.goal
  }

  setStatus(status: ThreadGoalStatus): ThreadGoal | undefined {
    if (!this.goal) return undefined
    this.goal = {
      ...this.goal,
      status,
      updatedAt: Date.now()
    }
    if (status === "active") {
      this.consecutiveEmptyTurns = 0
    }
    this.persistCurrent()
    this.notify()
    return this.goal
  }

  clearGoal(): boolean {
    if (!this.goal) return false
    this.goal = undefined
    this.consecutiveEmptyTurns = 0
    this.persistCurrent()
    this.notify()
    return true
  }

  accountTurnUsage(delta: GoalTurnUsageDelta): GoalTurnAccountingResult {
    if (!this.goal) {
      return {
        goal: undefined,
        transitionedToBudgetLimited: false,
        transitionedToBlockedOnEmpty: false
      }
    }
    const prevStatus = this.goal.status
    const nextTokens = this.goal.tokensUsed + Math.max(0, Math.round(delta.tokensDelta))
    const nextTime = this.goal.timeUsedSeconds + Math.max(0, Math.round(delta.elapsedSeconds))
    const nextTurns = this.goal.continuationTurns + 1
    let nextStatus: ThreadGoalStatus = prevStatus
    let transitionedToBudgetLimited = false
    let transitionedToBlockedOnEmpty = false

    if (delta.emptyResponse) {
      this.consecutiveEmptyTurns += 1
    } else {
      this.consecutiveEmptyTurns = 0
    }

    if (
      prevStatus === "active" &&
      this.goal.tokenBudget !== undefined &&
      nextTokens >= this.goal.tokenBudget
    ) {
      nextStatus = "budget_limited"
      transitionedToBudgetLimited = true
    } else if (
      prevStatus === "active" &&
      this.consecutiveEmptyTurns >= MAX_CONSECUTIVE_EMPTY_GOAL_TURNS
    ) {
      nextStatus = "blocked"
      transitionedToBlockedOnEmpty = true
    }

    this.goal = {
      ...this.goal,
      status: nextStatus,
      tokensUsed: nextTokens,
      timeUsedSeconds: nextTime,
      continuationTurns: nextTurns,
      updatedAt: Date.now()
    }
    this.persistCurrent()
    this.notify()
    return {
      goal: this.goal,
      transitionedToBudgetLimited,
      transitionedToBlockedOnEmpty
    }
  }
}

export function createGoalTools(
  store: GoalStore,
  isPersistentEnabled: () => boolean
): ReadonlyArray<WorkspaceTool> {
  const getGoalTool: WorkspaceTool = {
    name: "get_goal",
    description:
      "Retrieve the active thread goal, its full objective, status, token usage, and remaining token budget.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {},
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "",
    executeRaw: (): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const goal = store.getGoal()
        const remainingTokens =
          goal && goal.tokenBudget !== undefined
            ? Math.max(0, goal.tokenBudget - goal.tokensUsed)
            : null
        return {
          ok: true,
          preview: goal ? `${goal.status} · ${formatTokensCompact(goal.tokensUsed)} tok` : "none",
          content: JSON.stringify({ goal: goal ?? null, remainingTokens }, null, 2)
        }
      })
  }

  const createGoalTool: WorkspaceTool = {
    name: "create_goal",
    description:
      "Create a persistent multi-turn thread goal with an objective and optional token_budget. Fails if an unfinished goal already exists.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        objective: {
          type: "string",
          description: "Full end-state objective for the thread goal."
        },
        token_budget: {
          type: "number",
          description: "Optional positive integer token budget cap."
        }
      },
      required: ["objective"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(CreateGoalArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const obj = decoded.value.objective.trim()
      return obj.length > 48 ? `${obj.slice(0, 47)}…` : obj
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        if (!isPersistentEnabled()) {
          return {
            ok: false,
            preview: "persistent mode required",
            content: "Goal tools require persistent mode (`/persistent` or `/goal <objective>`)."
          }
        }
        const existing = store.getGoal()
        if (existing && existing.status !== "complete" && existing.status !== "budget_limited") {
          return {
            ok: false,
            preview: "goal already active",
            content:
              "Cannot create a new goal because this thread already has an unfinished goal; complete or clear the existing goal first."
          }
        }
        const decoded = Schema.decodeOption(CreateGoalArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid `create_goal` arguments. Required: `objective` (non-empty string). Optional: `token_budget` (positive number)."
          }
        }
        const objective = decoded.value.objective.trim()
        if (objective.length === 0) {
          return {
            ok: false,
            preview: "empty objective",
            content: "Goal objective must be non-empty."
          }
        }
        const budget = decoded.value.token_budget
        if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0)) {
          return {
            ok: false,
            preview: "invalid budget",
            content: "`token_budget` must be a positive number."
          }
        }
        const created = store.createGoal(objective, budget)
        return {
          ok: true,
          preview: `created (${created.goalId})`,
          content: JSON.stringify({ goal: created }, null, 2)
        }
      })
  }

  const updateGoalTool: WorkspaceTool = {
    name: "update_goal",
    description:
      "Update the active thread goal status to 'complete' (only after authoritative verification passes), 'blocked' (only after 3 consecutive turns on the same external blocker), or 'paused' (only if explicitly requested by the user).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: "Target terminal or paused status: 'complete', 'blocked', or 'paused'.",
          enum: ["complete", "blocked", "paused"]
        }
      },
      required: ["status"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(UpdateGoalArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? decoded.value.status : ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const existing = store.getGoal()
        if (!existing) {
          return {
            ok: false,
            preview: "no active goal",
            content: "No thread goal exists to update."
          }
        }
        const decoded = Schema.decodeOption(UpdateGoalArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid `update_goal` arguments. Required: `status` ('complete' | 'blocked' | 'paused')."
          }
        }
        const target = decoded.value.status.trim().toLowerCase()
        if (target !== "complete" && target !== "blocked" && target !== "paused") {
          return {
            ok: false,
            preview: "forbidden status",
            content:
              "update_goal can only mark the existing goal 'complete', 'blocked', or 'paused' at the user's explicit request; resume and budget_limited changes are controlled by the user or system."
          }
        }
        if (existing.status === "budget_limited" && target === "paused") {
          return {
            ok: false,
            preview: "budget_limited takes precedence",
            content: "Goal is already budget_limited; budget_limited takes precedence over paused."
          }
        }
        const updated = store.setStatus(target)
        const budgetReport =
          updated && target === "complete" && updated.tokenBudget !== undefined
            ? `Consumed ${formatTokensCompact(updated.tokensUsed)} / ${formatTokensCompact(updated.tokenBudget)} tokens in ${formatGoalElapsedSeconds(updated.timeUsedSeconds)}.`
            : undefined
        return {
          ok: true,
          preview: target,
          content: JSON.stringify(
            {
              goal: updated ?? null,
              completionBudgetReport: budgetReport ?? null
            },
            null,
            2
          )
        }
      })
  }

  return [getGoalTool, createGoalTool, updateGoalTool]
}
