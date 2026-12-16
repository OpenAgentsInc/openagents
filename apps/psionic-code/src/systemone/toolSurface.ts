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

export const GET_DYNAMIC_TOOLS_NAME = "get_dynamic_tools" as const
export const CALL_DYNAMIC_TOOL_NAME = "call_dynamic_tool" as const

export const DEFERRED_TOOL_DIRECT_ATTACH_LIMIT = 4
const NEMOTRON_TOOL_SELECT_MAX_QUESTIONS = 16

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
// Local Psionic Qwen4/PQ4A freezes its wire tool surface across turns to preserve
// `# Tools` prefix KV cache (skipping per-turn dynamic tool mutation). Include the
// high-value coding-agent tools in the stable local surface so directory listing,
// subagents, unsandboxed web fetch/search, and checklists are always visible on
// the wire without ever mutating `wireTools` mid-session or bloating context.
export const LOCAL_STABLE_EXTRA_TOOL_NAMES = [
  "list",
  "agent",
  "webfetch",
  "websearch",
  "todowrite",
  "todoread"
] as const
const LOCAL_STABLE_EXTRA_TOOL_SET = new Set<string>(LOCAL_STABLE_EXTRA_TOOL_NAMES)
const GOAL_TOOL_SET = new Set<string>(["get_goal", "create_goal", "update_goal"])
const RSI_TOOL_SET = new Set<string>([
  "rsi_loop_state",
  "rsi_record_experiment",
  "rsi_update_loop",
  "rsi_cloud"
])
const PERSISTENT_TODO_SET = new Set<string>(["todowrite", "todoread"])
const COORDINATOR_ORCHESTRATION_SET = new Set<string>([
  "agent",
  "send_message",
  "list_agents",
  "task_stop",
  "todowrite",
  "todoread"
])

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
    readonly coordinatorActive?: boolean | undefined
    readonly stableLocalSurface?: boolean | undefined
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
    if (options.stableLocalSurface === true && LOCAL_STABLE_EXTRA_TOOL_SET.has(tool.name)) {
      alwaysVisible.push(tool)
      continue
    }
    if (options.coordinatorActive === true && COORDINATOR_ORCHESTRATION_SET.has(tool.name)) {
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
  if (nameLow === "agent" && /\b(subagent|delegate|parallel|explore agent|plan agent|coordinator)\b/.test(promptLower)) {
    return 0.85
  }
  if (
    nameLow === "send_message" &&
    /\b(send_message|teammate|team|broadcast|message\s+agent|resume\s+agent|follow[- ]?up\s+agent|mailbox|coordinator)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (
    nameLow === "list_agents" &&
    /\b(list_agents|active\s+agents?|teammates?|team|other\s+sessions?|cross[- ]?session|agents?)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (
    nameLow === "workflow" &&
    /\b(workflow|workflows|pipeline|parallel\s+agents?|multi[- ]agent|fan[- ]?out|replay|journal\.jsonl|resumerunid)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (nameLow === "webfetch" && /\b(https?:\/\/|fetch url|webpage|web page|docs url)\b/.test(promptLower)) {
    return 0.85
  }
  if (
    nameLow === "read_pdf" &&
    /(\.pdf\b|\bpdf\b|\bpages?\s+\d|\bslides?\b|\bwhitepaper\b)/.test(promptLower)
  ) {
    return 0.85
  }
  if (
    nameLow === "websearch" &&
    /\b(web\s*search|search\s+(the\s+)?web|look\s*up|find\s+online|latest\s+(news|docs|release|version))\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (
    nameLow === "execute_batch" &&
    /\b(execute_batch|code\s*mode|codemode|batch\s+(script|program|tools?))\b/.test(promptLower)
  ) {
    return 0.85
  }
  if ((nameLow === "todowrite" || nameLow === "todoread") && /\b(todo|checklist|task list)\b/.test(promptLower)) {
    return 0.75
  }
  if (nameLow === "skill" && /\bskill\b/.test(promptLower)) {
    return 0.75
  }
  if (
    nameLow === "task_stop" &&
    /\b(task_stop|stop\s+(background\s+)?task|cancel\s+task|kill\s+task|background\s+task)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (
    (nameLow === "cron_create" || nameLow === "cron_list" || nameLow === "cron_delete") &&
    /\b(cron|schedule|scheduled\s+task|recurring|every\s+\d+\s*(min|hour|day)|periodic|reminder)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (
    nameLow === "sleep" &&
    /\b(sleep|wait\s+\d+|pause\s+for|poll\s+later|wake\s*up)\b/.test(promptLower)
  ) {
    return 0.85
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
 * Never silently drops candidates past index 16: offline fallback scores all candidates,
 * and Nemotron pre-ranks large candidate pools lexically before packing its question batch.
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
    const allCandidates = input.candidates
    if (allCandidates.length === 0) {
      return { selectedTools: [], selectedNames: [], fallback: false, latencyMs: 0 }
    }

    const runFallback = (): DynamicToolSelectionResult => {
      const promptLower = input.userPrompt.toLowerCase()
      const scored = allCandidates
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

    const promptLower = input.userPrompt.toLowerCase()
    const candidates =
      allCandidates.length <= NEMOTRON_TOOL_SELECT_MAX_QUESTIONS
        ? allCandidates
        : [...allCandidates]
            .map((tool, idx) => ({
              tool,
              idx,
              score: lexicalToolMatchScore(tool, promptLower)
            }))
            .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
            .slice(0, NEMOTRON_TOOL_SELECT_MAX_QUESTIONS)
            .map((x) => x.tool)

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
    if (identity.hostShellSandbox !== undefined) {
      lines.push(`Host shell sandbox: ${identity.hostShellSandbox}`)
    }
  }
  return lines.join("\n")
}

// --- Cache-Safe Deferred Dynamic Tool Discovery & Invocation ---

const GetDynamicToolsInputFromString = Schema.fromJsonString(
  Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    pattern: Schema.optionalKey(Schema.String),
    namespace: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    toolName: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Number)
  })
)

const CallDynamicToolInputFromString = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    namespace: Schema.optionalKey(Schema.String),
    toolName: Schema.optionalKey(Schema.String),
    tool_name: Schema.optionalKey(Schema.String),
    arguments: Schema.optionalKey(Schema.Json),
    args: Schema.optionalKey(Schema.Json)
  })
)

function extractToolNamespaceAndShortName(tool: WorkspaceTool): {
  readonly namespace: string
  readonly shortName: string
} {
  if (tool.name.startsWith("mcp__")) {
    const rest = tool.name.slice(5)
    const sep = rest.indexOf("__")
    if (sep > 0) {
      return {
        namespace: rest.slice(0, sep),
        shortName: rest.slice(sep + 2)
      }
    }
  }
  return {
    namespace: tool.origin === "mcp" ? "mcp" : "builtin",
    shortName: tool.name
  }
}

function buildSearchMatcher(rawQuery: string): (candidate: string) => boolean {
  const trimmed = rawQuery.trim()
  if (trimmed.length === 0) return () => true
  let regex: RegExp | undefined
  try {
    regex = new RegExp(trimmed, "i")
  } catch {
    regex = undefined
  }
  const needle = trimmed.toLowerCase()
  const tokens = needle.split(/\s+/).filter((t) => t.length > 0)
  return (candidate: string) => {
    if (regex?.test(candidate)) return true
    const low = candidate.toLowerCase()
    if (low.includes(needle)) return true
    if (tokens.length > 1 && tokens.every((tok) => low.includes(tok))) return true
    return false
  }
}

export type ResolvedDeferredToolInvocation =
  | {
      readonly ok: true
      readonly tool: WorkspaceTool
      readonly targetRawArgs: string
      readonly summary: string
    }
  | {
      readonly ok: false
      readonly error: string
    }

/**
 * Resolves a `call_dynamic_tool` raw JSON payload against the active candidate tool pool.
 * Shared between `call_dynamic_tool.executeRaw` and `ChatSession` permission enforcement so
 * every deferred invocation routes through `plan` mode, decision gate, and `ask` approval
 * using the actual resolved target tool's safety metadata.
 */
export function parseDeferredToolInvocation(
  rawArgs: string,
  candidates: ReadonlyArray<WorkspaceTool>
): ResolvedDeferredToolInvocation {
  const decoded = Schema.decodeOption(CallDynamicToolInputFromString)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) {
    return {
      ok: false,
      error: `Invalid arguments for ${CALL_DYNAMIC_TOOL_NAME}: expected JSON object with 'name' and optional 'arguments'.`
    }
  }

  const input = decoded.value
  const requestedName = (input.name ?? input.toolName ?? input.tool_name ?? "").trim()
  const requestedNs = (input.namespace ?? "").trim()

  if (requestedName.length === 0) {
    return {
      ok: false,
      error: `Missing required 'name' parameter in ${CALL_DYNAMIC_TOOL_NAME}. Call ${GET_DYNAMIC_TOOLS_NAME} to list available deferred tools.`
    }
  }

  let target: WorkspaceTool | undefined
  // 1. Exact wire name match (e.g. `mcp__server__tool_22`)
  target = candidates.find((t) => t.name === requestedName)

  // 2. Case-insensitive wire name match
  if (!target) {
    const low = requestedName.toLowerCase()
    target = candidates.find((t) => t.name.toLowerCase() === low)
  }

  // 3. Namespace + short toolName match (e.g. `{ namespace: "srv", toolName: "tool_22" }`)
  if (!target && requestedNs.length > 0) {
    const nsLow = requestedNs.toLowerCase()
    const toolLow = requestedName.toLowerCase()
    target = candidates.find((t) => {
      const meta = extractToolNamespaceAndShortName(t)
      return meta.namespace.toLowerCase() === nsLow && meta.shortName.toLowerCase() === toolLow
    })
  }

  // 4. Unique short toolName fallback across MCP namespaces
  if (!target) {
    const toolLow = requestedName.toLowerCase()
    const shortMatches = candidates.filter(
      (t) => extractToolNamespaceAndShortName(t).shortName.toLowerCase() === toolLow
    )
    if (shortMatches.length === 1) {
      target = shortMatches[0]
    } else if (shortMatches.length > 1) {
      return {
        ok: false,
        error: `Ambiguous dynamic tool '${requestedName}' matches multiple tools (${shortMatches.map((t) => t.name).join(", ")}). Pass the full 'name' from ${GET_DYNAMIC_TOOLS_NAME}.`
      }
    }
  }

  if (!target) {
    return {
      ok: false,
      error: `Unknown dynamic tool '${requestedName}'. Call ${GET_DYNAMIC_TOOLS_NAME} to search available deferred tools.`
    }
  }

  const rawInner = input.arguments ?? input.args
  let targetRawArgs = "{}"
  if (typeof rawInner === "string") {
    targetRawArgs = rawInner.trim().length > 0 ? rawInner.trim() : "{}"
  } else if (typeof rawInner === "object" && rawInner !== null && !Array.isArray(rawInner)) {
    targetRawArgs = JSON.stringify(rawInner)
  }

  return {
    ok: true,
    tool: target,
    targetRawArgs,
    summary: `${target.name}(${target.summarizeArgs(targetRawArgs)})`
  }
}

