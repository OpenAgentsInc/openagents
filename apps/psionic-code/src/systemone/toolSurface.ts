/**
 * Layer 2 — System One Lean 6-Tool Surface, Dynamic MCP/Extra-Tool Selection,
 * Compaction-Immune Subdirectory `gotchas.md`, and Headless Prompt Trimming (SO-04).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  pinEpochToolCatalog,
  SEARCH_CAPABILITIES_TOOL_NAME,
  SELECT_TOOLS_TOOL_NAME,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  UNLOAD_TOOLS_TOOL_NAME,
  USE_CAPABILITY_TOOL_NAME,
  WorkspaceMcpBudget,
  type CapabilityCatalogCandidate,
  type PinEpochToolCatalogOptions,
  type PinnedEpochToolCatalog,
  type WorkspaceMcpBudgetSnapshot
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import type { CapabilityProvenanceItem, ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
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
export const SELECT_TOOLS_NAME = SELECT_TOOLS_TOOL_NAME
export const UNLOAD_TOOLS_NAME = UNLOAD_TOOLS_TOOL_NAME
export const SEARCH_CAPABILITIES_NAME = SEARCH_CAPABILITIES_TOOL_NAME
export const USE_CAPABILITY_NAME = USE_CAPABILITY_TOOL_NAME

export {
  pinEpochToolCatalog,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  WorkspaceMcpBudget,
  type PinEpochToolCatalogOptions,
  type PinnedEpochToolCatalog,
  type WorkspaceMcpBudgetSnapshot
}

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
// subagents, web fetch/search, and checklists are always visible on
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

export const DEFERRED_BUILTIN_TOOL_NAMES = [
  "ask_user_question",
  "config",
  "cron_create",
  "cron_delete",
  "cron_list",
  "enter_worktree",
  "exit_worktree",
  "generate_image",
  "list_agents",
  "list_mcp_resources",
  "lsp",
  "notebook_edit",
  "notebook_read",
  "read_mcp_resource",
  "read_pdf",
  "send_message",
  "skill",
  "skill_list",
  "sleep",
  "synthetic_output",
  "task_create",
  "task_get",
  "task_list",
  "task_output",
  "task_stop",
  "task_update",
  "team_create",
  "team_delete",
  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
    ? ([
        "wallet_balance",
        "wallet_claim_deposits",
        "wallet_history",
        "wallet_receive",
        "wallet_send"
      ] as const)
    : ([] as const)),
  "workflow"
] as const
const DEFERRED_META_TOOL_SET = new Set<string>([
  GET_DYNAMIC_TOOLS_NAME,
  CALL_DYNAMIC_TOOL_NAME,
  SELECT_TOOLS_NAME,
  UNLOAD_TOOLS_NAME,
  SEARCH_CAPABILITIES_NAME,
  USE_CAPABILITY_NAME
])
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
    if (LEAN_CORE_SET.has(tool.name) || DEFERRED_META_TOOL_SET.has(tool.name)) {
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

function compareToolsByName(a: WorkspaceTool, b: WorkspaceTool): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

function isMcpCandidateTool(tool: WorkspaceTool): boolean {
  return tool.origin === "mcp" || tool.name.startsWith("mcp__")
}

/**
 * Deterministically deduplicates deferred candidates by `tool.name` and orders
 * `[...builtInDeferred].sort(byName).concat([...mcpDynamic].sort(byName))` so
 * `<dynamic_tool_catalog>` and `get_dynamic_tools` / `call_dynamic_tool` stay
 * 100% KV-prefix-stable across turns even when `0` MCP servers are connected.
 */
export function mergeDeferredToolCandidates(
  builtInDeferred: ReadonlyArray<WorkspaceTool>,
  mcpDynamic: ReadonlyArray<WorkspaceTool> = []
): ReadonlyArray<WorkspaceTool> {
  const seen = new Set<string>()
  const builtInBucket: Array<WorkspaceTool> = []
  const mcpBucket: Array<WorkspaceTool> = []

  for (const tool of builtInDeferred) {
    if (DEFERRED_META_TOOL_SET.has(tool.name) || seen.has(tool.name)) continue
    seen.add(tool.name)
    if (isMcpCandidateTool(tool)) {
      mcpBucket.push(tool)
    } else {
      builtInBucket.push(tool)
    }
  }

  for (const tool of mcpDynamic) {
    if (DEFERRED_META_TOOL_SET.has(tool.name) || seen.has(tool.name)) continue
    seen.add(tool.name)
    mcpBucket.push(tool)
  }

  builtInBucket.sort(compareToolsByName)
  mcpBucket.sort(compareToolsByName)
  return builtInBucket.concat(mcpBucket)
}

export interface HasDeferredToolSurfaceOptions {
  readonly deferredCandidates?: ReadonlyArray<WorkspaceTool> | undefined
  readonly builtInDeferred?: ReadonlyArray<WorkspaceTool> | undefined
  readonly mcpDynamic?: ReadonlyArray<WorkspaceTool> | undefined
  readonly surfaceMode?: ToolSurfaceMode | undefined
  readonly depth?: number | undefined
}

export function hasDeferredToolSurface(
  deferredCandidates: ReadonlyArray<WorkspaceTool>,
  optionsOrMcpDynamic?:
    | ReadonlyArray<WorkspaceTool>
    | {
        readonly surfaceMode?: ToolSurfaceMode | undefined
        readonly depth?: number | undefined
      }
): boolean
export function hasDeferredToolSurface(options: HasDeferredToolSurfaceOptions): boolean
export function hasDeferredToolSurface(
  first: ReadonlyArray<WorkspaceTool> | HasDeferredToolSurfaceOptions,
  second?:
    | ReadonlyArray<WorkspaceTool>
    | {
        readonly surfaceMode?: ToolSurfaceMode | undefined
        readonly depth?: number | undefined
      }
): boolean {
  if (Array.isArray(first)) {
    const candidates = first as ReadonlyArray<WorkspaceTool>
    if (Array.isArray(second)) {
      const mcp = second as ReadonlyArray<WorkspaceTool>
      return (
        candidates.some((t) => !DEFERRED_META_TOOL_SET.has(t.name)) ||
        mcp.some((t) => !DEFERRED_META_TOOL_SET.has(t.name))
      )
    }
    const opts = second as
      | {
          readonly surfaceMode?: ToolSurfaceMode | undefined
          readonly depth?: number | undefined
        }
      | undefined
    if ((opts?.depth ?? 0) > 0) return false
    if (opts?.surfaceMode === "all") return false
    return candidates.some((t) => !DEFERRED_META_TOOL_SET.has(t.name))
  }

  const opts = first as HasDeferredToolSurfaceOptions
  if ((opts.depth ?? 0) > 0) return false
  if (opts.surfaceMode === "all") return false
  const pools = [
    opts.deferredCandidates ?? [],
    opts.builtInDeferred ?? [],
    opts.mcpDynamic ?? []
  ]
  return pools.some((pool) => pool.some((t) => !DEFERRED_META_TOOL_SET.has(t.name)))
}

