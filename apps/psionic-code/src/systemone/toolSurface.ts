/**
 * Layer 2 — System One Lean 6-Tool Surface, Dynamic MCP/Extra-Tool Selection,
 * Compaction-Immune Subdirectory `gotchas.md`, and Headless Prompt Trimming (SO-04).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
  isNoulAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "../chat/decisionGate.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type RuntimeIdentityContext
} from "../chat/provider.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"

export const ToolSurfaceMode = Schema.Literals(["lean", "all"])
export type ToolSurfaceMode = typeof ToolSurfaceMode.Type

export const LEAN_CORE_TOOL_NAMES = [
  "bash",
  "read",
  "edit",
  "write",
  "glob",
  "grep"
] as const

const LEAN_CORE_SET = new Set<string>(LEAN_CORE_TOOL_NAMES)
const GOAL_TOOL_SET = new Set<string>(["get_goal", "create_goal", "update_goal"])
const RSI_TOOL_SET = new Set<string>([
  "rsi_loop_state",
  "rsi_record_experiment",
  "rsi_update_loop",
  "rsi_cloud"
])
const PERSISTENT_TODO_SET = new Set<string>(["todowrite", "todoread"])

const GOTCHA_FILENAMES = ["gotchas.md", path.join(".openagents", "gotchas.md")] as const
const MAX_GOTCHA_CHARS = 3_000

export interface DiscoveredGotchaFile {
  readonly filePath: string
  readonly relativePath: string
  readonly directory: string
  readonly content: string
}

export interface ToolSurfacePartition {
  readonly alwaysVisible: ReadonlyArray<WorkspaceTool>
  readonly dynamicCandidates: ReadonlyArray<WorkspaceTool>
}

export interface DynamicToolSelectionResult {
  readonly selectedTools: ReadonlyArray<WorkspaceTool>
  readonly selectedNames: ReadonlyArray<string>
  readonly fallback: boolean
  readonly latencyMs: number
  readonly receipt?: DecisionAuditReceipt | undefined
}

export interface GotchaSelectionResult {
  readonly selected: ReadonlyArray<DiscoveredGotchaFile>
  readonly formattedBlock: string
  readonly fallback: boolean
}

export function partitionToolSurface(
  allTools: ReadonlyArray<WorkspaceTool>,
  options: {
    readonly surfaceMode: ToolSurfaceMode
    readonly goalActive: boolean
    readonly rsiActive: boolean
    readonly persistentActive: boolean
    readonly depth: number
  }
): ToolSurfacePartition {
  // Child subagents keep their exact caller-scoped pool intact.
  if (options.depth > 0 || options.surfaceMode === "all") {
    const visible = allTools.filter((t) => {
      if (!options.goalActive && !options.persistentActive && GOAL_TOOL_SET.has(t.name)) {
        return false
      }
      if (!options.rsiActive && RSI_TOOL_SET.has(t.name)) return false
      return true
    })
    return { alwaysVisible: visible, dynamicCandidates: [] }
  }

  const alwaysVisible: Array<WorkspaceTool> = []
  const dynamicCandidates: Array<WorkspaceTool> = []

  for (const tool of allTools) {
    if (LEAN_CORE_SET.has(tool.name)) {
      alwaysVisible.push(tool)
      continue
    }
    if (GOAL_TOOL_SET.has(tool.name)) {
      if (options.goalActive || options.persistentActive) alwaysVisible.push(tool)
      continue
    }
    if (RSI_TOOL_SET.has(tool.name)) {
      if (options.rsiActive) alwaysVisible.push(tool)
      continue
    }
    if (PERSISTENT_TODO_SET.has(tool.name) && options.persistentActive) {
      alwaysVisible.push(tool)
      continue
    }
    dynamicCandidates.push(tool)
  }

  return { alwaysVisible, dynamicCandidates }
}

function lexicalToolMatchScore(tool: WorkspaceTool, promptLower: string): number {
  const nameLow = tool.name.toLowerCase()
  if (promptLower.includes(nameLow)) return 0.9
  if (nameLow === "agent" && /\b(subagent|delegate|parallel|explore agent|plan agent)\b/.test(promptLower)) {
    return 0.85
  }
  if (nameLow === "webfetch" && /\b(https?:\/\/|fetch url|webpage|web page|docs url)\b/.test(promptLower)) {
    return 0.85
  }
  if ((nameLow === "todowrite" || nameLow === "todoread") && /\b(todo|checklist|task list)\b/.test(promptLower)) {
    return 0.75
  }
  if (nameLow === "skill" && /\bskill\b/.test(promptLower)) {
    return 0.75
  }
  if (nameLow === "env_info" && /\b(which model|what model|provider|environment|runtime)\b/.test(promptLower)) {
    return 0.75
  }
  if (
    nameLow === "lsp" &&
    /\b(lsp|diagnostics?|type\s*error|typecheck|go\s*to\s*definition|definition|references|call\s*sites?|symbols?|outline)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  // MCP tool prefix `mcp__server__tool`
  if (nameLow.startsWith("mcp__")) {
    const parts = nameLow.split("__").filter((p) => p.length >= 3 && p !== "mcp")
    for (const part of parts) {
      if (promptLower.includes(part)) return 0.8
    }
  }
  return 0.05
}

/**
 * Dynamically select relevant non-core & MCP tools for a turn via a single packed
 * `state_sees_no_questions` Nemotron read, falling back to lexical matching offline.
 */