/**
 * Builds the two cache-stable deferred discovery & invocation tools (`call_dynamic_tool` and
 * `get_dynamic_tools`) so top-level `wireTools` stays byte-identical across turns even when
 * dozens of MCP servers/tools are connected.
 */
export function createDeferredDynamicTools(
  getCandidates: () => ReadonlyArray<WorkspaceTool>
): ReadonlyArray<WorkspaceTool> {
  const getDynamicTools: WorkspaceTool = {
    name: GET_DYNAMIC_TOOLS_NAME,
    description:
      "Search and inspect full JSON Schemas for connected MCP and deferred tools without bloating the static tool prefix. Pass 'query' or 'pattern' (keyword/regex), 'namespace' (MCP server name), or 'name' (exact tool name), or '{}' for a catalog overview.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keyword or regex search query across deferred tool names and descriptions"
        },
        pattern: {
          type: "string",
          description: "Optional regex pattern to match tool names, namespaces, or descriptions"
        },
        namespace: {
          type: "string",
          description: "Optional MCP server namespace filter (e.g. 'stripe', 'github')"
        },
        name: {
          type: "string",
          description: "Optional exact tool name to retrieve its full JSON Schema"
        },
        toolName: {
          type: "string",
          description: "Optional short tool name within an MCP namespace"
        },
        limit: {
          type: "number",
          description: "Maximum number of matching tool schemas to return (default: 20, max: 50)"
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(GetDynamicToolsInputFromString)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const v = decoded.value
      return v.name ?? v.query ?? v.pattern ?? v.namespace ?? v.toolName ?? "catalog"
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(GetDynamicToolsInputFromString)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: `Invalid arguments for ${GET_DYNAMIC_TOOLS_NAME}: ${rawArgs || "{}"}`
          }
        }
        const input = decoded.value
        const candidates = getCandidates()
        const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 20)))
        const exactName = (input.name ?? input.toolName ?? "").trim()
        const nsFilter = (input.namespace ?? "").trim().toLowerCase()
        const searchExpr = (input.query ?? input.pattern ?? "").trim()

        let pool = candidates
        if (nsFilter.length > 0) {
          pool = pool.filter(
            (t) => extractToolNamespaceAndShortName(t).namespace.toLowerCase() === nsFilter
          )
        }

        if (exactName.length > 0) {
          const low = exactName.toLowerCase()
          const hits = pool.filter((t) => {
            const meta = extractToolNamespaceAndShortName(t)
            return t.name.toLowerCase() === low || meta.shortName.toLowerCase() === low
          })
          const serialized = JSON.stringify(
            {
              mode: "exact",
              totalAvailable: candidates.length,
              count: hits.length,
              tools: hits.slice(0, limit).map((t) => {
                const meta = extractToolNamespaceAndShortName(t)
                return {
                  name: t.name,
                  namespace: meta.namespace,
                  shortName: meta.shortName,
                  origin: t.origin,
                  description: t.description,
                  readOnly: t.readOnly,
                  destructive: t.destructive,
                  parameters: t.parameters
                }
              })
            },
            null,
            2
          )
          return {
            ok: true,
            preview: `${hits.length} tool${hits.length === 1 ? "" : "s"}`,
            content: serialized
          }
        }

        if (searchExpr.length > 0 || nsFilter.length > 0) {
          const matcher = buildSearchMatcher(searchExpr)
          const hits = pool.filter((t) => {
            if (searchExpr.length === 0) return true
            const meta = extractToolNamespaceAndShortName(t)
            const haystack = `${t.name} ${meta.namespace} ${meta.shortName} ${t.description}`
            return matcher(haystack)
          })
          const shown = hits.slice(0, limit)
          const serialized = JSON.stringify(
            {
              mode: "search",
              ...(searchExpr.length > 0 ? { query: searchExpr } : {}),
              ...(nsFilter.length > 0 ? { namespace: nsFilter } : {}),
              totalAvailable: candidates.length,
              totalMatches: hits.length,
              count: shown.length,
              tools: shown.map((t) => {
                const meta = extractToolNamespaceAndShortName(t)
                return {
                  name: t.name,
                  namespace: meta.namespace,
                  shortName: meta.shortName,
                  origin: t.origin,
                  description: t.description,
                  readOnly: t.readOnly,
                  destructive: t.destructive,
                  parameters: t.parameters
                }
              })
            },
            null,
            2
          )
          return {
            ok: true,
            preview: `${shown.length}/${hits.length} matches`,
            content: serialized
          }
        }

        // Empty query `{}` -> catalog overview grouped by namespace
        const byNamespace = new Map<string, Array<string>>()
        for (const t of candidates) {
          const meta = extractToolNamespaceAndShortName(t)
          const list = byNamespace.get(meta.namespace) ?? []
          list.push(t.name)
          byNamespace.set(meta.namespace, list)
        }
        const namespaces = [...byNamespace.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([namespace, toolNames]) => ({
            namespace,
            count: toolNames.length,
            tools: toolNames.slice(0, limit)
          }))
        return {
          ok: true,
          preview: `${candidates.length} deferred tools`,
          content: JSON.stringify(
            {
              mode: "catalog",
              totalAvailable: candidates.length,
              namespaces,
              hint: `Pass { query: "<keyword>" } or { name: "<tool_name>" } to ${GET_DYNAMIC_TOOLS_NAME} for full JSON Schemas, then invoke via ${CALL_DYNAMIC_TOOL_NAME}({ name, arguments }).`
            },
            null,
            2
          )
        }
      })
  }

  const callDynamicTool: WorkspaceTool = {
    name: CALL_DYNAMIC_TOOL_NAME,
    description:
      "Invoke a connected MCP or deferred tool discovered via `get_dynamic_tools`. Pass `{ name, arguments }` (routed through normal session permission checks).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description:
            "Exact deferred/MCP tool name returned by get_dynamic_tools (e.g. mcp__server__tool)"
        },
        namespace: {
          type: "string",
          description: "Optional MCP server namespace when specifying a short toolName"
        },
        toolName: {
          type: "string",
          description: "Optional short tool name within namespace"
        },
        arguments: {
          type: "object",
          description: "JSON arguments object matching the target tool's parameters schema",
          additionalProperties: true
        }
      },
      required: ["name"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return {
          ok: false,
          error: `Invalid arguments for ${CALL_DYNAMIC_TOOL_NAME}: expected JSON object with 'name' and optional 'arguments'.`
        }
      }
      const resolved = parseDeferredToolInvocation(JSON.stringify(input), getCandidates())
      if (!resolved.ok) {
        return { ok: false, error: resolved.error }
      }
      return { ok: true }
    },
    summarizeArgs: (raw) => {
      const resolved = parseDeferredToolInvocation(raw, getCandidates())
      return resolved.ok ? resolved.summary : raw.trim().slice(0, 60)
    },
    executeRaw: (rawArgs, context) => {
      const resolved = parseDeferredToolInvocation(rawArgs, getCandidates())
      if (!resolved.ok) {
        return Effect.succeed({
          ok: false,
          preview: "unknown dynamic tool",
          content: resolved.error
        })
      }
      return resolved.tool.executeRaw(resolved.targetRawArgs, context)
    }
  }

  // Deterministic sorted order: `call_dynamic_tool`, `get_dynamic_tools`
  return [callDynamicTool, getDynamicTools]
}