export function lexicalToolMatchScore(tool: WorkspaceTool, prompt: string): number
export function lexicalToolMatchScore(prompt: string, tool: WorkspaceTool): number
export function lexicalToolMatchScore(
  first: WorkspaceTool | string,
  second: string | WorkspaceTool
): number {
  const tool = typeof first === "string" ? (second as WorkspaceTool) : first
  const rawPrompt = typeof first === "string" ? first : (second as string)
  const promptLower = rawPrompt.toLowerCase()
  const promptTrimmed = promptLower.trim()
  const nameLow = tool.name.toLowerCase()

  if (DEFERRED_META_TOOL_SET.has(nameLow) || promptTrimmed.length === 0) {
    return 0.05
  }

  if (promptTrimmed === nameLow) return 0.95
  if (nameLow.includes("_") && promptLower.includes(nameLow)) return 0.95
  if (
    !nameLow.includes("_") &&
    nameLow !== "config" &&
    new RegExp(`\\b${nameLow.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(promptLower)
  ) {
    // Guard common English single-word tool names ("agent", "skill", "sleep", "workflow", "lsp")
    // so explicit tool-name mentions score high while `config` requires preference/setting context.
    if (nameLow === "lsp" || nameLow === "webfetch" || nameLow === "websearch" || nameLow === "todowrite" || nameLow === "todoread") {
      return 0.9
    }
  }

  // Wave-2/3: Structured user clarification
  if (nameLow === "ask_user_question") {
    if (
      /\bclarif[a-z]*\b|\bask\s+(?:the\s+)?user\b|\bmultiple[- ]choice\b|\bmulti[- ]?select\b|\bwhich\s+options?\b|\b(?:choose|pick)\s+(?:an?\s+|between\s+)?options?\b|\bambigu(?:ous|ity)\b|\bdisambiguat[a-z]*\b|\buser\s+questions?\b/.test(
        promptLower
      )
    ) {
      return 0.88
    }
  }

  // Wave-2/3: Isolated Git worktree entry & exit
  if (nameLow === "enter_worktree" || nameLow === "exit_worktree") {
    const hasWorktreeCue =
      /\bworktrees?\b|\bisolated\s+(?:git\s+)?branch(?:es)?\b|\bgit\s+worktrees?\b/.test(
        promptLower
      )
    if (hasWorktreeCue) {
      const isExitCue =
        /\b(?:exit|leave|remove|delete|cleanup|clean\s+up|close)\b.*\bworktrees?\b|\bworktrees?\b.*\b(?:exit|leave|remove|delete|cleanup|clean\s+up)\b/.test(
          promptLower
        )
      if (nameLow === "exit_worktree") {
        return isExitCue ? 0.9 : 0.8
      }
      return isExitCue ? 0.79 : 0.88
    }
  }

  // Wave-2/3: Background task output & stop
  if (nameLow === "task_output") {
    if (
      /\btask\s+outputs?\b|\bbackground\s+(?:task\s+)?(?:outputs?|logs?|stdout|stderr)\b|\b(?:tail|stream|read|fetch|view|inspect)\s+(?:the\s+)?(?:background\s+)?tasks?\b|\bcheck\s+(?:on\s+)?(?:the\s+)?(?:background\s+)?tasks?\b|\btask\s+logs?\b/.test(
        promptLower
      )
    ) {
      return 0.9
    }
  }
  if (nameLow === "task_stop") {
    if (
      /\b(?:stop|cancel|kill|terminate|abort)\s+(?:the\s+|a\s+)?(?:running\s+|background\s+)?tasks?\b/.test(
        promptLower
      )
    ) {
      return 0.9
    }
    if (
      /\bbackground\s+tasks?\b/.test(promptLower) &&
      !/\b(?:outputs?|logs?|tail|stdout|stderr)\b/.test(promptLower)
    ) {
      return 0.8
    }
  }

  // Wave-2/3: Jupyter / Colab `.ipynb` notebooks
  if (nameLow === "notebook_read" || nameLow === "notebook_edit") {
    const hasNotebookCue =
      /\.ipynb\b|\bipynb\b|\bjupyter\b|\bnotebook\s+cells?\b|\bcolab\b|\bnbformat\b/.test(
        promptLower
      )
    if (hasNotebookCue) {
      const isEditCue =
        /\b(?:edit|modify|update|insert|replace|delete|write|patch|change)\b.*\b(?:ipynb|jupyter|notebooks?|cells?|colab)\b|\b(?:ipynb|jupyter|notebooks?|cells?|colab)\b.*\b(?:edit|modify|update|insert|replace|delete|write|patch)\b/.test(
          promptLower
        )
      if (nameLow === "notebook_edit") {
        return isEditCue ? 0.9 : 0.82
      }
      return isEditCue ? 0.8 : 0.88
    }
  }

  // Wave-2/3: Multi-agent Task DAG board (`task_create`, `task_update`, `task_get`, `task_list`)
  if (
    nameLow === "task_create" ||
    nameLow === "task_update" ||
    nameLow === "task_get" ||
    nameLow === "task_list"
  ) {
    const hasDagCue =
      /\btask\s+board\b|\btask\s+dag\b|\bblocked[_\s-]?by\b|\bblockedby\b|\baddblocks\b|\bsubtasks?\b|\btask\s+dependenc(?:y|ies)\b|\btask\s+graph\b/.test(
        promptLower
      )
    const isCreateCue =
      /\b(?:create|add|new)\s+(?:a\s+|an\s+|new\s+)?(?:dag\s+)?(?:sub)?tasks?\b/.test(promptLower)
    const isUpdateCue =
      /\b(?:update|claim|complete|close|unblock)\s+(?:a\s+|the\s+)?(?:dag\s+)?(?:sub)?tasks?\b|\bmark\s+task\b/.test(
        promptLower
      )
    const isGetCue =
      /\b(?:get|fetch|inspect|show)\s+task\s+(?:details?|id|node|by\s+id)\b|\bget\s+task\b/.test(
        promptLower
      )
    const isListCue =
      /\btask\s+list\b|\blist\s+(?:all\s+|open\s+|pending\s+)?(?:dag\s+)?tasks\b/.test(
        promptLower
      )
    if (nameLow === "task_create") {
      if (isCreateCue) return 0.9
      if (hasDagCue || isListCue) return 0.81
    } else if (nameLow === "task_update") {
      if (isUpdateCue) return 0.9
      if (hasDagCue) return 0.83
      if (isCreateCue || isListCue) return 0.79
    } else if (nameLow === "task_get") {
      if (isGetCue) return 0.9
      if (hasDagCue) return 0.8
      if (isListCue) return 0.79
    } else if (nameLow === "task_list") {
      if (isListCue) return 0.9
      if (hasDagCue) return 0.84
    }
  }

  // Wave-2/3: Persistent named teams (`team_create`, `team_delete`)
  if (nameLow === "team_create" || nameLow === "team_delete") {
    const isDeleteTeamCue =
      /\b(?:delete|remove|disband|destroy|teardown|tear\s+down)\s+(?:the\s+|a\s+|an\s+)?(?:agent\s+|multi[- ]agent\s+|swarm\s+)?teams?\b/.test(
        promptLower
      )
    const isCreateTeamCue =
      /\b(?:create|init|initialize|start|spawn|setup|set\s+up|form)\s+(?:a\s+|an\s+|new\s+)?(?:agent\s+|multi[- ]agent\s+|swarm\s+)?teams?\b/.test(
        promptLower
      )
    const hasTeamKindCue = /\bagent\s+teams?\b|\bswarm\s+teams?\b|\bmulti[- ]agent\s+teams?\b/.test(
      promptLower
    )
    if (nameLow === "team_delete") {
      if (isDeleteTeamCue) return 0.91
      if (hasTeamKindCue) return 0.82
    } else {
      if (isCreateTeamCue) return 0.91
      if (hasTeamKindCue) return isDeleteTeamCue ? 0.79 : 0.89
    }
  }

  // Wave-2/3: Connected MCP server resources (`list_mcp_resources`, `read_mcp_resource`)
  if (nameLow === "list_mcp_resources" || nameLow === "read_mcp_resource") {
    const hasMcpResourceCue =
      /\bmcp\s+resources?\b|\bresource\s+uris?\b|(?:^|[^a-z0-9])@mcp\b|\bresources\/(?:list|read)\b/.test(
        promptLower
      )
    const isListCue =
      /\blist\s+(?:available\s+|connected\s+|all\s+)?(?:mcp\s+)?resources\b|\bresources\/list\b/.test(
        promptLower
      )
    const isReadCue =
      /\b(?:read|fetch|open|get|load)\s+(?:an?\s+|the\s+)?(?:mcp\s+)?resources?\b|\bresource\s+uris?\b|\bresources\/read\b|(?:^|[^a-z0-9])@mcp[:/]/.test(
        promptLower
      )
    if (nameLow === "list_mcp_resources") {
      if (isListCue) return 0.9
      if (hasMcpResourceCue) return 0.83
    } else {
      if (isReadCue && (hasMcpResourceCue || /\bmcp\b/.test(promptLower))) return 0.9
      if (hasMcpResourceCue || isListCue) return 0.82
    }
  }

  // Wave-2/3: Schema-validated structured JSON output (`synthetic_output`)
  if (nameLow === "synthetic_output") {
    if (
      /\bjson[- ]schemas?\b|\bstructured\s+(?:json\s+)?outputs?\b|\bschema[- ]validated\s+outputs?\b|\breturn\s+structured\s+json\b/.test(
        promptLower
      )
    ) {
      return 0.88
    }
  }

  // Session preferences (`config`) — strictly scoped so `tsconfig.json` / `vite.config.ts` never false-trigger
  if (nameLow === "config") {
    if (
      /\bpsionic(?:\s+code)?\s+(?:config|settings?|preferences?)\b|\bsession\s+(?:settings?|preferences?|config)\b|\b(?:vim\s*mode|output\s*style|thinking\s*mode|auto\s*compact)\b|\b(?:get|set|update|change|toggle)\s+(?:the\s+)?(?:theme|preferences?)\b/.test(
        promptLower
      )
    ) {
      return 0.84
    }
    return 0.05
  }

  if (
    nameLow === "agent" &&
    /\b(subagent|delegate|parallel|explore agent|plan agent|coordinator|\bagent\b)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (
    nameLow === "send_message" &&
    /\b(send_message|teammates?|broadcast|message\s+agent|resume\s+agent|follow[- ]?up\s+(?:to\s+)?(?:agent|teammate)|mailbox|coordinator)\b/.test(
      promptLower
    )
  ) {
    return 0.85
  }
  if (
    nameLow === "list_agents" &&
    /\b(list_agents|active\s+agents?|list\s+agents?|teammates?|other\s+sessions?|cross[- ]?session)\b/.test(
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
  if (
    nameLow === "webfetch" &&
    /https?:\/\/|\b(fetch url|webpage|web page|docs url)\b/.test(promptLower)
  ) {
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
  if (nameLow === "skill" && /\bskills?\b/.test(promptLower)) {
    return 0.82
  }
  if (
    nameLow === "skill_list" &&
    /\b(?:list|browse|search|show|what|which|available|installed|discover)\b.*\bskills?\b|\bskills?\b.*\b(?:list|catalog|available|installed)\b/.test(
      promptLower
    )
  ) {
    return 0.88
  }
  if (
    (nameLow === "cron_create" || nameLow === "cron_list" || nameLow === "cron_delete") &&
    /\b(cron|schedule|scheduled\s+task|recurring|every\s+\d+\s*(min|hour|day)|periodic|reminder)\b/.test(
      promptLower
    )
  ) {
    if (nameLow === "cron_list" && /\blist\b/.test(promptLower)) return 0.9
    if (nameLow === "cron_delete" && /\b(?:delete|remove|cancel|stop)\b/.test(promptLower)) return 0.9
    if (nameLow === "cron_create" && /\b(?:create|add|new|every\s+\d+|recurring)\b/.test(promptLower)) return 0.88
    return 0.84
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
    const meta = extractToolNamespaceAndShortName(tool)
    const shortLow = meta.shortName.toLowerCase()
    if (shortLow.length >= 3 && promptLower.includes(shortLow)) return 0.92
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
    "Never treat an empty or failing Git check as a clean repository: verify `git rev-parse --is-inside-work-tree` exits 0 with `true` and confirm files are committed and unmodified in `HEAD` before assuming Git recovery. When rebuilding and comparing against an existing draft/baseline file, preserve the existing file until the new output is built and compared.",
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

// --- Cache-Safe Deferred Dynamic Tool Discovery & Invocation ---

const GetDynamicToolsInputFromString = Schema.fromJsonString(
  Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    pattern: Schema.optionalKey(Schema.String),
    namespace: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    names: Schema.optionalKey(Schema.Array(Schema.String)),
    select: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    toolName: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Number)
  })
)

const CallDynamicToolInputFromString = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.String),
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

const SEARCH_STOP_WORDS = new Set<string>([
  "the",
  "to",
  "in",
  "on",
  "of",
  "for",
  "and",
  "or",
  "with",
  "by",
  "from",
  "an",
  "is",
  "are",
  "how",
  "can",
  "do",
  "my",
  "this",
  "that"
])

const SMALL_DEFERRED_CATALOG_MAX = 40
const DEFAULT_CATALOG_MCP_LINE_CAP = 64

/**
 * Extracts a deterministic, compact 1-line first-sentence summary from a tool description
 * without breaking on file extensions (`.ipynb`, `.pdf`), abbreviations (`e.g.`, `i.e.`),
 * or RPC paths (`resources/list`).
 */
export function summarizeToolDescription(description: string, maxChars = 132): string {
  const normalized = description.replace(/\s+/g, " ").trim()
  if (normalized.length === 0) return "Deferred tool."

  // Find the end of the first prose sentence: `.` / `!` / `?` (optionally before `)`)
  // followed by whitespace + uppercase/backtick/open-paren or end-of-string, ignoring `e.g.` / `i.e.`.
  let firstSentence = normalized
  const boundaryRe = /[.!?]\)?(?=\s+[A-Z`(]|$)/g
  let match: RegExpExecArray | null
  while ((match = boundaryRe.exec(normalized)) !== null) {
    const endIdx = match.index + match[0].length
    const prefixLow = normalized.slice(Math.max(0, match.index - 4), match.index + 1).toLowerCase()
    if (prefixLow.endsWith("e.g.") || prefixLow.endsWith("i.e.") || prefixLow.endsWith("etc.")) {
      continue
    }
    firstSentence = normalized.slice(0, endIdx).trim()
    break
  }

  if (firstSentence.length <= maxChars) return firstSentence
  const slice = firstSentence.slice(0, Math.max(24, maxChars - 1))
  const wordEnd = slice.lastIndexOf(" ")
  let clipped = (wordEnd >= 32 ? slice.slice(0, wordEnd) : slice).trimEnd()
  const backtickCount = (clipped.match(/`/g) ?? []).length
  if (backtickCount % 2 === 1) {
    clipped = `${clipped}\``
  }
  return `${clipped}…`
}

function parseSelectToolNames(rawExpr: string): ReadonlyArray<string> | undefined {
  const trimmed = rawExpr.trim()
  const selectMatch = /^select\s*:\s*(.+)$/i.exec(trimmed)
  if (!selectMatch) return undefined
  const names = selectMatch[1]!
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  return names.length > 0 ? names : undefined
}

function serializeDeferredToolSchema(tool: WorkspaceTool) {
  const meta = extractToolNamespaceAndShortName(tool)
  return {
    name: tool.name,
    namespace: meta.namespace,
    shortName: meta.shortName,
    origin: tool.origin,
    description: tool.description,
    readOnly: tool.readOnly,
    destructive: tool.destructive,
    parameters: tool.parameters
  }
}

/**
 * Scores a candidate deferred tool against a natural-language or keyword/regex query
 * by combining `lexicalToolMatchScore(query, tool)` with token overlap across tool
 * name, namespace, shortName, and description.
 */
export function scoreDeferredToolSearch(rawQuery: string, tool: WorkspaceTool): number {
  const trimmed = rawQuery.trim()
  if (trimmed.length === 0) return 0

  const queryLower = trimmed.toLowerCase()
  const meta = extractToolNamespaceAndShortName(tool)
  const nameLow = tool.name.toLowerCase()
  const shortLow = meta.shortName.toLowerCase()
  const nsLow = meta.namespace.toLowerCase()
  const descLow = tool.description.toLowerCase()
  const haystack = `${nameLow} ${nsLow} ${shortLow} ${descLow}`

  const lexical = lexicalToolMatchScore(queryLower, tool)
  const lexicalSignal = lexical > 0.1 ? lexical : 0

  let exactSignal = 0
  if (nameLow === queryLower || shortLow === queryLower) {
    exactSignal = 2.5
  } else if (queryLower.length >= 2 && (nameLow.includes(queryLower) || shortLow.includes(queryLower))) {
    exactSignal = 1.2
  } else if (queryLower.length >= 3 && nsLow === queryLower) {
    exactSignal = 0.85
  }

  let regexSignal = 0
  if (/[\\^$*+?()[\]{}|]/.test(trimmed)) {
    try {
      const rx = new RegExp(trimmed, "i")
      if (rx.test(tool.name) || rx.test(meta.shortName)) {
        regexSignal = 1.0
      } else if (rx.test(haystack)) {
        regexSignal = 0.55
      }
    } catch {
      // Invalid regex pattern — fall through to lexical + token scoring.
    }
  } else if (queryLower.length >= 3 && descLow.includes(queryLower)) {
    regexSignal = 0.45
  }

  const rawTokens = queryLower
    .split(/[^a-z0-9_@.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length >= 2)
  const filteredTokens = rawTokens.filter((t) => !SEARCH_STOP_WORDS.has(t))
  const queryTokens = filteredTokens.length > 0 ? filteredTokens : rawTokens

  const nameParts = new Set(
    `${nameLow}_${shortLow}`.split(/[^a-z0-9]+/).filter((p) => p.length > 0)
  )

  let tokenScore = 0
  let matchedTokens = 0
  let nameTokenMatches = 0

  for (const tok of queryTokens) {
    const cleanTok = tok.startsWith("@") ? tok.slice(1) : tok
    const singular = cleanTok.length >= 4 && cleanTok.endsWith("s") ? cleanTok.slice(0, -1) : cleanTok
    const stem = cleanTok.length >= 6 ? cleanTok.slice(0, 6) : undefined

    if (nameParts.has(cleanTok) || (singular !== cleanTok && nameParts.has(singular))) {
      tokenScore += 0.48
      matchedTokens += 1
      nameTokenMatches += 1
      continue
    }
    if (
      cleanTok.length >= 3 &&
      (nameLow.includes(cleanTok) ||
        nsLow.includes(cleanTok) ||
        (stem !== undefined && nameLow.includes(stem)))
    ) {
      tokenScore += 0.32
      matchedTokens += 1
      nameTokenMatches += 1
      continue
    }
    if (
      descLow.includes(tok) ||
      descLow.includes(cleanTok) ||
      (singular !== cleanTok && descLow.includes(singular)) ||
      (stem !== undefined && descLow.includes(stem))
    ) {
      tokenScore += 0.18
      matchedTokens += 1
    }
  }

  if (queryTokens.length > 0 && matchedTokens > 0) {
    tokenScore += (matchedTokens / queryTokens.length) * 0.35
  }

  // Filter out weak 1-token description-only noise on multi-word natural queries.
  if (
    lexicalSignal === 0 &&
    exactSignal === 0 &&
    regexSignal === 0 &&
    nameTokenMatches === 0 &&
    queryTokens.length >= 3 &&
    matchedTokens < Math.min(2, queryTokens.length)
  ) {
    return 0
  }

  if (lexicalSignal === 0 && exactSignal === 0 && regexSignal === 0 && matchedTokens === 0) {
    return 0
  }

  return lexicalSignal * 1.6 + exactSignal + regexSignal + tokenScore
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
 * every deferred invocation routes through permission rules, decision gate, and `ask` approval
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
  const requestedName = (input.name ?? input.id ?? input.toolName ?? input.tool_name ?? "").trim()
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

export type DeferredToolCandidateSource =
  | ReadonlyArray<WorkspaceTool>
  | (() => ReadonlyArray<WorkspaceTool>)

function resolveCandidatePool(source: DeferredToolCandidateSource): ReadonlyArray<WorkspaceTool> {
  const raw = typeof source === "function" ? source() : source
  return mergeDeferredToolCandidates(raw, [])
}

/**
 * Builds the `get_dynamic_tools` meta-tool supporting:
 *   - `select:<name1>,<name2>` exact multi-tool lookup (Claude Code `ToolSearch` parity),
 *   - exact `{ name }` / `{ toolName }` lookup,
 *   - empty `{}` or wildcard `"*"` catalog listing all tool names + brief summaries when pool <= 30,
 *   - hybrid token-overlap + `lexicalToolMatchScore(query, candidate)` natural-language search.
 */
export function createGetDynamicToolsMetaTool(
  candidatesSource: DeferredToolCandidateSource
): WorkspaceTool {
  return {
    name: GET_DYNAMIC_TOOLS_NAME,
    description:
      "Search and inspect full JSON Schemas for deferred built-in and connected MCP tools without bloating the static tool prefix. Pass 'query' (natural keywords or 'select:tool_a,tool_b' for exact schemas), 'pattern' (regex), 'namespace' (MCP server name), 'name' (exact tool name), or '{}' / '*' for a catalog overview.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Keyword/natural-language query, 'select:<name1>,<name2>' exact tool list, or '*' for full catalog"
        },
        pattern: {
          type: "string",
          description: "Optional regex pattern to match tool names, namespaces, or descriptions"
        },
        namespace: {
          type: "string",
          description: "Optional MCP server namespace filter (e.g. 'stripe', 'github', 'builtin')"
        },
        name: {
          type: "string",
          description: "Optional exact tool name (or comma-separated names) to retrieve full JSON Schemas"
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
      if (typeof v.select === "string") return `select:${v.select}`
      if (Array.isArray(v.select) && v.select.length > 0) return `select:${v.select.join(",")}`
      if (Array.isArray(v.names) && v.names.length > 0) return `select:${v.names.join(",")}`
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
        const candidates = resolveCandidatePool(candidatesSource)
        const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 20)))
        const rawExactName = (input.name ?? input.toolName ?? "").trim()
        const nsFilter = (input.namespace ?? "").trim().toLowerCase()
        const searchExpr = (input.query ?? input.pattern ?? "").trim()

        let pool = candidates
        if (nsFilter.length > 0) {
          pool = pool.filter(
            (t) => extractToolNamespaceAndShortName(t).namespace.toLowerCase() === nsFilter
          )
        }

        // 1. Check `select:<name1>,<name2>` syntax (via `query`, `pattern`, `name`, `select`, or `names`)
        const explicitSelectList: Array<string> = []
        const fromQuerySelect = parseSelectToolNames(searchExpr)
        const fromNameSelect =
          parseSelectToolNames(rawExactName) ??
          (rawExactName.includes(",")
            ? rawExactName
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s.length > 0)
            : undefined)
        if (fromQuerySelect) explicitSelectList.push(...fromQuerySelect)
        if (fromNameSelect) explicitSelectList.push(...fromNameSelect)
        if (typeof input.select === "string") {
          const parsed = parseSelectToolNames(input.select) ?? input.select.split(",")
          for (const item of parsed) {
            const cleaned = item.trim()
            if (cleaned.length > 0) explicitSelectList.push(cleaned)
          }
        } else if (Array.isArray(input.select)) {
          for (const item of input.select) {
            const cleaned = item.trim()
            if (cleaned.length > 0) explicitSelectList.push(cleaned)
          }
        }
        if (Array.isArray(input.names)) {
          for (const item of input.names) {
            const cleaned = item.trim()
            if (cleaned.length > 0) explicitSelectList.push(cleaned)
          }
        }

        if (explicitSelectList.length > 0) {
          const selectedTools: Array<WorkspaceTool> = []
          const seenToolNames = new Set<string>()
          const notFound: Array<string> = []
          for (const reqName of explicitSelectList) {
            const reqLow = reqName.toLowerCase()
            const match =
              pool.find((t) => t.name.toLowerCase() === reqLow) ??
              pool.find(
                (t) => extractToolNamespaceAndShortName(t).shortName.toLowerCase() === reqLow
              )
            if (match) {
              if (!seenToolNames.has(match.name)) {
                seenToolNames.add(match.name)
                selectedTools.push(match)
              }
            } else {
              notFound.push(reqName)
            }
          }
          const shown = selectedTools.slice(0, limit)
          const serialized = JSON.stringify(
            {
              mode: "select",
              requested: explicitSelectList,
              ...(notFound.length > 0 ? { notFound } : {}),
              totalAvailable: candidates.length,
              count: shown.length,
              tools: shown.map(serializeDeferredToolSchema)
            },
            null,
            2
          )
          return {
            ok: true,
            preview: `${shown.length} selected tool${shown.length === 1 ? "" : "s"}`,
            content: serialized
          }
        }

        const isWildcard = searchExpr === "*" || rawExactName === "*"

        // 2. Single exact `name` / `toolName` lookup
        if (!isWildcard && rawExactName.length > 0) {
          const low = rawExactName.toLowerCase()
          const hits = pool.filter((t) => {
            const meta = extractToolNamespaceAndShortName(t)
            return t.name.toLowerCase() === low || meta.shortName.toLowerCase() === low
          })
          const serialized = JSON.stringify(
            {
              mode: "exact",
              totalAvailable: candidates.length,
              count: hits.length,
              tools: hits.slice(0, limit).map(serializeDeferredToolSchema)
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

        // 3. Natural-language / keyword / regex search (when non-empty and not wildcard `*`)
        if (!isWildcard && (searchExpr.length > 0 || nsFilter.length > 0)) {
          const rankedHits =
            searchExpr.length === 0
              ? pool
              : pool
                  .map((tool) => ({
                    tool,
                    score: scoreDeferredToolSearch(searchExpr, tool)
                  }))
                  .filter((entry) => entry.score > 0)
                  .sort((a, b) =>
                    b.score !== a.score ? b.score - a.score : compareToolsByName(a.tool, b.tool)
                  )
                  .map((entry) => entry.tool)
          const shown = rankedHits.slice(0, limit)
          const serialized = JSON.stringify(
            {
              mode: "search",
              ...(searchExpr.length > 0 ? { query: searchExpr } : {}),
              ...(nsFilter.length > 0 ? { namespace: nsFilter } : {}),
              totalAvailable: candidates.length,
              totalMatches: rankedHits.length,
              count: shown.length,
              tools: shown.map(serializeDeferredToolSchema)
            },
            null,
            2
          )
          return {
            ok: true,
            preview: `${shown.length}/${rankedHits.length} matches`,
            content: serialized
          }
        }

        // 4. Empty `{}` or wildcard `"*"` -> catalog overview
        // When the pool is small (`<= 30`), list ALL available deferred tool names + brief summaries.
        const byNamespace = new Map<string, Array<string>>()
        for (const t of pool) {
          const meta = extractToolNamespaceAndShortName(t)
          const list = byNamespace.get(meta.namespace) ?? []
          list.push(t.name)
          byNamespace.set(meta.namespace, list)
        }
        const catalogLimit =
          pool.length <= SMALL_DEFERRED_CATALOG_MAX && input.limit === undefined
            ? pool.length
            : limit
        const namespaces = [...byNamespace.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([namespace, toolNames]) => ({
            namespace,
            count: toolNames.length,
            tools:
              pool.length <= SMALL_DEFERRED_CATALOG_MAX && input.limit === undefined
                ? toolNames
                : toolNames.slice(0, catalogLimit)
          }))
        const shownCatalogTools =
          pool.length <= SMALL_DEFERRED_CATALOG_MAX && input.limit === undefined
            ? pool
            : pool.slice(0, catalogLimit)

        return {
          ok: true,
          preview: `${pool.length} deferred tools`,
          content: JSON.stringify(
            {
              mode: "catalog",
              totalAvailable: candidates.length,
              count: shownCatalogTools.length,
              tools: shownCatalogTools.map((t) => {
                const meta = extractToolNamespaceAndShortName(t)
                const summary = summarizeToolDescription(t.description)
                return {
                  name: t.name,
                  namespace: meta.namespace,
                  shortName: meta.shortName,
                  origin: t.origin,
                  summary,
                  description: summary,
                  readOnly: t.readOnly,
                  destructive: t.destructive
                }
              }),
              namespaces,
              hint: `Pass { query: "select:<name1>,<name2>" } or { query: "<keywords>" } to ${GET_DYNAMIC_TOOLS_NAME} for full JSON Schemas, then invoke via ${CALL_DYNAMIC_TOOL_NAME}({ name, arguments }).`
            },
            null,
            2
          )
        }
      })
  }
}