export const selectDynamicToolsDecision = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly userPrompt: string
    readonly candidates: ReadonlyArray<WorkspaceTool>
    readonly threshold?: number | undefined
    readonly maxSelected?: number | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<DynamicToolSelectionResult> =>
  Effect.gen(function* () {
    const threshold = input.threshold ?? 0.55
    const maxSelected = input.maxSelected ?? 4
    const candidates = input.candidates.slice(0, 16)
    if (candidates.length === 0) {
      return { selectedTools: [], selectedNames: [], fallback: false, latencyMs: 0 }
    }

    const runFallback = (): DynamicToolSelectionResult => {
      const promptLower = input.userPrompt.toLowerCase()
      const scored = candidates
        .map((tool) => ({ tool, prob: lexicalToolMatchScore(tool, promptLower) }))
        .filter((x) => x.prob >= threshold)
        .sort((a, b) => b.prob - a.prob)
        .slice(0, maxSelected)
      const selectedTools = scored.map((x) => x.tool)
      const selectedNames = selectedTools.map((t) => t.name)
      return { selectedTools, selectedNames, fallback: true, latencyMs: 0 }
    }

    if (!settings.enabled || !endpoint) {
      return runFallback()
    }

    const questions: Record<string, SystemOneQuestion> = {}
    for (let i = 0; i < candidates.length; i++) {
      const tool = candidates[i]
      if (!tool) continue
      questions[`tool_${i}`] = {
        type: "noul",
        instructions: `Should tool '${tool.name}' (${tool.description.slice(0, 140)}) be attached to the model's wire tool schema for this user request?`
      }
    }

    const started = Date.now()
    const response = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          user_request: input.userPrompt.slice(0, 1_200),
          core_tools_already_attached: LEAN_CORE_TOOL_NAMES,
          candidate_tools: candidates.map((t) => ({
            name: t.name,
            description: t.description.slice(0, 160)
          }))
        },
        questions
      },
      { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(response)) {
      return runFallback()
    }

    const res = response.value
    const latencyMs = res.latency_ms ?? Date.now() - started
    const probabilities: Record<string, number> = {}
    const ranked: Array<{ readonly tool: WorkspaceTool; readonly prob: number }> = []
    for (let i = 0; i < candidates.length; i++) {
      const tool = candidates[i]
      if (!tool) continue
      const ans = res.answers[`tool_${i}`]
      const prob = isNoulAnswer(ans) ? ans.noul : 0
      probabilities[tool.name] = prob
      ranked.push({ tool, prob })
    }
    ranked.sort((a, b) => b.prob - a.prob)
    const selectedTools = ranked
      .filter((x) => x.prob >= threshold)
      .slice(0, maxSelected)
      .map((x) => x.tool)
    const selectedNames = selectedTools.map((t) => t.name)

    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "tool_select",
      model: res.model ?? endpoint.model ?? NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback: false,
      verdict: selectedNames.length > 0 ? selectedNames.join(",") : "core6-only",
      probabilities,
      timestamp: new Date().toISOString()
    }
    store?.record(receipt)
    return { selectedTools, selectedNames, fallback: false, latencyMs, receipt }
  })

function findWorkspaceRepoRoot(startDir: string): string {
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 12; depth += 1) {
    if (fs.existsSync(path.join(current, ".git"))) return current
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return path.resolve(startDir)
}

/**
 * Discovers `gotchas.md` and `.openagents/gotchas.md` along ancestor directories of `cwd`
 * and along any touched relative file paths (strictly confined inside repo root).
 */
