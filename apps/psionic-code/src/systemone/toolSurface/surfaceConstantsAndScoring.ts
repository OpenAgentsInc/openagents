/**
 * System One Lean 6-Tool Surface Constants, Tool Surface Partitioning, Deferred Candidate
 * Merging, and Lexical / Nemotron `state_sees_no_questions` Tool Match Scoring.
 */
import crypto from "node:crypto"
import {
  SEARCH_CAPABILITIES_TOOL_NAME,
  SELECT_TOOLS_TOOL_NAME,
  UNLOAD_TOOLS_TOOL_NAME,
  USE_CAPABILITY_TOOL_NAME
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import {
  ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  isNoulAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "../../chat/decisionGate.ts"
import type { WorkspaceTool } from "../../tools/workspaceTools.ts"

export const GET_DYNAMIC_TOOLS_NAME = "get_dynamic_tools" as const
export const CALL_DYNAMIC_TOOL_NAME = "call_dynamic_tool" as const
export const SELECT_TOOLS_NAME = SELECT_TOOLS_TOOL_NAME
export const UNLOAD_TOOLS_NAME = UNLOAD_TOOLS_TOOL_NAME
export const SEARCH_CAPABILITIES_NAME = SEARCH_CAPABILITIES_TOOL_NAME
export const USE_CAPABILITY_NAME = USE_CAPABILITY_TOOL_NAME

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

export const LOCAL_STABLE_EXTRA_TOOL_NAMES = [
  "list",
  "agent",
  "webfetch",
  "websearch",
  "todowrite",
  "todoread"
] as const
const LOCAL_STABLE_EXTRA_TOOL_SET = new Set<string>(LOCAL_STABLE_EXTRA_TOOL_NAMES)

/** First-party Fenix Tier-0A `/dev/tassadar` tool exposed on local Zeratul surfaces. */
export const FENIX_TASSADAR_TOOL_NAMES = ["exec_vm"] as const
const FENIX_TASSADAR_TOOL_SET = new Set<string>(FENIX_TASSADAR_TOOL_NAMES)

/** First-party opt-in Day-to-Day Zeratul Tier-2 mod tools (`#15155`). */
export const DAYTODAY_FIRST_PARTY_TOOL_NAMES = [
  "daytoday_status",
  "daytoday_set_profile",
  "issue_plan_dag",
  "issue_verify_closure_gate",
  "forensics_scan_transcript",
  "forensics_diff_doc_vs_code",
  "fleet_tpu_probe",
  "fleet_mira_exec",
  "fleet_gcs_ls"
] as const
const DAYTODAY_FIRST_PARTY_TOOL_SET = new Set<string>(DAYTODAY_FIRST_PARTY_TOOL_NAMES)

/**
 * Core deferred built-in tools remaining in `apps/psionic-code/src/tools/` after `TC-05`
 * (`#14958`) extracted `oa-image-gen`, `oa-notebooks`, `oa-pdf`, `oa-scheduler`, and
 * `oa-containers` into standalone first-party `psionic/oa-*` plugins.
 */
export const DEFERRED_BUILTIN_TOOL_NAMES = [
  "ask_user_question",
  "config",
  "enter_worktree",
  "exit_worktree",
  "list_agents",
  "list_mcp_resources",
  "lsp",
  "read_mcp_resource",
  "send_message",
  "skill",
  "skill_list",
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

export const DEFERRED_META_TOOL_SET: ReadonlySet<string> = new Set<string>([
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

export function partitionToolSurface(
  allTools: ReadonlyArray<WorkspaceTool>,
  options: {
    readonly surfaceMode: ToolSurfaceMode
    readonly goalActive: boolean
    readonly rsiActive: boolean
    readonly persistentActive: boolean
    readonly coordinatorActive?: boolean | undefined
    readonly stableLocalSurface?: boolean | undefined
    readonly zeratulActive?: boolean | undefined
    readonly depth: number
  }
): ToolSurfacePartition {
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
    if (options.zeratulActive === true && FENIX_TASSADAR_TOOL_SET.has(tool.name)) {
      alwaysVisible.push(tool)
      continue
    }
    if (DAYTODAY_FIRST_PARTY_TOOL_SET.has(tool.name)) {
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

export function compareToolsByName(a: WorkspaceTool, b: WorkspaceTool): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

export function isMcpCandidateTool(tool: WorkspaceTool): boolean {
  return tool.origin === "mcp" || tool.name.startsWith("mcp__")
}

export function extractToolNamespaceAndShortName(tool: WorkspaceTool): {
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
    if (
      nameLow === "lsp" ||
      nameLow === "webfetch" ||
      nameLow === "websearch" ||
      nameLow === "todowrite" ||
      nameLow === "todoread"
    ) {
      return 0.9
    }
  }

  if (nameLow === "ask_user_question") {
    if (
      /\bclarif[a-z]*\b|\bask\s+(?:the\s+)?user\b|\bmultiple[- ]choice\b|\bmulti[- ]?select\b|\bwhich\s+options?\b|\b(?:choose|pick)\s+(?:an?\s+|between\s+)?options?\b|\bambigu(?:ous|ity)\b|\bdisambiguat[a-z]*\b|\buser\s+questions?\b/.test(
        promptLower
      )
    ) {
      return 0.88
    }
  }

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

  if (nameLow === "synthetic_output") {
    if (
      /\bjson[- ]schemas?\b|\bstructured\s+(?:json\s+)?outputs?\b|\bschema[- ]validated\s+outputs?\b|\breturn\s+structured\s+json\b/.test(
        promptLower
      )
    ) {
      return 0.88
    }
  }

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
    nameLow === "generate_image" &&
    /\b(generate\s+(?:an?\s+)?image|create\s+(?:an?\s+)?image|imagen|illustration|icon\s+png|render\s+(?:an?\s+)?image)\b/.test(
      promptLower
    )
  ) {
    return 0.88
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
  if (
    (nameLow === "todowrite" || nameLow === "todoread") &&
    /\b(todo|checklist|task list)\b/.test(promptLower)
  ) {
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
    if (nameLow === "cron_delete" && /\b(?:delete|remove|cancel|stop)\b/.test(promptLower))
      return 0.9
    if (
      nameLow === "cron_create" &&
      /\b(?:create|add|new|every\s+\d+|recurring)\b/.test(promptLower)
    )
      return 0.88
    return 0.84
  }
  if (
    nameLow === "sleep" &&
    /\b(sleep|wait\s+\d+|pause\s+for|poll\s+later|wake\s*up)\b/.test(promptLower)
  ) {
    return 0.85
  }
  if (
    nameLow === "env_info" &&
    /\b(which model|what model|provider|environment|runtime)\b/.test(promptLower)
  ) {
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
    const wordCount = promptLower.trim().split(/\s+/).filter(Boolean).length
    if (
      wordCount <= 3 &&
      allCandidates.every((tool) => lexicalToolMatchScore(tool, promptLower) <= 0.05)
    ) {
      return { selectedTools: [], selectedNames: [], fallback: false, latencyMs: 0 }
    }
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
    let minProb = Number.POSITIVE_INFINITY
    let maxProb = Number.NEGATIVE_INFINITY
    for (let i = 0; i < candidates.length; i++) {
      const tool = candidates[i]
      if (!tool) continue
      const ans = res.answers[`tool_${i}`]
      const prob = isNoulAnswer(ans) ? ans.noul : 0
      if (prob < minProb) minProb = prob
      if (prob > maxProb) maxProb = prob
      probabilities[tool.name] = prob
      ranked.push({ tool, prob })
    }
    if (candidates.length >= 2 && maxProb - minProb < 1e-4) {
      return runFallback()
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
      model: res.model ?? endpoint.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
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