/**
 * Compact post-boundary summary of attached dynamic/MCP tools so the model knows
 * deferred tools are available without altering the static prompt prefix or `wireTools`.
 */
export function formatDynamicToolCatalogBlock(
  dynamicTools: ReadonlyArray<WorkspaceTool>
): string {
  if (dynamicTools.length === 0) return ""
  const grouped = new Map<string, Array<string>>()
  for (const tool of dynamicTools) {
    const meta = extractToolNamespaceAndShortName(tool)
    const list = grouped.get(meta.namespace) ?? []
    list.push(tool.name)
    grouped.set(meta.namespace, list)
  }
  const lines: Array<string> = [
    "<dynamic_tool_catalog>",
    `Deferred MCP/dynamic tools (${dynamicTools.length} total) are available via \`${GET_DYNAMIC_TOOLS_NAME}\` (search/inspect full JSON Schemas) and \`${CALL_DYNAMIC_TOOL_NAME}\` (\`{ name, arguments }\`):`
  ]
  for (const [ns, names] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const preview =
      names.length <= 8
        ? names.join(", ")
        : `${names.slice(0, 6).join(", ")}, … (+${names.length - 6} more — search via ${GET_DYNAMIC_TOOLS_NAME})`
    lines.push(`- namespace \`${ns}\` (${names.length}): ${preview}`)
  }
  lines.push("</dynamic_tool_catalog>")
  return lines.join("\n")
}
