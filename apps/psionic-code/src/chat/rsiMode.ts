/**
 * Layer 2/3 — `/rsi` Recursive Self-Improvement mode for Psionic Code.
 *
 * Unites autonomous local workspace scientific hillclimbing (similar to `/goal`
 * and `/persistent`, powered by OpenAgents RSI's Champion/Challenger 5-stage shift
 * discipline, `F1..F8` / `first_bad_seq` autopsy, `L-A..L-F` lever ladder, and
 * exact McNemar + paired task-cluster bootstrap statistical promotion gating from
 * `@openagentsinc/shared/rsi-shift-policy.ts`) with live OpenAgents Cloud
 * RSI-as-a-Service (`openagents.rsi.*` / `openagents.rsi_chat.*` via `/api/v1/invoke`).
 *
 * UI Boundary: USD credits only (`$XX.XX`, `$5.00` reserve floor). Zero crypto/sats.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  DEFAULT_OPENAGENTS_ORIGIN,
  type OpenAgentsStoredAuth
} from "../auth/openagentsAuth.ts"
import {
  RSI_PLATEAU_STREAK_FOR_LORA,
  RsiLeverKind,
  RsiTargetKind
} from "@openagentsinc/shared/rsi-service.ts"
import {
  computeExactOneSidedMcNemarPValue,
  evaluateRsiConfirmGate,
  formatRsiUsdCredits
} from "@openagentsinc/shared/rsi-shift-policy.ts"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "../tools/workspaceTools.ts"
import { parseGoalBudget } from "./goalMode.ts"

export const DEFAULT_RSI_CAP_USD_MICROS = 25_000_000 as const // $25.00
export const RSI_RESERVE_FLOOR_USD_MICROS = 5_000_000 as const // $5.00
export const DEFAULT_MAX_RSI_SHIFTS = 16 as const
const MAX_CONSECUTIVE_EMPTY_RSI_TURNS = 2

export const RsiLoopStatus = Schema.Literals([
  "onboarding",
  "active",
  "paused",
  "blocked",
  "budget_limited",
  "complete"
])
export type RsiLoopStatus = typeof RsiLoopStatus.Type

export const RsiFailureMode = Schema.Literals([
  "F1_premise_drift",
  "F2_blind_mutation",
  "F3_exact_calc_cfg",
  "F4_tool_grammar_trunc",
  "F5_epoch_memory_loss",
  "F6_premature_finish",
  "F7_dead_end_thrash",
  "F8_thinking_timeout_burn",
  "none"
])
export type RsiFailureMode = typeof RsiFailureMode.Type

export const RsiExperimentVerdict = Schema.Literals([
  "baseline",
  "promoted",
  "rolled_back",
  "aborted"
])
export type RsiExperimentVerdict = typeof RsiExperimentVerdict.Type

export const RsiExperimentReceipt = Schema.Struct({
  experimentId: Schema.NonEmptyString,
  shift: Schema.Number,
  lever: RsiLeverKind,
  failureMode: RsiFailureMode,
  firstBadSeq: Schema.optionalKey(Schema.String),
  hypothesis: Schema.String,
  baselineScoreBps: Schema.Number,
  candidateScoreBps: Schema.Number,
  deltaBps: Schema.Number,
  rescuesN01: Schema.Number,
  regressionsN10: Schema.Number,
  pMcNemarOneSided: Schema.Number,
  bootstrapLow95Bps: Schema.optionalKey(Schema.Number),
  bootstrapHigh95Bps: Schema.optionalKey(Schema.Number),
  verdict: RsiExperimentVerdict,
  checkpointId: Schema.optionalKey(Schema.String),
  notes: Schema.String,
  timestamp: Schema.String
})
export type RsiExperimentReceipt = typeof RsiExperimentReceipt.Type

export const RsiSessionLoop = Schema.Struct({
  loopId: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  objective: Schema.NonEmptyString,
  targetKind: RsiTargetKind,
  status: RsiLoopStatus,
  mode: Schema.Literals(["local", "cloud"]),
  cloudLoopId: Schema.optionalKey(Schema.String),
  cloudSlug: Schema.optionalKey(Schema.String),
  benchmarkCmd: Schema.optionalKey(Schema.String),
  direction: Schema.Literals(["maximize", "minimize"]),
  capUsdMicros: Schema.Number,
  tokenBudget: Schema.optionalKey(Schema.Number),
  tokensUsed: Schema.Number,
  timeUsedSeconds: Schema.Number,
  continuationTurns: Schema.Number,
  baselineScoreBps: Schema.optionalKey(Schema.Number),
  championScoreBps: Schema.optionalKey(Schema.Number),
  championRef: Schema.optionalKey(Schema.String),
  activeLever: RsiLeverKind,
  plateauStreak: Schema.Number,
  shiftCount: Schema.Number,
  promotionsCount: Schema.Number,
  rollbacksCount: Schema.Number,
  experiments: Schema.Array(RsiExperimentReceipt),
  createdAt: Schema.Number,
  updatedAt: Schema.Number
})
export type RsiSessionLoop = typeof RsiSessionLoop.Type

const RsiSessionLoopJson = Schema.fromJsonString(RsiSessionLoop)

export const RSI_LEVER_LADDER: ReadonlyArray<typeof RsiLeverKind.Type> = [
  "L-A_prompt_context",
  "L-B_skill_tool_recipe",
  "L-C_repo_code_harness",
  "L-D_operator_policy",
  "L-E_exact_authority_core",
  "L-F_sovereign_lora"
]

export const RSI_USAGE = [
  "Usage:",
  "  /rsi                                          Show active RSI loop status or start guided onboarding",
  '  /rsi <objective> [--bench "<cmd>"] [--cap $25] [--budget 200k] [--lever L-C] [--minimize] [--cloud]',
  "  /rsi status [loop-id|slug]                    Inspect local RSI trajectory (and Cloud loop if specified/linked)",
  "  /rsi scorecard [loop-id|slug]                 Render auditable Baseline -> Champion Markdown scorecard",
  "  /rsi run-shift [loop-id|slug]                 Execute one bounded 5-stage RSI shift (alias: /rsi shift)",
  "  /rsi pause [loop-id|slug]                     Pause autonomous RSI shifts",
  "  /rsi resume [loop-id|slug]                    Resume paused RSI shifts (alias: /rsi start)",
  "  /rsi cap <$USD> [loop-id|slug]                Set monthly Cloud USD credit cap ($5.00 reserve floor)",
  "  /rsi mine [git|atif|support] [--path DIR]     Cold-start mine a 3-split Dev/Confirm/Vault benchmark",
  "  /rsi clear                                    Clear the active local RSI loop for this session"
].join("\n")

export type ParsedRsiCommand =
  | { readonly kind: "status-or-onboard" }
  | { readonly kind: "help" }
  | { readonly kind: "status"; readonly loopRef?: string | undefined }
  | { readonly kind: "scorecard"; readonly loopRef?: string | undefined }
  | { readonly kind: "pause"; readonly loopRef?: string | undefined }
  | { readonly kind: "resume"; readonly loopRef?: string | undefined }
  | { readonly kind: "run-shift"; readonly loopRef?: string | undefined }
  | {
      readonly kind: "cap"
      readonly capUsdMicros: number
      readonly capFormatted: string
      readonly loopRef?: string | undefined
    }
  | {
      readonly kind: "mine"
      readonly source: "git" | "atif" | "support"
      readonly sourcePath?: string | undefined
      readonly cloud: boolean
    }
  | { readonly kind: "clear" }
  | {
      readonly kind: "start-loop"
      readonly objective: string
      readonly benchmarkCmd?: string | undefined
      readonly capUsdMicros?: number | undefined
      readonly tokenBudget?: number | undefined
      readonly lever?: typeof RsiLeverKind.Type | undefined
      readonly direction: "maximize" | "minimize"
      readonly cloud: boolean
    }
  | { readonly kind: "invalid"; readonly message: string }

export function resolveRsiDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "rsi")
}

export function resolveRsiFilePath(sessionId: string, homeDir: string = os.homedir()): string {
  const safeId = sessionId.replace(/[^A-Za-z0-9._-]/g, "_")
  return path.join(resolveRsiDir(homeDir), `${safeId}.json`)
}

export function loadRsiSessionLoop(
  sessionId: string,
  homeDir: string = os.homedir()
): RsiSessionLoop | undefined {
  const filePath = resolveRsiFilePath(sessionId, homeDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(RsiSessionLoopJson)(raw)
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

export function saveRsiSessionLoop(
  loop: RsiSessionLoop,
  homeDir: string = os.homedir()
): void {
  const filePath = resolveRsiFilePath(loop.sessionId, homeDir)
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const encoded = Schema.encodeSync(RsiSessionLoopJson)(loop)
    fs.writeFileSync(filePath, `${encoded}\n`, { encoding: "utf8", mode: 0o600 })
  } catch {
    // Never crash interactive chat on RSI persistence failure
  }
}

export function clearRsiSessionLoopFile(
  sessionId: string,
  homeDir: string = os.homedir()
): void {
  const filePath = resolveRsiFilePath(sessionId, homeDir)
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup errors
  }
}

export function parseUsdCapMicros(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  const match = /^\$?(\d+(?:\.\d{1,2})?)$/.exec(trimmed)
  if (!match?.[1]) return undefined
  const dollars = Number.parseFloat(match[1])
  if (!Number.isFinite(dollars) || dollars <= 0) return undefined
  return Math.round(dollars * 1_000_000)
}

export function parseRsiLeverToken(raw: string | undefined): typeof RsiLeverKind.Type | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "l-a" || lower === "la" || lower === "l-a_prompt_context" || lower === "prompt") {
    return "L-A_prompt_context"
  }
  if (lower === "l-b" || lower === "lb" || lower === "l-b_skill_tool_recipe" || lower === "skill") {
    return "L-B_skill_tool_recipe"
  }
  if (lower === "l-c" || lower === "lc" || lower === "l-c_repo_code_harness" || lower === "code") {
    return "L-C_repo_code_harness"
  }
  if (lower === "l-d" || lower === "ld" || lower === "l-d_operator_policy" || lower === "policy") {
    return "L-D_operator_policy"
  }
  if (lower === "l-e" || lower === "le" || lower === "l-e_exact_authority_core" || lower === "authority") {
    return "L-E_exact_authority_core"
  }
  if (lower === "l-f" || lower === "lf" || lower === "l-f_sovereign_lora" || lower === "lora") {
    return "L-F_sovereign_lora"
  }
  return undefined
}

export function parseRsiFailureMode(raw: string | undefined): RsiFailureMode {
  const lower = (raw ?? "").trim().toLowerCase()
  if (lower === "f1" || lower === "f1_premise_drift") return "F1_premise_drift"
  if (lower === "f2" || lower === "f2_blind_mutation") return "F2_blind_mutation"
  if (lower === "f3" || lower === "f3_exact_calc_cfg") return "F3_exact_calc_cfg"
  if (lower === "f4" || lower === "f4_tool_grammar_trunc") return "F4_tool_grammar_trunc"
  if (lower === "f5" || lower === "f5_epoch_memory_loss") return "F5_epoch_memory_loss"
  if (lower === "f6" || lower === "f6_premature_finish") return "F6_premature_finish"
  if (lower === "f7" || lower === "f7_dead_end_thrash") return "F7_dead_end_thrash"
  if (lower === "f8" || lower === "f8_thinking_timeout_burn") return "F8_thinking_timeout_burn"
  return "none"
}

export function shortLeverLabel(lever: typeof RsiLeverKind.Type): string {
  const idx = lever.indexOf("_")
  return idx > 0 ? lever.slice(0, idx) : lever
}

export function nextEscalatedLever(
  current: typeof RsiLeverKind.Type
): typeof RsiLeverKind.Type {
  const idx = RSI_LEVER_LADDER.indexOf(current)
  if (idx < 0 || idx >= RSI_LEVER_LADDER.length - 1) {
    return "L-F_sovereign_lora"
  }
  return RSI_LEVER_LADDER[idx + 1]!
}

export function formatScoreBps(bps: number | undefined): string {
  if (bps === undefined || !Number.isFinite(bps)) return "—"
  return `${(bps / 100).toFixed(2)}%`
}

export function formatDeltaBps(deltaBps: number): string {
  const sign = deltaBps >= 0 ? "+" : ""
  return `${sign}${(deltaBps / 100).toFixed(2)}%`
}

function tokenizeRsiArgs(raw: string): Array<string> {
  const tokens: Array<string> = []
  let current = ""
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (quote !== null) {
      if (ch === quote) {
        quote = null
      } else if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        i += 1
        current += raw[i]!
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

export function parseRsiCommand(rawArgs: string): ParsedRsiCommand {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) {
    return { kind: "status-or-onboard" }
  }

  const tokens = tokenizeRsiArgs(trimmed)
  const first = (tokens[0] ?? "").toLowerCase()
  const restTokens = tokens.slice(1)
  const restText = restTokens.join(" ").trim()

  if (first === "help" || first === "--help" || first === "-h" || first === "?") {
    return { kind: "help" }
  }
  if (first === "clear" || first === "reset") {
    return { kind: "clear" }
  }
  if (first === "status") {
    return { kind: "status", ...(restText.length > 0 ? { loopRef: restText } : {}) }
  }
  if (first === "scorecard" || first === "ledger") {
    return { kind: "scorecard", ...(restText.length > 0 ? { loopRef: restText } : {}) }
  }
  if (first === "pause") {
    return { kind: "pause", ...(restText.length > 0 ? { loopRef: restText } : {}) }
  }
  if (first === "resume" || first === "start") {
    return { kind: "resume", ...(restText.length > 0 ? { loopRef: restText } : {}) }
  }
  if (first === "run-shift" || first === "run_shift" || first === "shift") {
    return { kind: "run-shift", ...(restText.length > 0 ? { loopRef: restText } : {}) }
  }
  if (first === "cap") {
    if (restTokens.length === 1) {
      const micros = parseUsdCapMicros(restTokens[0])
      if (micros !== undefined) {
        return {
          kind: "cap",
          capUsdMicros: micros,
          capFormatted: formatRsiUsdCredits(micros)
        }
      }
      return { kind: "invalid", message: `Invalid USD credit cap "${restTokens[0]}".\n${RSI_USAGE}` }
    }
    if (restTokens.length === 2) {
      const [a, b] = restTokens as [string, string]
      const aMicros = parseUsdCapMicros(a)
      const bMicros = parseUsdCapMicros(b)
      if (aMicros !== undefined && bMicros === undefined) {
        return {
          kind: "cap",
          capUsdMicros: aMicros,
          capFormatted: formatRsiUsdCredits(aMicros),
          loopRef: b
        }
      }
      if (bMicros !== undefined && aMicros === undefined) {
        return {
          kind: "cap",
          capUsdMicros: bMicros,
          capFormatted: formatRsiUsdCredits(bMicros),
          loopRef: a
        }
      }
    }
    return { kind: "invalid", message: `Invalid /rsi cap syntax.\n${RSI_USAGE}` }
  }

  if (first === "mine") {
    let source: "git" | "atif" | "support" = "git"
    let sourcePath: string | undefined
    let cloud = false
    for (let i = 0; i < restTokens.length; i += 1) {
      const tok = restTokens[i]!
      const lower = tok.toLowerCase()
      if (lower === "git" || lower === "atif" || lower === "support") {
        source = lower
        continue
      }
      if (lower === "--cloud") {
        cloud = true
        continue
      }
      if (lower === "--path" || lower === "-p") {
        const next = restTokens[i + 1]
        if (!next) {
          return { kind: "invalid", message: "Missing value for --path in /rsi mine." }
        }
        sourcePath = next
        i += 1
        continue
      }
      if (!tok.startsWith("-") && !sourcePath) {
        sourcePath = tok
        continue
      }
      return { kind: "invalid", message: `Unknown option "${tok}" in /rsi mine.\n${RSI_USAGE}` }
    }
    return { kind: "mine", source, ...(sourcePath ? { sourcePath } : {}), cloud }
  }

  // Otherwise parse `/rsi [--bench CMD] [--cap $USD] [--budget TOKENS] [--lever L-C] [--minimize] [--cloud] <objective>`
  let benchmarkCmd: string | undefined
  let capUsdMicros: number | undefined
  let tokenBudget: number | undefined
  let lever: typeof RsiLeverKind.Type | undefined
  let direction: "maximize" | "minimize" = "maximize"
  let cloud = false
  const objectiveParts: Array<string> = []

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    if (tok === "--bench" || tok === "--benchmark" || tok === "--verify") {
      const next = tokens[i + 1]
      if (!next) {
        return { kind: "invalid", message: `Missing command for ${tok}.` }
      }
      benchmarkCmd = next
      i += 1
      continue
    }
    if (tok === "--cap" || tok === "--cap-usd") {
      const next = tokens[i + 1]
      const micros = parseUsdCapMicros(next)
      if (micros === undefined) {
        return {
          kind: "invalid",
          message: `Invalid ${tok} value "${next ?? ""}". Expected USD amount like $25 or 40.`
        }
      }
      capUsdMicros = micros
      i += 1
      continue
    }
    if (tok === "--budget") {
      const next = tokens[i + 1]
      const parsedBudget = parseGoalBudget(next)
      if (parsedBudget === undefined) {
        return {
          kind: "invalid",
          message: `Invalid --budget value "${next ?? ""}". Expected e.g. 200k or 1m.`
        }
      }
      tokenBudget = parsedBudget
      i += 1
      continue
    }
    if (tok === "--lever") {
      const next = tokens[i + 1]
      const parsedLever = parseRsiLeverToken(next)
      if (!parsedLever) {
        return {
          kind: "invalid",
          message: `Invalid --lever value "${next ?? ""}". Expected L-A, L-B, L-C, L-D, L-E, or L-F.`
        }
      }
      lever = parsedLever
      i += 1
      continue
    }
    if (tok === "--minimize") {
      direction = "minimize"
      continue
    }
    if (tok === "--maximize") {
      direction = "maximize"
      continue
    }
    if (tok === "--cloud") {
      cloud = true
      continue
    }
    if (tok.startsWith("-") && objectiveParts.length === 0) {
      return { kind: "invalid", message: `Unknown /rsi option "${tok}".\n${RSI_USAGE}` }
    }
    objectiveParts.push(tok)
  }

  const objective = objectiveParts.join(" ").trim()
  if (objective.length === 0) {
    return { kind: "invalid", message: `Missing RSI objective.\n${RSI_USAGE}` }
  }

  return {
    kind: "start-loop",
    objective,
    ...(benchmarkCmd ? { benchmarkCmd } : {}),
    ...(capUsdMicros !== undefined ? { capUsdMicros } : {}),
    ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    ...(lever ? { lever } : {}),
    direction,
    cloud
  }
}

export class RsiLoopStore {
  private readonly sessionId: string
  private readonly homeDir: string
  private readonly persist: boolean
  private loop: RsiSessionLoop | undefined
  private consecutiveEmptyTurns = 0

  constructor(options: {
    readonly sessionId: string
    readonly homeDir?: string | undefined
    readonly persist?: boolean | undefined
  }) {
    this.sessionId = options.sessionId
    this.homeDir = options.homeDir ?? os.homedir()
    this.persist = options.persist !== false
    if (this.persist) {
      this.loop = loadRsiSessionLoop(this.sessionId, this.homeDir)
    }
  }

  getLoop(): RsiSessionLoop | undefined {
    return this.loop
  }

  createLoop(input: {
    readonly objective: string
    readonly targetKind?: typeof RsiTargetKind.Type | undefined
    readonly mode?: "local" | "cloud" | undefined
    readonly benchmarkCmd?: string | undefined
    readonly direction?: "maximize" | "minimize" | undefined
    readonly capUsdMicros?: number | undefined
    readonly tokenBudget?: number | undefined
    readonly activeLever?: typeof RsiLeverKind.Type | undefined
    readonly cloudLoopId?: string | undefined
    readonly cloudSlug?: string | undefined
  }): RsiSessionLoop {
    const now = Date.now()
    const loopId = `rsi-${crypto.randomBytes(4).toString("hex")}`
    const created: RsiSessionLoop = {
      loopId,
      sessionId: this.sessionId,
      objective: input.objective.trim(),
      targetKind: input.targetKind ?? "codebase",
      status: "active",
      mode: input.mode ?? "local",
      ...(input.cloudLoopId ? { cloudLoopId: input.cloudLoopId } : {}),
      ...(input.cloudSlug ? { cloudSlug: input.cloudSlug } : {}),
      ...(input.benchmarkCmd ? { benchmarkCmd: input.benchmarkCmd.trim() } : {}),
      direction: input.direction ?? "maximize",
      capUsdMicros: input.capUsdMicros ?? DEFAULT_RSI_CAP_USD_MICROS,
      ...(input.tokenBudget !== undefined && input.tokenBudget > 0
        ? { tokenBudget: Math.floor(input.tokenBudget) }
        : {}),
      tokensUsed: 0,
      timeUsedSeconds: 0,
      continuationTurns: 0,
      activeLever: input.activeLever ?? "L-C_repo_code_harness",
      plateauStreak: 0,
      shiftCount: 0,
      promotionsCount: 0,
      rollbacksCount: 0,
      experiments: [],
      createdAt: now,
      updatedAt: now
    }
    this.loop = created
    this.consecutiveEmptyTurns = 0
    this.flush()
    return created
  }

  setStatus(status: RsiLoopStatus): RsiSessionLoop | undefined {
    if (!this.loop) return undefined
    this.loop = { ...this.loop, status, updatedAt: Date.now() }
    if (status === "active") this.consecutiveEmptyTurns = 0
    this.flush()
    return this.loop
  }

  setCapUsdMicros(capUsdMicros: number): RsiSessionLoop | undefined {
    if (!this.loop) return undefined
    this.loop = {
      ...this.loop,
      capUsdMicros: Math.max(1_000_000, Math.round(capUsdMicros)),
      updatedAt: Date.now()
    }
    this.flush()
    return this.loop
  }

  updateFields(patch: {
    readonly status?: RsiLoopStatus | undefined
    readonly benchmarkCmd?: string | undefined
    readonly activeLever?: typeof RsiLeverKind.Type | undefined
    readonly championRef?: string | undefined
    readonly cloudLoopId?: string | undefined
    readonly cloudSlug?: string | undefined
  }): RsiSessionLoop | undefined {
    if (!this.loop) return undefined
    this.loop = {
      ...this.loop,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.benchmarkCmd !== undefined ? { benchmarkCmd: patch.benchmarkCmd } : {}),
      ...(patch.activeLever !== undefined ? { activeLever: patch.activeLever } : {}),
      ...(patch.championRef !== undefined ? { championRef: patch.championRef } : {}),
      ...(patch.cloudLoopId !== undefined ? { cloudLoopId: patch.cloudLoopId } : {}),
      ...(patch.cloudSlug !== undefined ? { cloudSlug: patch.cloudSlug } : {}),
      updatedAt: Date.now()
    }
    this.flush()
    return this.loop
  }

  recordExperiment(input: {
    readonly hypothesis: string
    readonly lever?: typeof RsiLeverKind.Type | undefined
    readonly failureMode?: RsiFailureMode | undefined
    readonly firstBadSeq?: string | undefined
    readonly baselineScoreBps?: number | undefined
    readonly candidateScoreBps: number
    readonly rescuesN01?: number | undefined
    readonly regressionsN10?: number | undefined
    readonly taskBaseBps?: ReadonlyArray<number> | undefined
    readonly taskCandBps?: ReadonlyArray<number> | undefined
    readonly goldenRegressed?: boolean | undefined
    readonly harnessErrors?: number | undefined
    readonly efficiencyGainBps?: number | undefined
    readonly isBaseline?: boolean | undefined
    readonly checkpointId?: string | undefined
    readonly notes?: string | undefined
  }): {
    readonly loop: RsiSessionLoop
    readonly receipt: RsiExperimentReceipt
    readonly escalateLeverHint?: string | undefined
  } {
    if (!this.loop) {
      throw new Error("No active RSI loop exists for this session. Start one with `/rsi <objective>`.")
    }
    const nowIso = new Date().toISOString()
    const lever = input.lever ?? this.loop.activeLever
    const failureMode = input.failureMode ?? "none"
    const isBaseline = input.isBaseline === true || this.loop.baselineScoreBps === undefined

    const baseBps =
      input.baselineScoreBps ?? this.loop.championScoreBps ?? input.candidateScoreBps
    let candBps = Math.round(input.candidateScoreBps)
    let rescuesN01 = Math.max(0, Math.trunc(input.rescuesN01 ?? 0))
    let regressionsN10 = Math.max(0, Math.trunc(input.regressionsN10 ?? 0))
    let deltaBps =
      this.loop.direction === "minimize" ? baseBps - candBps : candBps - baseBps
    let pMcNemar = 1
    let bootLow: number | undefined
    let bootHigh: number | undefined
    let verdict: RsiExperimentVerdict

    if (isBaseline) {
      verdict = "baseline"
      deltaBps = 0
      pMcNemar = 1
    } else if (
      input.taskBaseBps &&
      input.taskCandBps &&
      input.taskBaseBps.length > 0 &&
      input.taskCandBps.length > 0
    ) {
      const gate = evaluateRsiConfirmGate({
        direction: this.loop.direction,
        taskBaseBps: input.taskBaseBps,
        taskCandBps: input.taskCandBps,
        goldenRegressed: input.goldenRegressed === true,
        harnessErrors: Math.max(0, Math.trunc(input.harnessErrors ?? 0)),
        ...(input.efficiencyGainBps !== undefined
          ? { efficiencyGainBps: input.efficiencyGainBps }
          : {})
      })
      candBps = gate.candidateScoreBps
      rescuesN01 = gate.rescuesN01
      regressionsN10 = gate.regressionsN10
      deltaBps = gate.confirmDeltaBps
      pMcNemar = gate.pMcNemarOneSided
      bootLow = gate.bootstrapLow95Bps
      bootHigh = gate.bootstrapHigh95Bps
      verdict = gate.passed
        ? "promoted"
        : (input.harnessErrors ?? 0) > 0
          ? "aborted"
          : "rolled_back"
    } else {
      pMcNemar = computeExactOneSidedMcNemarPValue(rescuesN01, regressionsN10)
      const clean = input.goldenRegressed !== true && (input.harnessErrors ?? 0) === 0
      const statPass =
        rescuesN01 + regressionsN10 >= 4
          ? rescuesN01 > regressionsN10 && regressionsN10 <= 1 && pMcNemar <= 0.05
          : deltaBps > 0 && regressionsN10 === 0
      verdict = !clean ? "aborted" : statPass ? "promoted" : "rolled_back"
    }

    const nextShift = isBaseline ? this.loop.shiftCount : this.loop.shiftCount + 1
    const expNum = this.loop.experiments.length + 1
    const receipt: RsiExperimentReceipt = {
      experimentId: `exp-${String(expNum).padStart(3, "0")}`,
      shift: nextShift,
      lever,
      failureMode,
      ...(input.firstBadSeq ? { firstBadSeq: input.firstBadSeq } : {}),
      hypothesis: input.hypothesis.trim(),
      baselineScoreBps: Math.round(baseBps),
      candidateScoreBps: candBps,
      deltaBps: Math.round(deltaBps),
      rescuesN01,
      regressionsN10,
      pMcNemarOneSided: Number(pMcNemar.toFixed(6)),
      ...(bootLow !== undefined ? { bootstrapLow95Bps: bootLow } : {}),
      ...(bootHigh !== undefined ? { bootstrapHigh95Bps: bootHigh } : {}),
      verdict,
      ...(input.checkpointId ? { checkpointId: input.checkpointId } : {}),
      notes: (input.notes ?? "").trim(),
      timestamp: nowIso
    }

    let nextBaseline = this.loop.baselineScoreBps
    let nextChampion = this.loop.championScoreBps
    let nextPlateau = this.loop.plateauStreak
    let nextPromos = this.loop.promotionsCount
    let nextRollbacks = this.loop.rollbacksCount

    if (verdict === "baseline") {
      nextBaseline = candBps
      nextChampion = candBps
      nextPlateau = 0
    } else if (verdict === "promoted") {
      nextChampion = candBps
      nextPlateau = 0
      nextPromos += 1
    } else if (verdict === "rolled_back") {
      nextPlateau += 1
      nextRollbacks += 1
    }

    let escalateLeverHint: string | undefined
    if (nextPlateau >= RSI_PLATEAU_STREAK_FOR_LORA) {
      const nextLever = nextEscalatedLever(lever)
      if (nextLever !== lever) {
        escalateLeverHint = `Plateau streak reached ${nextPlateau}. Consider escalating lever from ${shortLeverLabel(lever)} to ${shortLeverLabel(nextLever)} (${nextLever}).`
      }
    }

    this.loop = {
      ...this.loop,
      ...(nextBaseline !== undefined ? { baselineScoreBps: nextBaseline } : {}),
      ...(nextChampion !== undefined ? { championScoreBps: nextChampion } : {}),
      activeLever: lever,
      plateauStreak: nextPlateau,
      shiftCount: nextShift,
      promotionsCount: nextPromos,
      rollbacksCount: nextRollbacks,
      experiments: [...this.loop.experiments, receipt],
      updatedAt: Date.now()
    }
    this.flush()
    return { loop: this.loop, receipt, ...(escalateLeverHint ? { escalateLeverHint } : {}) }
  }

  accountTurn(delta: {
    readonly tokensUsed: number
    readonly elapsedSeconds: number
    readonly isContinuation: boolean
    readonly emptyResponse: boolean
  }): {
    readonly loop: RsiSessionLoop | undefined
    readonly transitionedToBudgetLimited: boolean
    readonly transitionedToBlockedOnEmpty: boolean
  } {
    if (!this.loop) {
      return {
        loop: undefined,
        transitionedToBudgetLimited: false,
        transitionedToBlockedOnEmpty: false
      }
    }

    const addedTokens = Math.max(0, Math.floor(delta.tokensUsed))
    const addedSeconds = Math.max(0, Math.floor(delta.elapsedSeconds))
    const nextTokens = this.loop.tokensUsed + addedTokens
    const nextTime = this.loop.timeUsedSeconds + addedSeconds
    const nextContinuations =
      this.loop.continuationTurns + (delta.isContinuation ? 1 : 0)

    let nextStatus: RsiLoopStatus = this.loop.status
    let transitionedToBudgetLimited = false
    let transitionedToBlockedOnEmpty = false

    if (delta.emptyResponse) {
      this.consecutiveEmptyTurns += 1
    } else {
      this.consecutiveEmptyTurns = 0
    }

    if (
      nextStatus === "active" &&
      this.loop.tokenBudget !== undefined &&
      nextTokens >= this.loop.tokenBudget
    ) {
      nextStatus = "budget_limited"
      transitionedToBudgetLimited = true
    } else if (
      nextStatus === "active" &&
      this.consecutiveEmptyTurns >= MAX_CONSECUTIVE_EMPTY_RSI_TURNS
    ) {
      nextStatus = "blocked"
      transitionedToBlockedOnEmpty = true
    }

    this.loop = {
      ...this.loop,
      status: nextStatus,
      tokensUsed: nextTokens,
      timeUsedSeconds: nextTime,
      continuationTurns: nextContinuations,
      updatedAt: Date.now()
    }
    this.flush()
    return {
      loop: this.loop,
      transitionedToBudgetLimited,
      transitionedToBlockedOnEmpty
    }
  }

  clear(): void {
    this.loop = undefined
    this.consecutiveEmptyTurns = 0
    if (this.persist) {
      clearRsiSessionLoopFile(this.sessionId, this.homeDir)
    }
  }

  private flush(): void {
    if (!this.persist || !this.loop) return
    saveRsiSessionLoop(this.loop, this.homeDir)
  }
}

// ---------------------------------------------------------------------------
// OpenAgents Cloud RSI-as-a-Service RPC client (`/api/v1/invoke`)
// ---------------------------------------------------------------------------

export type RsiCloudVerb =
  | "onboard"
  | "start"
  | "run_shift"
  | "status"
  | "pause"
  | "resume"
  | "set_cap"
  | "scorecard"
  | "mine_benchmark"

const CLOUD_VERB_TO_ACTION: Readonly<Record<RsiCloudVerb, string>> = {
  onboard: "openagents.rsi_chat.onboard",
  start: "openagents.rsi_chat.start",
  run_shift: "openagents.rsi.run_shift",
  status: "openagents.rsi_chat.status",
  pause: "openagents.rsi.pause",
  resume: "openagents.rsi.resume",
  set_cap: "openagents.rsi.set_cap",
  scorecard: "openagents.rsi.scorecard",
  mine_benchmark: "openagents.rsi.mine_benchmark"
}

function resolveCloudOrigin(auth: OpenAgentsStoredAuth | undefined): string {
  const envOrigin =
    process.env["OA_CONTROL_PLANE_ORIGIN"] ??
    process.env["OA_API_ORIGIN"] ??
    auth?.origin ??
    DEFAULT_OPENAGENTS_ORIGIN
  return envOrigin.replace(/\/api\/v1\/?$/i, "").replace(/\/+$/, "")
}

export async function invokeOpenAgentsRsiAction(options: {
  readonly verb: RsiCloudVerb
  readonly input: Record<string, unknown>
  readonly auth: OpenAgentsStoredAuth | undefined
  readonly scope?: string | undefined
  readonly scopeId?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Promise<
  | { readonly ok: true; readonly action: string; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly action: string; readonly error: string }
> {
  const action = CLOUD_VERB_TO_ACTION[options.verb]
  const token =
    options.auth?.accessToken ??
    process.env["OPENAGENTS_TOKEN"] ??
    process.env["OPENAGENTS_API_KEY"]
  if (!token || token.trim().length === 0) {
    return {
      ok: false,
      action,
      error: "Not logged in to OpenAgents Cloud. Run `/login` (or `psi login`) to call Cloud RSI actions."
    }
  }

  const origin = resolveCloudOrigin(options.auth)
  const fetchFn = options.fetchImpl ?? fetch
  const defaultTimeout =
    options.verb === "run_shift" ||
    options.verb === "onboard" ||
    options.verb === "mine_benchmark"
      ? 180_000
      : 30_000
  const timeoutMs = options.timeoutMs ?? defaultTimeout

  try {
    const res = await fetchFn(`${origin}/api/v1/invoke`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token.trim()}`
      },
      body: JSON.stringify({
        action,
        ...(options.scope ? { scope: options.scope } : {}),
        ...(options.scopeId ? { scope_id: options.scopeId } : {}),
        input: options.input,
        options: { version: 1 }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    })
    const rawText = await res.text()
    const redactedText = redactAtifContent(rawText)
    let parsed: Record<string, unknown> = {}
    try {
      const obj: unknown = JSON.parse(redactedText)
      if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>
      }
    } catch {
      parsed = { raw: redactedText.slice(0, 1000) }
    }

    if (!res.ok) {
      const errField = parsed["error"]
      const errMsg =
        typeof errField === "object" &&
        errField !== null &&
        typeof (errField as Record<string, unknown>)["message"] === "string"
          ? String((errField as Record<string, unknown>)["message"])
          : typeof errField === "string"
            ? errField
            : typeof parsed["message"] === "string"
              ? parsed["message"]
              : `HTTP ${res.status}`
      return { ok: false, action, error: errMsg }
    }

    const resultObj =
      typeof parsed["result"] === "object" &&
      parsed["result"] !== null &&
      !Array.isArray(parsed["result"])
        ? (parsed["result"] as Record<string, unknown>)
        : parsed
    return { ok: true, action, result: resultObj }
  } catch (error) {
    return {
      ok: false,
      action,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

// ---------------------------------------------------------------------------
// Prompts, Formatters & Footer Badge
// ---------------------------------------------------------------------------

export function formatRsiFooterBadge(loop: RsiSessionLoop | undefined): string | undefined {
  if (!loop) return undefined
  const lever = shortLeverLabel(loop.activeLever)
  if (loop.baselineScoreBps !== undefined && loop.championScoreBps !== undefined) {
    const delta =
      loop.direction === "minimize"
        ? loop.baselineScoreBps - loop.championScoreBps
        : loop.championScoreBps - loop.baselineScoreBps
    return `rsi:${loop.status} ${formatScoreBps(loop.baselineScoreBps)}→${formatScoreBps(loop.championScoreBps)} (${formatDeltaBps(delta)} · ${loop.promotionsCount}✓ · ${lever})`
  }
  return `rsi:${loop.status} (${loop.shiftCount} shifts · ${lever})`
}

export function formatRsiSummary(loop: RsiSessionLoop | undefined): string {
  if (!loop) {
    return `No active RSI loop in this session.\n\n${RSI_USAGE}`
  }
  const deltaBps =
    loop.baselineScoreBps !== undefined && loop.championScoreBps !== undefined
      ? loop.direction === "minimize"
        ? loop.baselineScoreBps - loop.championScoreBps
        : loop.championScoreBps - loop.baselineScoreBps
      : 0
  const lines: Array<string> = [
    `RSI Loop (${loop.loopId}) — ${loop.status} [${loop.mode}]`,
    `  Objective:   ${loop.objective}`,
    `  Trajectory:  Baseline ${formatScoreBps(loop.baselineScoreBps)} -> Champion ${formatScoreBps(loop.championScoreBps)} (Net ${formatDeltaBps(deltaBps)})`,
    `  Lever:       ${loop.activeLever} (plateau streak: ${loop.plateauStreak}/${RSI_PLATEAU_STREAK_FOR_LORA})`,
    `  Shifts:      ${loop.shiftCount} · Promotions: ${loop.promotionsCount} · Rollbacks: ${loop.rollbacksCount} · Experiments: ${loop.experiments.length}`,
    `  USD Cap:     ${formatRsiUsdCredits(loop.capUsdMicros)} (reserve floor ${formatRsiUsdCredits(RSI_RESERVE_FLOOR_USD_MICROS)})`,
    `  Usage:       ${loop.tokensUsed.toLocaleString("en-US")} tok${loop.tokenBudget !== undefined ? ` / ${loop.tokenBudget.toLocaleString("en-US")} budget` : ""} · ${loop.timeUsedSeconds}s`
  ]
  if (loop.benchmarkCmd) {
    lines.push(`  Benchmark:   ${loop.benchmarkCmd}`)
  }
  if (loop.cloudLoopId) {
    lines.push(`  Cloud Loop:  ${loop.cloudLoopId}${loop.cloudSlug ? ` (${loop.cloudSlug})` : ""}`)
  }
  return lines.join("\n")
}

export function formatRsiScorecard(loop: RsiSessionLoop | undefined): string {
  if (!loop) {
    return `No active RSI loop in this session.\n\n${RSI_USAGE}`
  }
  const deltaBps =
    loop.baselineScoreBps !== undefined && loop.championScoreBps !== undefined
      ? loop.direction === "minimize"
        ? loop.baselineScoreBps - loop.championScoreBps
        : loop.championScoreBps - loop.baselineScoreBps
      : 0

  const lines: Array<string> = [
    `# RSI Scorecard · ${loop.objective} (\`${loop.loopId}\`)`,
    "",
    `- **Status:** \`${loop.status}\` · **Mode:** \`${loop.mode}\` · **Lever:** \`${loop.activeLever}\``,
    `- **Trajectory:** Baseline **${formatScoreBps(loop.baselineScoreBps)}** -> Champion **${formatScoreBps(loop.championScoreBps)}** (Net Gain: **${formatDeltaBps(deltaBps)}**)`,
    `- **Cloud USD Credit Cap:** **${formatRsiUsdCredits(loop.capUsdMicros)}** (Reserve floor: **${formatRsiUsdCredits(RSI_RESERVE_FLOOR_USD_MICROS)}**)`,
    `- **Shifts:** ${loop.shiftCount} · **Promotions:** ${loop.promotionsCount} · **Rollbacks:** ${loop.rollbacksCount}`,
    ""
  ]

  if (loop.experiments.length === 0) {
    lines.push("_No baseline or challenger experiments recorded yet._")
    return lines.join("\n")
  }

  lines.push("| Exp | Shift | Verdict | Lever | Failure | Score | Delta | McNemar p | Regressions | Hypothesis |")
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
  for (const exp of loop.experiments.slice(-20)) {
    const hyp = exp.hypothesis.replace(/\|/g, "/").slice(0, 64)
    lines.push(
      `| \`${exp.experimentId}\` | ${exp.shift} | \`${exp.verdict}\` | \`${shortLeverLabel(exp.lever)}\` | \`${exp.failureMode === "none" ? "—" : exp.failureMode.slice(0, 2)}\` | ${formatScoreBps(exp.candidateScoreBps)} | ${formatDeltaBps(exp.deltaBps)} | ${exp.pMcNemarOneSided.toFixed(4)} | ${exp.regressionsN10} | ${hyp} |`
    )
  }
  return lines.join("\n")
}

export function buildActiveRsiSystemContext(loop: RsiSessionLoop): string {
  const lines = [
    "<rsi_loop>",
    `Active OpenAgents RSI Loop: ${loop.loopId} (status: ${loop.status}, mode: ${loop.mode})`,
    `Objective: ${loop.objective}`,
    `Direction: ${loop.direction} · Active Lever: ${loop.activeLever} · Plateau Streak: ${loop.plateauStreak}/${RSI_PLATEAU_STREAK_FOR_LORA}`,
    `Trajectory: Baseline ${formatScoreBps(loop.baselineScoreBps)} -> Champion ${formatScoreBps(loop.championScoreBps)} (${loop.promotionsCount} promoted, ${loop.rollbacksCount} rolled back across ${loop.shiftCount} shifts)`,
    `USD Credit Cap: ${formatRsiUsdCredits(loop.capUsdMicros)} (always preserve ${formatRsiUsdCredits(RSI_RESERVE_FLOOR_USD_MICROS)} reserve floor; USD credits only).`,
    ...(loop.benchmarkCmd ? [`Benchmark command: \`${loop.benchmarkCmd}\``] : []),
    ...(loop.cloudLoopId ? [`Linked Cloud RSI Loop: \`${loop.cloudLoopId}\``] : []),
    "",
    "OpenAgents RSI 5-Stage Shift Discipline (anti-Goodhart scientific hillclimbing):",
    "1. **Baseline & 3-Split Hygiene:** Establish a reproducible Baseline first (`Dev / Confirm / Vault` holdouts — never memorize or overfit to a holdout split, and NEVER weaken or modify the benchmark script). Run the benchmark ONCE synchronously via `bash` with `timeoutMs: 120000` (do NOT pipe through `tail` or repeat 3-4 times; never background-poll it) and immediately record Baseline with `rsi_record_experiment(is_baseline: true)`.",
    "2. **Explorer Autopsy (`first_bad_seq` + `F1..F8`):** Inspect real failing/slow cases before mutating anything. Use parallel `read`/`grep` calls (never waste sequential rounds running `bash sed -n` slices). Identify the earliest failure/bottleneck (`first_bad_seq`) and classify its failure mode (`F1_premise_drift`, `F2_blind_mutation`, `F3_exact_calc_cfg`, `F4_tool_grammar_trunc`, `F5_epoch_memory_loss`, `F6_premature_finish`, `F7_dead_end_thrash`, `F8_thinking_timeout_burn`).",
    "3. **Single-Causal Challenger Mutation (`L-A..L-F`):** Make ONE targeted, reversible `edit` per shift on the active lever (`L-A` prompt/context, `L-B` skill/tool recipe, `L-C` repo code/harness, `L-D` operator policy, `L-E` exact authority core, `L-F` sovereign LoRA) within your first 5 tool rounds so there is plenty of budget left to test and benchmark in the same shift.",
    "4. **Paired Evaluation & Statistical Promotion Gate:** Run unit tests (directly without `| tail`, so exit codes are never masked) AND the exact same benchmark command (`bash` with `timeoutMs: 120000`) ONCE against the Challenger, then call `rsi_record_experiment` passing paired `task_base_bps` and `task_cand_bps` arrays (exact one-sided McNemar `p <= 0.05` + paired bootstrap 95% CI, zero regressions).",
    "5. **Promote or Roll Back Cleanly:** If `verdict === 'promoted'`, keep the new Champion. If `verdict === 'rolled_back'` or `'aborted'`, revert the Challenger mutation cleanly with `git checkout -- <file>` so the workspace always stays at the verified Champion!",
    "6. **Completion:** Call `rsi_update_loop(status: 'complete')` only after real, statistically verified benchmark gains are promoted and tests pass, or `status: 'blocked'` if an external blocker requires the user.",
    "</rsi_loop>"
  ]
  return lines.join("\n")
}

export function buildRsiStartPrompt(loop: RsiSessionLoop): string {
  if (loop.mode === "cloud") {
    return [
      `Start OpenAgents Cloud RSI onboarding for: ${loop.objective}`,
      `Use \`rsi_cloud(verb: "onboard", goal_statement: ...)\` to synthesize and seal a 3-split Dev/Confirm/Vault benchmark, run Day-Zero calibration (Null, Baseline, CV, Confirm 403), apply the ${formatRsiUsdCredits(loop.capUsdMicros)} monthly Cloud USD Credit cap (keeping the ${formatRsiUsdCredits(RSI_RESERVE_FLOOR_USD_MICROS)} reserve floor), and record the linked \`cloud_loop_id\` via \`rsi_update_loop\`.`
    ].join("\n")
  }
  return [
    `Start autonomous OpenAgents RSI loop (${loop.loopId}): ${loop.objective}`,
    loop.benchmarkCmd
      ? `Run the benchmark command (\`${loop.benchmarkCmd}\`) to establish and record the exact Baseline via \`rsi_record_experiment(is_baseline: true, ...)\`, perform a \`first_bad_seq\` + \`F1..F8\` failure autopsy on failing cases, and execute Shift 1 with a single-causal Challenger mutation on lever \`${loop.activeLever}\`.`
      : `Inspect the workspace to identify or synthesize a reproducible 3-split (Dev/Confirm/Vault) verification benchmark for this objective, record the exact Baseline via \`rsi_record_experiment(is_baseline: true, ...)\` and \`rsi_update_loop(benchmark_cmd: ...)\`, perform a \`first_bad_seq\` + \`F1..F8\` autopsy, and execute Shift 1.`
  ].join("\n")
}

export function buildRsiContinuationPrompt(loop: RsiSessionLoop): string {
  const lastExp = loop.experiments[loop.experiments.length - 1]
  const lastSummary = lastExp
    ? `Last experiment: ${lastExp.experimentId} [${lastExp.verdict}] (${formatScoreBps(lastExp.candidateScoreBps)}, ${formatDeltaBps(lastExp.deltaBps)}, p=${lastExp.pMcNemarOneSided.toFixed(4)}) — ${lastExp.hypothesis}`
    : "No baseline recorded yet — run the benchmark synchronously (`bash` with `timeoutMs: 120000`) and call `rsi_record_experiment(is_baseline: true)` FIRST."
  const benchLine = loop.benchmarkCmd
    ? `Benchmark command (run with \`bash\` \`timeoutMs: 120000\`): \`${loop.benchmarkCmd}\``
    : "Use the established reproducible benchmark command with `bash` `timeoutMs: 120000`."
  return [
    `[RSI Shift ${loop.shiftCount + 1} — ${loop.loopId}] Continue recursive self-improvement toward: ${loop.objective}`,
    `Current Champion: ${formatScoreBps(loop.championScoreBps)} (Baseline: ${formatScoreBps(loop.baselineScoreBps)}, Lever: ${loop.activeLever}, Plateau: ${loop.plateauStreak}/${RSI_PLATEAU_STREAK_FOR_LORA}).`,
    lastSummary,
    benchLine,
    "Complete this full 5-stage shift IN THIS TURN: (1) use batched `read`/`grep` (no sequential `sed` loops) to confirm root cause, (2) apply ONE concrete single-causal `edit` before tool round 6, (3) run unit tests + benchmark (`timeoutMs: 120000`), (4) call `rsi_record_experiment` with paired `task_base_bps` & `task_cand_bps`, (5) keep Champion or `git checkout --` on rollback. Call `rsi_update_loop(status: 'complete')` once verified gains are promoted."
  ].join("\n")
}

export function buildRsiSingleShiftPrompt(loop: RsiSessionLoop): string {
  return [
    `[Bounded Single RSI Shift — ${loop.loopId}] Execute exactly ONE 5-stage RSI shift on: ${loop.objective}`,
    "Stage 1: Budget & Champion check (`rsi_loop_state`).",
    "Stage 2: Explorer autopsy (`first_bad_seq` + `F1..F8`).",
    "Stage 3: Proposer single-causal Challenger edit.",
    "Stage 4: Paired benchmark evaluation + `rsi_record_experiment`.",
    "Stage 5: Promote Champion or revert Challenger rollback cleanly, then summarize the receipt."
  ].join("\n")
}

export function buildRsiMinePrompt(
  source: "git" | "atif" | "support",
  sourcePath: string | undefined,
  cloud: boolean
): string {
  if (cloud) {
    return [
      `Mine a stratified 3-split Dev/Confirm/Vault RSI benchmark via OpenAgents Cloud using \`rsi_cloud(verb: "mine_benchmark", source: "${source}"${sourcePath ? `, source_path: "${sourcePath}"` : ""})\`.`,
      "Enforce fail-closed secret scrubbing and `ts < target_ts` temporal cutoffs, then report the sealed split counts and benchmark ID."
    ].join("\n")
  }
  return [
    `Cold-start mine a stratified 3-split (Dev / Confirm / Vault) RSI benchmark locally from \`${source}\` history${sourcePath ? ` at \`${sourcePath}\`` : ""}.`,
    "Inspect historical commits/traces with workspace tools, scrub all secrets, enforce strict chronological split cutoffs (oldest -> Dev, middle -> Confirm, newest -> Vault holdout), and present the calibrated benchmark plan."
  ].join("\n")
}

export function buildRsiBudgetLimitPrompt(loop: RsiSessionLoop): string {
  return [
    `[RSI Loop Budget Reached — ${loop.loopId}] Token budget (${loop.tokensUsed.toLocaleString("en-US")} / ${loop.tokenBudget?.toLocaleString("en-US") ?? "cap"} tok) has been reached.`,
    "Do NOT start a new Challenger mutation. Ensure the workspace is clean at the verified Champion, and provide a concise RSI Scorecard summary (Baseline -> Champion, promotions, rollbacks, falsified dead ends, and next recommended lever)."
  ].join("\n")
}

// ---------------------------------------------------------------------------
// Workspace Tools (`rsi_loop_state`, `rsi_record_experiment`, `rsi_update_loop`, `rsi_cloud`)
// ---------------------------------------------------------------------------

const NumberArrayOrJsonString = Schema.Union([
  Schema.Array(Schema.Number),
  Schema.fromJsonString(Schema.Array(Schema.Number))
])

const RecordExperimentArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    hypothesis: Schema.NonEmptyString,
    candidate_score_bps: Schema.Number,
    baseline_score_bps: Schema.optionalKey(Schema.Number),
    lever: Schema.optionalKey(Schema.String),
    failure_mode: Schema.optionalKey(Schema.String),
    first_bad_seq: Schema.optionalKey(Schema.String),
    rescues_n01: Schema.optionalKey(Schema.Number),
    regressions_n10: Schema.optionalKey(Schema.Number),
    task_base_bps: Schema.optionalKey(NumberArrayOrJsonString),
    task_cand_bps: Schema.optionalKey(NumberArrayOrJsonString),
    golden_regressed: Schema.optionalKey(Schema.Boolean),
    harness_errors: Schema.optionalKey(Schema.Number),
    efficiency_gain_bps: Schema.optionalKey(Schema.Number),
    is_baseline: Schema.optionalKey(Schema.Boolean),
    checkpoint_id: Schema.optionalKey(Schema.String),
    notes: Schema.optionalKey(Schema.String)
  })
)

const UpdateLoopArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.optionalKey(Schema.String),
    benchmark_cmd: Schema.optionalKey(Schema.String),
    active_lever: Schema.optionalKey(Schema.String),
    champion_ref: Schema.optionalKey(Schema.String),
    cloud_loop_id: Schema.optionalKey(Schema.String),
    cloud_slug: Schema.optionalKey(Schema.String)
  })
)

const CloudRsiArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    verb: Schema.Literals([
      "onboard",
      "start",
      "run_shift",
      "status",
      "pause",
      "resume",
      "set_cap",
      "scorecard",
      "mine_benchmark"
    ]),
    loop_id: Schema.optionalKey(Schema.String),
    goal_statement: Schema.optionalKey(Schema.String),
    slug: Schema.optionalKey(Schema.String),
    title: Schema.optionalKey(Schema.String),
    template: Schema.optionalKey(Schema.String),
    monthly_cap_usd: Schema.optionalKey(Schema.Number),
    source: Schema.optionalKey(Schema.Literals(["git", "atif", "support"])),
    source_path: Schema.optionalKey(Schema.String),
    workspace_dir: Schema.optionalKey(Schema.String)
  })
)

export function createRsiTools(options: {
  readonly store: RsiLoopStore
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getCwd: () => string
}): ReadonlyArray<WorkspaceTool> {
  const { store, getCloudAuth, getCwd } = options

  const rsiLoopStateTool: WorkspaceTool = {
    name: "rsi_loop_state",
    description:
      "Read the current session's OpenAgents RSI loop state, Baseline -> Champion trajectory, lever ladder, USD credit cap, and recent experiment receipts.",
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
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "state",
    executeRaw: (): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const loop = store.getLoop()
        if (!loop) {
          return {
            ok: true,
            content: JSON.stringify({ active: false, message: "No active RSI loop." }),
            preview: "no active RSI loop"
          }
        }
        return {
          ok: true,
          content: JSON.stringify({
            active: true,
            loop,
            scorecard: formatRsiScorecard(loop)
          }),
          preview: `${loop.status} · ${formatScoreBps(loop.baselineScoreBps)}->${formatScoreBps(loop.championScoreBps)} (${loop.experiments.length} exp)`
        }
      })
  }

  const rsiRecordExperimentTool: WorkspaceTool = {
    name: "rsi_record_experiment",
    description:
      "Record a Baseline or Challenger experiment in the active RSI loop. Automatically runs OpenAgents' paired statistical promotion gate (exact one-sided McNemar p-value + paired task-cluster bootstrap 95% CI), updates the verified Champion or increments plateau streak, and persists an auditable receipt.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        hypothesis: { type: "string", description: "Single-causal hypothesis tested by this trial." },
        candidate_score_bps: {
          type: "number",
          description: "Measured candidate score in basis points (0..10000, e.g. 8450 = 84.50%)."
        },
        baseline_score_bps: {
          type: "number",
          description: "Optional baseline/champion score in basis points."
        },
        lever: {
          type: "string",
          description: "RSI lever (L-A..L-F or full lever ID, e.g. L-C_repo_code_harness)."
        },
        failure_mode: {
          type: "string",
          description: "Autopsied failure mode (F1..F8 or none)."
        },
        first_bad_seq: {
          type: "string",
          description: "Earliest failing step/case identifier from Explorer autopsy."
        },
        rescues_n01: { type: "number", description: "Paired cases rescued (base fail -> cand pass)." },
        regressions_n10: {
          type: "number",
          description: "Paired cases regressed (base pass -> cand fail)."
        },
        task_base_bps: {
          type: "string",
          description: "Optional JSON array of per-task paired Champion scores (bps) for full ABBA Confirm gate."
        },
        task_cand_bps: {
          type: "string",
          description: "Optional JSON array of per-task paired Challenger scores (bps) for full ABBA Confirm gate."
        },
        golden_regressed: { type: "boolean", description: "True if any golden invariant regressed." },
        harness_errors: { type: "number", description: "Number of scorer/harness execution errors." },
        efficiency_gain_bps: { type: "number", description: "Optional Pareto efficiency gain (bps)." },
        is_baseline: { type: "boolean", description: "Set true when recording the initial Baseline." },
        checkpoint_id: { type: "string", description: "Optional git checkpoint/commit ref." },
        notes: { type: "string", description: "Concise evidence & verification command output." }
      },
      required: ["hypothesis", "candidate_score_bps"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const dec = Schema.decodeOption(RecordExperimentArgsSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(dec)) {
        return `${dec.value.is_baseline ? "baseline" : "challenger"} ${formatScoreBps(dec.value.candidate_score_bps)}`
      }
      return "record"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(RecordExperimentArgsSchema)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            content:
              "Error: rsi_record_experiment requires JSON with `hypothesis` (string) and `candidate_score_bps` (number 0..10000).",
            preview: "invalid args"
          }
        }
        try {
          const args = decoded.value
          const res = store.recordExperiment({
            hypothesis: args.hypothesis,
            candidateScoreBps: args.candidate_score_bps,
            baselineScoreBps: args.baseline_score_bps,
            lever: parseRsiLeverToken(args.lever),
            failureMode: parseRsiFailureMode(args.failure_mode),
            firstBadSeq: args.first_bad_seq,
            rescuesN01: args.rescues_n01,
            regressionsN10: args.regressions_n10,
            taskBaseBps: args.task_base_bps,
            taskCandBps: args.task_cand_bps,
            goldenRegressed: args.golden_regressed,
            harnessErrors: args.harness_errors,
            efficiencyGainBps: args.efficiency_gain_bps,
            isBaseline: args.is_baseline,
            checkpointId: args.checkpoint_id,
            notes: args.notes
          })
          return {
            ok: true,
            content: JSON.stringify({
              verdict: res.receipt.verdict,
              receipt: res.receipt,
              championScoreBps: res.loop.championScoreBps,
              plateauStreak: res.loop.plateauStreak,
              ...(res.escalateLeverHint ? { escalateLeverHint: res.escalateLeverHint } : {})
            }),
            preview: `${res.receipt.experimentId} ${res.receipt.verdict} (${formatScoreBps(res.receipt.candidateScoreBps)}, ${formatDeltaBps(res.receipt.deltaBps)}, p=${res.receipt.pMcNemarOneSided.toFixed(4)})`
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { ok: false, content: `Error: ${message}`, preview: "failed" }
        }
      })
  }

  const rsiUpdateLoopTool: WorkspaceTool = {
    name: "rsi_update_loop",
    description:
      "Update the active RSI loop status (`active`, `paused`, `blocked`, `complete`), benchmark command, active lever (`L-A..L-F`), champion git ref, or linked Cloud RSI loop ID.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["active", "paused", "blocked", "complete"],
          description: "New loop status."
        },
        benchmark_cmd: { type: "string", description: "Reproducible benchmark command." },
        active_lever: { type: "string", description: "Next RSI lever (L-A..L-F)." },
        champion_ref: { type: "string", description: "Git commit or checkpoint ID of Champion." },
        cloud_loop_id: { type: "string", description: "Linked OpenAgents Cloud RSI loop ID." },
        cloud_slug: { type: "string", description: "Linked OpenAgents Cloud RSI loop slug." }
      },
      required: []
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const dec = Schema.decodeOption(UpdateLoopArgsSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(dec)) {
        return dec.value.status ?? dec.value.active_lever ?? "update"
      }
      return "update"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(UpdateLoopArgsSchema)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            content: "Error: invalid JSON arguments for rsi_update_loop.",
            preview: "invalid args"
          }
        }
        const args = decoded.value
        let parsedStatus: RsiLoopStatus | undefined
        if (args.status !== undefined) {
          const s = args.status.trim().toLowerCase()
          if (s === "active" || s === "paused" || s === "blocked" || s === "complete") {
            parsedStatus = s
          } else {
            return {
              ok: false,
              content: `Error: invalid RSI loop status "${args.status}". Expected active, paused, blocked, or complete.`,
              preview: "invalid status"
            }
          }
        }
        const updated = store.updateFields({
          status: parsedStatus,
          benchmarkCmd: args.benchmark_cmd,
          activeLever: parseRsiLeverToken(args.active_lever),
          championRef: args.champion_ref,
          cloudLoopId: args.cloud_loop_id,
          cloudSlug: args.cloud_slug
        })
        if (!updated) {
          return {
            ok: false,
            content: "Error: no active RSI loop exists in this session.",
            preview: "no active loop"
          }
        }
        return {
          ok: true,
          content: JSON.stringify({ ok: true, loop: updated }),
          preview: `${updated.status} · ${shortLeverLabel(updated.activeLever)}`
        }
      })
  }

  const rsiCloudTool: WorkspaceTool = {
    name: "rsi_cloud",
    description:
      "Invoke live OpenAgents Cloud RSI-as-a-Service (`openagents.rsi.*` / `openagents.rsi_chat.*` via `/api/v1/invoke`): onboard a 3-split sealed benchmark, start/pause/resume autonomous cloud shifts, run a bounded 5-stage shift, inspect status/scorecard, update USD credit cap, or mine a cold-start git/ATIF/support benchmark.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        verb: {
          type: "string",
          enum: [
            "onboard",
            "start",
            "run_shift",
            "status",
            "pause",
            "resume",
            "set_cap",
            "scorecard",
            "mine_benchmark"
          ],
          description: "Cloud RSI action verb."
        },
        loop_id: { type: "string", description: "Cloud RSI loop ID or slug." },
        goal_statement: { type: "string", description: "Goal statement for `onboard`." },
        slug: { type: "string", description: "Optional loop slug for `onboard`." },
        title: { type: "string", description: "Optional loop title for `onboard`." },
        template: { type: "string", description: "Benchmark template T1..T6 for `onboard`." },
        monthly_cap_usd: { type: "number", description: "Monthly Cloud USD credit cap in dollars." },
        source: {
          type: "string",
          enum: ["git", "atif", "support"],
          description: "Benchmark mining source for `mine_benchmark`."
        },
        source_path: { type: "string", description: "Optional local path for `mine_benchmark`." },
        workspace_dir: { type: "string", description: "Workspace directory override." }
      },
      required: ["verb"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const dec = Schema.decodeOption(CloudRsiArgsSchema)(rawArgs.trim() || "{}")
      if (Option.isSome(dec)) {
        return dec.value.loop_id ? `${dec.value.verb} ${dec.value.loop_id}` : dec.value.verb
      }
      return "cloud"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(CloudRsiArgsSchema)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            content: "Error: invalid JSON arguments for rsi_cloud.",
            preview: "invalid args"
          }
        }
        const args = decoded.value
        const input: Record<string, unknown> = {}
        if (args.loop_id) input["loopId"] = args.loop_id
        if (args.goal_statement) input["goalStatement"] = args.goal_statement
        if (args.slug) input["slug"] = args.slug
        if (args.title) input["title"] = args.title
        if (args.template) input["template"] = args.template
        if (args.monthly_cap_usd !== undefined && args.monthly_cap_usd > 0) {
          input["monthlyCapUsdMicros"] = Math.round(args.monthly_cap_usd * 1_000_000)
        }
        if (args.source) input["source"] = args.source
        if (args.source_path) input["sourcePath"] = args.source_path
        input["workspaceDir"] = args.workspace_dir ?? getCwd()

        const res = await invokeOpenAgentsRsiAction({
          verb: args.verb,
          input,
          auth: getCloudAuth()
        })
        if (!res.ok) {
          return {
            ok: false,
            content: `Cloud RSI error (${res.action}): ${res.error}`,
            preview: `error: ${res.error.slice(0, 60)}`
          }
        }
        const lid = typeof res.result["loopId"] === "string" ? res.result["loopId"] : undefined
        const lslug = typeof res.result["slug"] === "string" ? res.result["slug"] : undefined
        if (lid && store.getLoop()) {
          store.updateFields({ cloudLoopId: lid, ...(lslug ? { cloudSlug: lslug } : {}) })
        }
        return {
          ok: true,
          content: JSON.stringify({ ok: true, action: res.action, result: res.result }),
          preview: `${args.verb} ok${lid ? ` (${lid})` : ""}`
        }
      })
  }

  return [rsiLoopStateTool, rsiRecordExperimentTool, rsiUpdateLoopTool, rsiCloudTool]
}