export function discoverSubdirectoryGotchas(
  cwd: string,
  touchedRelativePaths: ReadonlyArray<string> = []
): ReadonlyArray<DiscoveredGotchaFile> {
  const resolvedCwd = path.resolve(cwd)
  const repoRoot = findWorkspaceRepoRoot(resolvedCwd)
  const candidateDirs = new Set<string>()

  const addAncestors = (startDir: string): void => {
    let cursor = path.resolve(startDir)
    while (true) {
      if (cursor !== repoRoot && !cursor.startsWith(`${repoRoot}${path.sep}`)) break
      candidateDirs.add(cursor)
      if (cursor === repoRoot) break
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
  }

  addAncestors(resolvedCwd)
  for (const rel of touchedRelativePaths) {
    const abs = path.resolve(resolvedCwd, rel)
    if (abs !== repoRoot && !abs.startsWith(`${repoRoot}${path.sep}`)) continue
    addAncestors(path.dirname(abs))
  }

  const found: Array<DiscoveredGotchaFile> = []
  const seenFiles = new Set<string>()
  let remainingChars = MAX_GOTCHA_CHARS

  const orderedDirs = [...candidateDirs].sort((a, b) => a.length - b.length)
  for (const dir of orderedDirs) {
    for (const name of GOTCHA_FILENAMES) {
      if (remainingChars < 80) break
      const full = path.join(dir, name)
      if (seenFiles.has(full) || !fs.existsSync(full)) continue
      try {
        const stat = fs.statSync(full)
        if (!stat.isFile()) continue
        const raw = fs.readFileSync(full, "utf8").trim()
        if (raw.length === 0) continue
        seenFiles.add(full)
        const clipped =
          raw.length > remainingChars
            ? `${raw.slice(0, remainingChars)}\n…[truncated gotchas]`
            : raw
        remainingChars -= clipped.length
        found.push({
          filePath: full,
          relativePath: path.relative(resolvedCwd, full) || name,
          directory: path.relative(resolvedCwd, dir) || ".",
          content: clipped
        })
      } catch {
        // Ignore unreadable gotcha file.
      }
    }
  }

  return found
}

export function formatCompactionImmuneGotchasBlock(
  gotchas: ReadonlyArray<DiscoveredGotchaFile>
): string {
  if (gotchas.length === 0) return ""
  const inner = gotchas
    .map((g) => `### ${g.relativePath}\n${g.content}`)
    .join("\n\n")
  return `<compaction_immune_gotchas>\n${inner}\n</compaction_immune_gotchas>`
}

/**
 * Filter discovered subdirectory `gotchas.md` files with Nemotron (or ancestor-match
 * fallback offline) and return a compaction-immune block for post-boundary injection.
 */
export const selectRelevantGotchasDecision = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly userPrompt: string
    readonly gotchas: ReadonlyArray<DiscoveredGotchaFile>
    readonly threshold?: number | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS
): Effect.Effect<GotchaSelectionResult> =>
  Effect.gen(function* () {
    const threshold = input.threshold ?? 0.45
    const gotchas = input.gotchas.slice(0, 8)
    if (gotchas.length === 0) {
      return { selected: [], formattedBlock: "", fallback: false }
    }
    if (!settings.enabled || !endpoint || gotchas.length === 1) {
      return {
        selected: gotchas,
        formattedBlock: formatCompactionImmuneGotchasBlock(gotchas),
        fallback: !endpoint
      }
    }

    const questions: Record<string, SystemOneQuestion> = {}
    for (let i = 0; i < gotchas.length; i++) {
      const g = gotchas[i]
      if (!g) continue
      questions[`gotcha_${i}`] = {
        type: "noul",
        instructions: `Are the repository gotchas in '${g.relativePath}' relevant to keep pinned for this user request?`
      }
    }

    const response = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          user_request: input.userPrompt.slice(0, 1_000),
          gotchas: gotchas.map((g) => ({
            path: g.relativePath,
            preview: g.content.slice(0, 320)
          }))
        },
        questions
      },
      { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(response)) {
      return {
        selected: gotchas,
        formattedBlock: formatCompactionImmuneGotchasBlock(gotchas),
        fallback: true
      }
    }

    const res = response.value
    const selected: Array<DiscoveredGotchaFile> = []
    for (let i = 0; i < gotchas.length; i++) {
      const g = gotchas[i]
      if (!g) continue
      const ans = res.answers[`gotcha_${i}`]
      const prob = isNoulAnswer(ans) ? ans.noul : 0
      if (prob >= threshold) selected.push(g)
    }
    return {
      selected,
      formattedBlock: formatCompactionImmuneGotchasBlock(selected),
      fallback: false
    }
  })

/**
 * Compact headless system prompt trimming interactive TUI guidance while preserving
 * `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`.
 */
export function buildHeadlessSystemPrompt(
  cwd: string,
  identity?: RuntimeIdentityContext
): string {
  const lines = [
    "You are Psionic Code (headless CLI mode), a concise, systems-minded coding agent built by OpenAgents.",
    "Use workspace tools (`bash`, `read`, `edit`, `write`, `glob`, `grep` and any attached tools) directly to inspect, edit, and verify code.",
    "Batch independent read-only calls in parallel; read files before editing so `oldString` matches verbatim.",
    "Return direct, verified engineering answers with no TUI chatter.",
    PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
    `Application: ${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION} (headless)`,
    `Workspace root: ${cwd}`
  ]
  if (identity) {
    lines.push(`Active model: ${identity.model}`)
    lines.push(`Provider: ${identity.provider}${identity.mode ? ` (mode: ${identity.mode})` : ""}`)
  }
  return lines.join("\n")
}