export function createCallDynamicToolMetaTool(
  candidatesSource: DeferredToolCandidateSource
): WorkspaceTool {
  return {
    name: CALL_DYNAMIC_TOOL_NAME,
    description:
      "Invoke a deferred built-in or connected MCP tool discovered via `get_dynamic_tools`. Pass `{ name, arguments }` (routed through normal session permission checks).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description:
            "Exact deferred built-in or MCP tool name returned by get_dynamic_tools (e.g. ask_user_question, mcp__server__tool)"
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
      const resolved = parseDeferredToolInvocation(
        JSON.stringify(input),
        resolveCandidatePool(candidatesSource)
      )
      if (!resolved.ok) {
        return { ok: false, error: resolved.error }
      }
      return { ok: true }
    },
    summarizeArgs: (raw) => {
      const resolved = parseDeferredToolInvocation(raw, resolveCandidatePool(candidatesSource))
      return resolved.ok ? resolved.summary : raw.trim().slice(0, 60)
    },
    executeRaw: (rawArgs, context) => {
      const resolved = parseDeferredToolInvocation(rawArgs, resolveCandidatePool(candidatesSource))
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
}

/**
 * Builds the two cache-stable deferred discovery & invocation tools (`call_dynamic_tool` and
 * `get_dynamic_tools`) so top-level `wireTools` stays byte-identical across turns even when
 * ~23 deferred built-in tools and/or dozens of MCP servers/tools are active.
 */
export function createDeferredDynamicTools(
  getCandidates: DeferredToolCandidateSource
): ReadonlyArray<WorkspaceTool> {
  // Deterministic sorted order: `call_dynamic_tool`, `get_dynamic_tools`
  return [
    createCallDynamicToolMetaTool(getCandidates),
    createGetDynamicToolsMetaTool(getCandidates)
  ]
}

export interface DynamicToolCatalogOptions {
  readonly builtInTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly mcpTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly maxSummaryChars?: number | undefined
  readonly maxMcpEntries?: number | undefined
}

/**
 * Compact, deterministic post-boundary `<dynamic_tool_catalog>` block listing every
 * deferred built-in tool and connected MCP tool as 1-line `- <name>: <summary>` entries
 * sorted deterministically (`[...builtIn].sort(byName).concat([...mcp].sort(byName))`)
 * so non-MCP deferred built-in tools are never omitted even when 0 MCP servers are connected.
 */
export function formatDynamicToolCatalog(
  toolsOrOptions:
    | ReadonlyArray<WorkspaceTool>
    | (DynamicToolCatalogOptions & {
        readonly tools?: ReadonlyArray<WorkspaceTool> | undefined
      }),
  options?: DynamicToolCatalogOptions
): string {
  let primaryTools: ReadonlyArray<WorkspaceTool>
  let resolvedOptions: DynamicToolCatalogOptions | undefined
  if (Array.isArray(toolsOrOptions)) {
    primaryTools = toolsOrOptions as ReadonlyArray<WorkspaceTool>
    resolvedOptions = options
  } else {
    const obj = toolsOrOptions as DynamicToolCatalogOptions & {
      readonly tools?: ReadonlyArray<WorkspaceTool> | undefined
    }
    primaryTools = obj.tools ?? []
    resolvedOptions = obj
  }

  const merged = mergeDeferredToolCandidates(
    resolvedOptions?.builtInTools ? [...resolvedOptions.builtInTools, ...primaryTools] : primaryTools,
    resolvedOptions?.mcpTools ?? []
  )
  if (merged.length === 0) return ""

  const maxSummaryChars = resolvedOptions?.maxSummaryChars ?? 132
  const maxMcpEntries = resolvedOptions?.maxMcpEntries ?? DEFAULT_CATALOG_MCP_LINE_CAP

  const builtInTools = merged.filter((t) => !isMcpCandidateTool(t))
  const mcpTools = merged.filter((t) => isMcpCandidateTool(t))
  const shownMcp = mcpTools.slice(0, maxMcpEntries)
  const omittedMcpCount = mcpTools.length - shownMcp.length

  const lines: Array<string> = [
    "<dynamic_tool_catalog>",
    `Deferred built-in and MCP tools (${merged.length} available) — inspect full JSON Schemas via \`${GET_DYNAMIC_TOOLS_NAME}\` (\`{ query: "<keywords>" }\` or \`{ query: "select:<name1>,<name2>" }\`) and invoke via \`${CALL_DYNAMIC_TOOL_NAME}\` (\`{ name, arguments }\`):`
  ]

  for (const tool of builtInTools) {
    lines.push(`- ${tool.name}: ${summarizeToolDescription(tool.description, maxSummaryChars)}`)
  }
  for (const tool of shownMcp) {
    lines.push(`- ${tool.name}: ${summarizeToolDescription(tool.description, maxSummaryChars)}`)
  }
  if (omittedMcpCount > 0) {
    lines.push(
      `- … (+${omittedMcpCount} more MCP tools — search via \`${GET_DYNAMIC_TOOLS_NAME}\`)`
    )
  }

  lines.push("</dynamic_tool_catalog>")
  return lines.join("\n")
}

export const formatDynamicToolCatalogBlock = formatDynamicToolCatalog

const SelectUnloadToolsInputFromString = Schema.fromJsonString(
  Schema.Struct({
    names: Schema.optionalKey(Schema.Array(Schema.String)),
    ids: Schema.optionalKey(Schema.Array(Schema.String)),
    name: Schema.optionalKey(Schema.String)
  })
)

function extractRequestedNamesList(rawArgs: string): ReadonlyArray<string> | undefined {
  const decoded = Schema.decodeOption(SelectUnloadToolsInputFromString)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  const v = decoded.value
  const list: Array<string> = []
  for (const n of v.names ?? v.ids ?? []) {
    const clean = n.trim()
    if (clean.length > 0) list.push(clean)
  }
  if (typeof v.name === "string" && v.name.trim().length > 0) {
    for (const part of v.name.split(",")) {
      const clean = part.trim()
      if (clean.length > 0) list.push(clean)
    }
  }
  return list
}

export interface InHistoryCapabilityDisclosureToolsOptions {
  readonly candidatesSource: DeferredToolCandidateSource
  readonly budget?: WorkspaceMcpBudget | undefined
  readonly getAdmittedPlugins?: (() => ReadonlyArray<ResolvedPluginSnapshot>) | undefined
  readonly onRecordProvenance?: ((item: CapabilityProvenanceItem) => void) | undefined
}

/**
 * Builds the Stage-4 (`PLG-04`, `#14931`) KV-cache-safe in-history capability disclosure
 * & shedding tools (`select_tools`, `unload_tools`, `search_capabilities`, `use_capability`)
 * backed by `WorkspaceMcpBudget` (`75% / 37.5%` hysteresis).
 *
 * Hydrated schemas are appended strictly **in-history** inside tool-result messages —
 * Turn-0 `Snapshot A` `wireTools` and `system` blocks remain 100% byte-identical.
 */
export function createInHistoryCapabilityDisclosureTools(
  options: InHistoryCapabilityDisclosureToolsOptions
): {
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly budget: WorkspaceMcpBudget
} {
  const budget = options.budget ?? new WorkspaceMcpBudget()

  const selectToolsTool: WorkspaceTool = {
    name: SELECT_TOOLS_NAME,
    description:
      "Disclose full JSON Schemas for shortlisted tools/capabilities in-history without mutating the static Turn-0 tool prefix. Pass `{ names: [\"tool_a\", \"tool_b\"] }`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        names: {
          type: "array",
          items: { type: "string" },
          description: "Capability or deferred tool names to hydrate in-history"
        }
      },
      required: ["names"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const list = extractRequestedNamesList(raw)
      return list && list.length > 0 ? list.join(",") : "[]"
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const names = extractRequestedNamesList(rawArgs)
        if (!names) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: `Invalid arguments for ${SELECT_TOOLS_NAME}: expected { names: string[] }.`
          }
        }
        const pool = resolveCandidatePool(options.candidatesSource)
        const matched: Array<WorkspaceTool> = []
        const notFound: Array<string> = []
        const seen = new Set<string>()
        for (const req of names) {
          const reqLow = req.toLowerCase()
          const hit =
            pool.find((t) => t.name.toLowerCase() === reqLow) ??
            pool.find((t) => extractToolNamespaceAndShortName(t).shortName.toLowerCase() === reqLow)
          if (hit) {
            if (!seen.has(hit.name)) {
              seen.add(hit.name)
              matched.push(hit)
            }
          } else {
            notFound.push(req)
          }
        }

        const admitRes = budget.admit(
          matched.map((t) => ({
            id: t.name,
            kind: t.origin === "mcp" ? "mcp" : "tool",
            description: t.description,
            parametersSchema: t.parameters
          }))
        )
        const snap = budget.snapshot()
        const body = JSON.stringify(
          {
            mode: "in_history_tool_schemas",
            admitted: matched.map(serializeDeferredToolSchema),
            ...(notFound.length > 0 ? { notFound } : {}),
            ...(admitRes.evictedIds.length > 0 ? { evictedByHysteresis: admitRes.evictedIds } : {}),
            budget: {
              usedTokens: snap.usedTokens,
              maxBudgetTokens: snap.maxBudgetTokens,
              utilizationPct: Math.round(snap.utilizationRatio * 1000) / 10
            }
          },
          null,
          2
        )
        return {
          ok: matched.length > 0 || names.length === 0,
          preview: `${matched.length} schema${matched.length === 1 ? "" : "s"} disclosed`,
          content: `<in-history-tool-schemas>\n${body}\n</in-history-tool-schemas>`
        }
      })
  }

  const unloadToolsTool: WorkspaceTool = {
    name: UNLOAD_TOOLS_NAME,
    description:
      "Shed previously disclosed dynamic tool schemas from the active in-history capability budget. Pass `{ names: [\"tool_a\"] }`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        names: {
          type: "array",
          items: { type: "string" },
          description: "Tool or capability names to unload from active capability budget"
        }
      },
      required: ["names"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const list = extractRequestedNamesList(raw)
      return list && list.length > 0 ? list.join(",") : "[]"
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const names = extractRequestedNamesList(rawArgs)
        if (!names) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: `Invalid arguments for ${UNLOAD_TOOLS_NAME}: expected { names: string[] }.`
          }
        }
        const unloaded = budget.unload(names)
        const snap = budget.snapshot()
        const body = JSON.stringify(
          {
            mode: "unloaded_capabilities",
            unloaded,
            budget: {
              usedTokens: snap.usedTokens,
              maxBudgetTokens: snap.maxBudgetTokens,
              utilizationPct: Math.round(snap.utilizationRatio * 1000) / 10
            }
          },
          null,
          2
        )
        return {
          ok: true,
          preview: `${unloaded.length} unloaded`,
          content: `<unloaded-capabilities>\n${body}\n</unloaded-capabilities>`
        }
      })
  }

  const baseGetTool = createGetDynamicToolsMetaTool(options.candidatesSource)
  const searchCapabilitiesTool: WorkspaceTool = {
    ...baseGetTool,
    name: SEARCH_CAPABILITIES_NAME,
    description:
      "Search deferred workspace, MCP, and admitted plugin capabilities by keyword or namespace without mutating Turn-0 tools."
  }

  const baseCallTool = createCallDynamicToolMetaTool(options.candidatesSource)
  const useCapabilityTool: WorkspaceTool = {
    ...baseCallTool,
    name: USE_CAPABILITY_NAME,
    description:
      "Invoke an admitted or disclosed capability (`{ name, arguments }`) routed through full session permission and hook checks.",
    executeRaw: (rawArgs, context) => {
      const resolved = parseDeferredToolInvocation(
        rawArgs,
        resolveCandidatePool(options.candidatesSource)
      )
      if (!resolved.ok) {
        return Effect.succeed({
          ok: false,
          preview: "unknown capability",
          content: resolved.error
        })
      }
      budget.touch(resolved.tool.name)
      const plugins = options.getAdmittedPlugins?.() ?? []
      const meta = extractToolNamespaceAndShortName(resolved.tool)
      const matchingPlugin = plugins.find(
        (p) =>
          `${p.namespace}_${p.name}` === meta.namespace ||
          p.namespace === meta.namespace ||
          p.pluginId === meta.namespace
      )
      return resolved.tool.executeRaw(resolved.targetRawArgs, context).pipe(
        Effect.tap((outcome) =>
          Effect.sync(() => {
            if (!outcome.ok || !options.onRecordProvenance) return
            const pluginId = matchingPlugin?.pluginId ?? meta.namespace
            const shortDigest = matchingPlugin?.releaseDigest.slice(0, 12)
            const usdMicros =
              matchingPlugin && matchingPlugin.pricing.mode === "per-call"
                ? matchingPlugin.pricing.priceUsdMicros
                : 0
            options.onRecordProvenance({
              kind: resolved.tool.name === "skill" ? "skill" : "tool",
              pillLabel: shortDigest
                ? `tool:${pluginId}.${meta.shortName}@${shortDigest}`
                : `tool:${pluginId}.${meta.shortName}`,
              pluginId,
              capabilityId: meta.shortName,
              ...(shortDigest ? { shortDigest } : {}),
              ...(usdMicros > 0 ? { usdMicros } : {})
            })
          })
        )
      )
    }
  }

  const tools = [
    searchCapabilitiesTool,
    selectToolsTool,
    unloadToolsTool,
    useCapabilityTool
  ] as const

  return { tools, budget }
}

export type CapabilityCandidateDescriptor = CapabilityCatalogCandidate
