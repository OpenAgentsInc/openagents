/**
 * Canonical First-Party Toggleable Core Plugin Catalog (`ZC-03` `#14970`, `ZC-04` `#14971`, `ZC-05` `#14972`).
 *
 * Single source of truth across `apps/psionic-code`, `@openagentsinc/agent`, `@openagentsinc/ui`,
 * `apps/desktop`, and `apps/web` mapping every built-in tool, slash command, and prompt contributor
 * to its owning `psionic/*` first-party plugin.
 */

declare const __PSIONIC_FEATURE_DELEGATES__: boolean | undefined
declare const __PSIONIC_FEATURE_WALLET__: boolean | undefined
declare const __PSIONIC_FEATURE_TRACE_SELLER__: boolean | undefined
declare const __PSIONIC_FEATURE_EARN__: boolean | undefined

export const CORE_PLUGIN_IDS = {
  persona: "psionic/core-persona",
  environment: "psionic/core-environment",
  projectInstructions: "psionic/core-project-instructions",
  filesystem: "psionic/core-filesystem",
  search: "psionic/core-search",
  shell: "psionic/core-shell",
  lsp: "psionic/core-lsp",
  subagents: "psionic/core-subagents",
  tasksWorkflows: "psionic/core-tasks-workflows",
  codingHarness: "psionic/core-coding-harness",
  systemOne: "psionic/core-system-one",
  memory: "psionic/core-memory",
  skills: "psionic/core-skills",
  batchRouter: "psionic/core-batch-router",
  web: "psionic/core-web",
  mcp: "psionic/core-mcp",
  hooksRules: "psionic/core-hooks-rules",
  sessionCommands: "psionic/core-session-commands",
  goalsRsi: "psionic/oa-goals-rsi",
  cloudCommerce: "psionic/oa-cloud-commerce",
  earn: "psionic/oa-earn"
} as const

export type BundledCorePluginId = (typeof CORE_PLUGIN_IDS)[keyof typeof CORE_PLUGIN_IDS]

export const DOMAIN_FIRST_PARTY_PLUGIN_IDS = {
  imageGen: "psionic/oa-image-gen",
  notebooks: "psionic/oa-notebooks",
  pdf: "psionic/oa-pdf",
  scheduler: "psionic/oa-scheduler",
  containers: "psionic/oa-containers",
  sovereign: "psionic/oa-sovereign",
  traceSeller: "psionic/oa-trace-seller",
  daytodayDev: "psionic/oa-daytoday-dev",
  issueCloser: "psionic/oa-issue-closer",
  chatForensics: "psionic/oa-chat-forensics",
  fleetOps: "psionic/oa-fleet-ops"
} as const

export type DomainFirstPartyPluginId =
  (typeof DOMAIN_FIRST_PARTY_PLUGIN_IDS)[keyof typeof DOMAIN_FIRST_PARTY_PLUGIN_IDS]

/**
 * First-party toggleable Desktop UI & workbench plugins (`defaultEnabled: false` — opt-in).
 * Disabling any of these removes 100% of its chrome, chips, sidebar rows, slash commands,
 * and Command Palette entries from `apps/psionic-desktop` (macOS & Linux).
 */
export const DESKTOP_PLUGINS_SCHEMA = "openagents.desktop.plugins.v1" as const

export const DESKTOP_UI_PLUGIN_IDS = {
  tbench: "psionic/oa-tbench",
  fenixSandbox: "psionic/oa-fenix-sandbox",
  files: "psionic/desktop-files",
  split: "psionic/desktop-split",
  triage: "psionic/desktop-triage",
  voice: "psionic/oa-voice",
  perfHud: "psionic/desktop-perf-hud",
  daytodayDev: "psionic/oa-daytoday-dev",
  issueCloser: "psionic/oa-issue-closer",
  chatForensics: "psionic/oa-chat-forensics",
  fleetOps: "psionic/oa-fleet-ops"
} as const

export type DesktopUiPluginId = (typeof DESKTOP_UI_PLUGIN_IDS)[keyof typeof DESKTOP_UI_PLUGIN_IDS]

export interface DesktopUiPluginSpec {
  readonly pluginId: DesktopUiPluginId
  readonly name: string
  readonly title: string
  readonly description: string
  readonly defaultEnabled: boolean
  readonly startupEstimatedTokens: number
}

export const DESKTOP_UI_PLUGIN_SPECS: ReadonlyArray<DesktopUiPluginSpec> = [
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.tbench,
    name: "oa-tbench",
    title: "Terminal-Bench",
    description: "Container benchmark workbench, /tbench picker, task brief, and live verifier.",
    defaultEnabled: false,
    startupEstimatedTokens: 0
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.fenixSandbox,
    name: "oa-fenix-sandbox",
    title: "Fenix CoW Sandbox",
    description: "OARP1 repository sandbox badge, CoW diff/reset bar, and starter prompts.",
    defaultEnabled: false,
    startupEstimatedTokens: 0
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.files,
    name: "desktop-files",
    title: "File Tree & Diff",
    description: "Sidebar Files tab, workspace file tree, and unified/split diff viewer.",
    defaultEnabled: false,
    startupEstimatedTokens: 0
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.split,
    name: "desktop-split",
    title: "Split Panes",
    description: "Binary split chat panes and draggable sash layout (/split, Cmd+D).",
    defaultEnabled: false,
    startupEstimatedTokens: 0
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.triage,
    name: "desktop-triage",
    title: "Thread Triage",
    description: "Six-state sidebar urgency filter grid (All, Input, Review, Work, Done, Arch).",
    defaultEnabled: false,
    startupEstimatedTokens: 0
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.voice,
    name: "oa-voice",
    title: "Voice Input",
    description: "Composer microphone control and live voice spectrum ribbon.",
    defaultEnabled: false,
    startupEstimatedTokens: 0
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.perfHud,
    name: "desktop-perf-hud",
    title: "GPU Perf HUD",
    description: "Corner FPS and GPU frame-time telemetry overlay.",
    defaultEnabled: false,
    startupEstimatedTokens: 0
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.daytodayDev,
    name: "oa-daytoday-dev",
    title: "Day-to-Day Dev",
    description: "Hybrid Zeratul mode with Frugal/Balanced/Max-Speed profiles and live GA cost chip.",
    defaultEnabled: false,
    startupEstimatedTokens: 180
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.issueCloser,
    name: "oa-issue-closer",
    title: "Issue Closer",
    description: "Budgeted multi-worktree epic swarm with RunBudgetLedger and closure gate.",
    defaultEnabled: false,
    startupEstimatedTokens: 210
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.chatForensics,
    name: "oa-chat-forensics",
    title: "Chat Forensics",
    description: "Antigravity & Psionic transcript loop auditor, /handoff, and /re-audit.",
    defaultEnabled: false,
    startupEstimatedTokens: 190
  },
  {
    pluginId: DESKTOP_UI_PLUGIN_IDS.fleetOps,
    name: "oa-fleet-ops",
    title: "Fleet Ops",
    description: "Ironwood TPU & Tailnet Mira safe ops with fail-closed #14680 prod-VM deny list.",
    defaultEnabled: false,
    startupEstimatedTokens: 195
  }
]

const DESKTOP_UI_PLUGIN_ID_SET: ReadonlySet<string> = new Set<string>(
  DESKTOP_UI_PLUGIN_SPECS.map((s) => s.pluginId)
)

export function isDesktopUiPluginId(pluginId: string): pluginId is DesktopUiPluginId {
  return DESKTOP_UI_PLUGIN_ID_SET.has(pluginId.trim().toLowerCase())
}

export type AnyFirstPartyPluginId =
  | BundledCorePluginId
  | DomainFirstPartyPluginId
  | DesktopUiPluginId

export interface CanonicalCorePluginSpec {
  readonly pluginId: BundledCorePluginId
  readonly name: string
  readonly dirName: string
  readonly version: string
  readonly description: string
  readonly defaultEnabled: boolean
  readonly startupEstimatedTokens: number
  readonly toolNames: ReadonlyArray<string>
}

export const BUNDLED_CORE_PLUGIN_MANIFEST_SPECS: ReadonlyArray<CanonicalCorePluginSpec> = [
  {
    pluginId: CORE_PLUGIN_IDS.persona,
    name: "core-persona",
    dirName: "core-persona",
    version: "1.0.0",
    description: "Base coding identity, tone, agent profile, and output style rules.",
    defaultEnabled: true,
    startupEstimatedTokens: 96,
    toolNames: []
  },
  {
    pluginId: CORE_PLUGIN_IDS.environment,
    name: "core-environment",
    dirName: "core-environment",
    version: "1.0.0",
    description: "Workspace directory, platform, date, and model runtime header.",
    defaultEnabled: true,
    startupEstimatedTokens: 48,
    toolNames: []
  },
  {
    pluginId: CORE_PLUGIN_IDS.projectInstructions,
    name: "core-project-instructions",
    dirName: "core-project-instructions",
    version: "1.0.0",
    description: "Repository AGENTS.md instructions and compaction-immune gotchas.",
    defaultEnabled: true,
    startupEstimatedTokens: 64,
    toolNames: []
  },
  {
    pluginId: CORE_PLUGIN_IDS.filesystem,
    name: "core-filesystem",
    dirName: "core-filesystem",
    version: "1.0.0",
    description: "Workspace file reading, writing, Hashline editing, patching, and listing.",
    defaultEnabled: true,
    startupEstimatedTokens: 140,
    toolNames: ["read", "write", "edit", "patch", "list"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.search,
    name: "core-search",
    dirName: "core-search",
    version: "1.0.0",
    description: "Fast glob, ripgrep content search, structural workspace map, and history search.",
    defaultEnabled: true,
    startupEstimatedTokens: 92,
    toolNames: ["glob", "grep", "workspace_map", "search_conversations"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.shell,
    name: "core-shell",
    dirName: "core-shell",
    version: "1.0.0",
    description: "Sandboxed bash/shell execution, background jobs, and environment inspection.",
    defaultEnabled: true,
    startupEstimatedTokens: 110,
    toolNames: ["bash", "shell", "env_info", "exec_vm"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.lsp,
    name: "core-lsp",
    dirName: "core-lsp",
    version: "1.0.0",
    description: "Language Server Protocol navigation and post-edit diagnostics.",
    defaultEnabled: true,
    startupEstimatedTokens: 36,
    toolNames: ["lsp"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.subagents,
    name: "core-subagents",
    dirName: "core-subagents",
    version: "1.0.0",
    description: "Delegated specialist subagents, team mailboxes, and isolated git worktrees.",
    defaultEnabled: true,
    startupEstimatedTokens: 84,
    toolNames: [
      "agent",
      "subagent",
      "team_create",
      "team_delete",
      "send_message",
      "list_agents",
      "enter_worktree",
      "exit_worktree"
    ]
  },
  {
    pluginId: CORE_PLUGIN_IDS.tasksWorkflows,
    name: "core-tasks-workflows",
    dirName: "core-tasks-workflows",
    version: "1.0.0",
    description: "Session checklists, background task DAG tools, workflows, and wakeup acks.",
    defaultEnabled: true,
    startupEstimatedTokens: 76,
    toolNames: [
      "todowrite",
      "todoread",
      "task_create",
      "task_update",
      "task_get",
      "task_list",
      "task_stop",
      "task_output",
      "ack_notification",
      "workflow",
      "synthetic_output"
    ]
  },
  {
    pluginId: CORE_PLUGIN_IDS.codingHarness,
    name: "core-coding-harness",
    dirName: "core-coding-harness",
    version: "1.0.0",
    description: "Interactive user questions, plan mode, context notes, and harness guards.",
    defaultEnabled: true,
    startupEstimatedTokens: 60,
    toolNames: ["ask_user_question", "question"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.systemOne,
    name: "core-system-one",
    dirName: "core-system-one",
    version: "1.0.0",
    description: "Turn-1 workspace briefing and dynamic capability shortlist routing.",
    defaultEnabled: true,
    startupEstimatedTokens: 44,
    toolNames: []
  },
  {
    pluginId: CORE_PLUGIN_IDS.memory,
    name: "core-memory",
    dirName: "core-memory",
    version: "1.0.0",
    description: "Verified memory ledger, relevant-memory recall, and consolidation.",
    defaultEnabled: true,
    startupEstimatedTokens: 52,
    toolNames: [
      "memory_read",
      "memory_write",
      "memory_delete",
      "memory_list",
      "memory_search",
      "verified_memory_upsert",
      "verified_memory_list",
      "verified_memory_delete"
    ]
  },
  {
    pluginId: CORE_PLUGIN_IDS.skills,
    name: "core-skills",
    dirName: "core-skills",
    version: "1.0.0",
    description: "Reusable Markdown skills, slash skills, and dynamic skill catalog.",
    defaultEnabled: true,
    startupEstimatedTokens: 56,
    toolNames: ["skill", "skill_list"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.batchRouter,
    name: "core-batch-router",
    dirName: "core-batch-router",
    version: "1.0.0",
    description: "Code-mode batch execution and deferred dynamic tool discovery/invocation.",
    defaultEnabled: true,
    startupEstimatedTokens: 68,
    toolNames: [
      "execute_batch",
      "get_dynamic_tools",
      "call_dynamic_tool",
      "search_capabilities",
      "select_tools",
      "unload_tools",
      "use_capability"
    ]
  },
  {
    pluginId: CORE_PLUGIN_IDS.web,
    name: "core-web",
    dirName: "core-web",
    version: "1.0.0",
    description: "Sandboxed web page fetching, web search, and GitHub PR/issue tools.",
    defaultEnabled: true,
    startupEstimatedTokens: 48,
    toolNames: [
      "webfetch",
      "web_fetch",
      "websearch",
      "web_search",
      "github_get_pr",
      "github_list_prs",
      "github_get_issue",
      "github_create_comment"
    ]
  },
  {
    pluginId: CORE_PLUGIN_IDS.mcp,
    name: "core-mcp",
    dirName: "core-mcp",
    version: "1.0.0",
    description: "Model Context Protocol server tools, resources, and delta notifications.",
    defaultEnabled: true,
    startupEstimatedTokens: 44,
    toolNames: ["list_mcp_resources", "read_mcp_resource"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.hooksRules,
    name: "core-hooks-rules",
    dirName: "core-hooks-rules",
    version: "1.0.0",
    description: "Lifecycle hooks and stream-time TTSR rule enforcement.",
    defaultEnabled: true,
    startupEstimatedTokens: 32,
    toolNames: []
  },
  {
    pluginId: CORE_PLUGIN_IDS.sessionCommands,
    name: "core-session-commands",
    dirName: "core-session-commands",
    version: "1.0.0",
    description: "Interactive session management commands, preferences config tool, and side queries.",
    defaultEnabled: true,
    startupEstimatedTokens: 52,
    toolNames: ["config"]
  },
  {
    pluginId: CORE_PLUGIN_IDS.goalsRsi,
    name: "oa-goals-rsi",
    dirName: "oa-goals-rsi",
    version: "1.0.0",
    description: "Autonomous verified goal loops and recursive self-improvement tracking.",
    defaultEnabled: true,
    startupEstimatedTokens: 40,
    toolNames: [
      "get_goal",
      "create_goal",
      "update_goal",
      "rsi_loop_state",
      "rsi_record_experiment",
      "rsi_update_loop",
      "rsi_cloud"
    ]
  },
  {
    pluginId: CORE_PLUGIN_IDS.cloudCommerce,
    name: "oa-cloud-commerce",
    dirName: "oa-cloud-commerce",
    version: "1.0.0",
    description: "Cloud control plane and policy tools.",
    defaultEnabled: true,
    startupEstimatedTokens: 48,
    toolNames: [
      "openagents_cloud",
      ...(typeof __PSIONIC_FEATURE_DELEGATES__ === "undefined" || __PSIONIC_FEATURE_DELEGATES__
        ? ["get_delegation_policy", "update_delegation_policy"]
        : []),
      ...(typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || __PSIONIC_FEATURE_WALLET__
        ? [
            "wallet_balance",
            "wallet_receive",
            "wallet_send",
            "wallet_history",
            "wallet_claim_deposits"
          ]
        : [])
    ]
  },
  {
    pluginId: CORE_PLUGIN_IDS.earn,
    name: "oa-earn",
    dirName: "oa-earn",
    version: "1.0.0",
    description: "Zero-cost Gemini Helium Earn Mode concierge, trace valuation, and 5-lane seller guide.",
    defaultEnabled: true,
    startupEstimatedTokens: 0,
    toolNames: []
  }
]

const BUNDLED_CORE_PLUGIN_ID_SET: ReadonlySet<string> = new Set<string>(
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS.map((s) => s.pluginId)
)

const EXACT_TOOL_TO_PLUGIN = new Map<string, AnyFirstPartyPluginId>()
for (const spec of BUNDLED_CORE_PLUGIN_MANIFEST_SPECS) {
  for (const toolName of spec.toolNames) {
    EXACT_TOOL_TO_PLUGIN.set(toolName, spec.pluginId)
  }
}

EXACT_TOOL_TO_PLUGIN.set("generate_image", DOMAIN_FIRST_PARTY_PLUGIN_IDS.imageGen)
EXACT_TOOL_TO_PLUGIN.set("notebook_read", DOMAIN_FIRST_PARTY_PLUGIN_IDS.notebooks)
EXACT_TOOL_TO_PLUGIN.set("notebook_edit", DOMAIN_FIRST_PARTY_PLUGIN_IDS.notebooks)
EXACT_TOOL_TO_PLUGIN.set("read_pdf", DOMAIN_FIRST_PARTY_PLUGIN_IDS.pdf)
EXACT_TOOL_TO_PLUGIN.set("cron_create", DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler)
EXACT_TOOL_TO_PLUGIN.set("cron_list", DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler)
EXACT_TOOL_TO_PLUGIN.set("cron_delete", DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler)
EXACT_TOOL_TO_PLUGIN.set("sleep", DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler)
EXACT_TOOL_TO_PLUGIN.set("container_logs", DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers)
EXACT_TOOL_TO_PLUGIN.set("read_image", DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers)
EXACT_TOOL_TO_PLUGIN.set("vnc_screenshot", DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers)
EXACT_TOOL_TO_PLUGIN.set("vnc_action", DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers)
EXACT_TOOL_TO_PLUGIN.set("daytoday_status", DOMAIN_FIRST_PARTY_PLUGIN_IDS.daytodayDev)
EXACT_TOOL_TO_PLUGIN.set("daytoday_set_profile", DOMAIN_FIRST_PARTY_PLUGIN_IDS.daytodayDev)
EXACT_TOOL_TO_PLUGIN.set("issue_plan_dag", DOMAIN_FIRST_PARTY_PLUGIN_IDS.issueCloser)
EXACT_TOOL_TO_PLUGIN.set("issue_verify_closure_gate", DOMAIN_FIRST_PARTY_PLUGIN_IDS.issueCloser)
EXACT_TOOL_TO_PLUGIN.set("forensics_scan_transcript", DOMAIN_FIRST_PARTY_PLUGIN_IDS.chatForensics)
EXACT_TOOL_TO_PLUGIN.set("forensics_diff_doc_vs_code", DOMAIN_FIRST_PARTY_PLUGIN_IDS.chatForensics)
EXACT_TOOL_TO_PLUGIN.set("fleet_tpu_probe", DOMAIN_FIRST_PARTY_PLUGIN_IDS.fleetOps)
EXACT_TOOL_TO_PLUGIN.set("fleet_mira_exec", DOMAIN_FIRST_PARTY_PLUGIN_IDS.fleetOps)
EXACT_TOOL_TO_PLUGIN.set("fleet_gcs_ls", DOMAIN_FIRST_PARTY_PLUGIN_IDS.fleetOps)

export function isBundledCorePluginId(pluginId: string): pluginId is BundledCorePluginId {
  return BUNDLED_CORE_PLUGIN_ID_SET.has(pluginId.trim().toLowerCase())
}

/**
 * Maps a built-in or namespaced tool name to its owning first-party `psionic/*` plugin ID,
 * or returns `undefined` for third-party / user custom tools.
 */
export function getToolOwnerPluginId(toolName: string): AnyFirstPartyPluginId | undefined {
  const clean = toolName.trim().toLowerCase()
  const exact = EXACT_TOOL_TO_PLUGIN.get(clean)
  if (exact) return exact
  if (clean.startsWith("memory_") || clean.startsWith("verified_memory_")) {
    return CORE_PLUGIN_IDS.memory
  }
  if (clean.startsWith("github_")) {
    return CORE_PLUGIN_IDS.web
  }
  if (clean.startsWith("mcp__")) {
    return CORE_PLUGIN_IDS.mcp
  }
  if (clean.startsWith("rsi_")) {
    return CORE_PLUGIN_IDS.goalsRsi
  }
  if (clean.startsWith("sovereign_")) {
    return DOMAIN_FIRST_PARTY_PLUGIN_IDS.sovereign
  }
  if (
    (typeof __PSIONIC_FEATURE_TRACE_SELLER__ === "undefined" || __PSIONIC_FEATURE_TRACE_SELLER__) &&
    (clean.startsWith("dave_") ||
      clean.startsWith("trace_seller") ||
      clean.startsWith("spark_wallet_"))
  ) {
    return DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller
  }
  if (
    (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || __PSIONIC_FEATURE_WALLET__) &&
    clean.startsWith("wallet_")
  ) {
    return CORE_PLUGIN_IDS.cloudCommerce
  }
  return undefined
}

function matchesSelector(selector: string, pluginId: string): boolean {
  const clean = selector.trim().toLowerCase()
  const target = pluginId.trim().toLowerCase()
  if (!clean || !target) return false
  if (clean === "*") return true
  if (clean.endsWith("/*")) return target.startsWith(clean.slice(0, -1))
  return clean === target
}

export interface CorePluginEnablementConfig {
  readonly enabledPlugins?: ReadonlyArray<string> | Readonly<Record<string, boolean>> | undefined
  readonly disabledPlugins?: ReadonlyArray<string> | undefined
  readonly disableAllDefaults?: boolean | undefined
  readonly bareModel?: boolean | undefined
  readonly includeDomainDefaults?: boolean | undefined
}

/**
 * Resolves the active `psionic/*` plugin ID set from settings/flags when running outside
 * a full `reconcilePlugins` ledger (e.g. `DesktopPluginRuntime`, `oaWorkerHarnessPlugin`,
 * `WebCloudSandbox`, or `--bare` CLI sessions).
 */
export function resolveActiveCorePluginIds(
  config: CorePluginEnablementConfig = {}
): ReadonlySet<string> {
  if (config.bareModel === true) {
    return new Set<string>()
  }
  const enabledPatterns: Array<string> = []
  const disabledPatterns: Array<string> = []

  if (Array.isArray(config.enabledPlugins)) {
    for (const item of config.enabledPlugins) {
      if (typeof item === "string" && item.trim().length > 0) {
        enabledPatterns.push(item.trim().toLowerCase())
      }
    }
  } else if (config.enabledPlugins && typeof config.enabledPlugins === "object") {
    for (const [k, v] of Object.entries(config.enabledPlugins)) {
      if (v === true) enabledPatterns.push(k.trim().toLowerCase())
      else if (v === false) disabledPatterns.push(k.trim().toLowerCase())
    }
  }

  for (const item of config.disabledPlugins ?? []) {
    if (typeof item === "string" && item.trim().length > 0) {
      disabledPatterns.push(item.trim().toLowerCase())
    }
  }

  const active = new Set<string>()
  const allCandidates: Array<{ readonly pluginId: string; readonly defaultEnabled: boolean }> = [
    ...BUNDLED_CORE_PLUGIN_MANIFEST_SPECS.map((s) => ({
      pluginId: s.pluginId,
      defaultEnabled: s.defaultEnabled
    })),
    ...Object.values(DOMAIN_FIRST_PARTY_PLUGIN_IDS).map((pluginId) => ({
      pluginId,
      defaultEnabled: config.includeDomainDefaults === true
    }))
  ]

  for (const cand of allCandidates) {
    const isDisabled = disabledPatterns.some((pat) => matchesSelector(pat, cand.pluginId))
    if (isDisabled) continue
    const isEnabled = enabledPatterns.some((pat) => matchesSelector(pat, cand.pluginId))
    if (isEnabled || (cand.defaultEnabled && config.disableAllDefaults !== true)) {
      active.add(cand.pluginId)
    }
  }

  return active
}

export function isBuiltInToolAllowedByPlugins(
  toolName: string,
  activePluginIds: ReadonlySet<string>,
  options?: {
    readonly allowUnownedTools?: boolean | undefined
  }
): boolean {
  const owner = getToolOwnerPluginId(toolName)
  if (!owner) {
    return options?.allowUnownedTools !== false
  }
  return activePluginIds.has(owner)
}

/**
 * Irreducible host-kernel slash commands & aliases that remain permanently reachable
 * even when 100% of plugins are disabled (`Bare Model Mode`, `ZC-05` `#14972`).
 */
export const IRREDUCIBLE_KERNEL_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  "plugins",
  "plugin",
  "exit",
  "quit",
  "q"
])

export function isIrreducibleKernelSlashCommand(commandName: string): boolean {
  const clean = commandName.trim().replace(/^\/+/, "").toLowerCase()
  return IRREDUCIBLE_KERNEL_SLASH_COMMANDS.has(clean)
}

export const CORE_PLUGIN_SLASH_COMMAND_MAP: Readonly<Record<string, AnyFirstPartyPluginId>> = {
  // psionic/core-persona
  "output-style": CORE_PLUGIN_IDS.persona,

  // psionic/core-environment
  status: CORE_PLUGIN_IDS.environment,
  context: CORE_PLUGIN_IDS.environment,

  // psionic/core-project-instructions
  init: CORE_PLUGIN_IDS.projectInstructions,
  trust: CORE_PLUGIN_IDS.projectInstructions,

  // psionic/core-filesystem
  files: CORE_PLUGIN_IDS.filesystem,
  diff: CORE_PLUGIN_IDS.filesystem,
  "add-dir": CORE_PLUGIN_IDS.filesystem,

  // psionic/core-search
  find: CORE_PLUGIN_IDS.search,
  search: CORE_PLUGIN_IDS.search,

  // psionic/core-shell
  "terminal-setup": CORE_PLUGIN_IDS.shell,

  // psionic/core-subagents
  agents: CORE_PLUGIN_IDS.subagents,
  team: CORE_PLUGIN_IDS.subagents,
  coordinator: CORE_PLUGIN_IDS.subagents,
  claude: CORE_PLUGIN_IDS.subagents,
  agy: CORE_PLUGIN_IDS.subagents,
  antigravity: CORE_PLUGIN_IDS.subagents,
  delegate: CORE_PLUGIN_IDS.subagents,

  // psionic/core-tasks-workflows
  todos: CORE_PLUGIN_IDS.tasksWorkflows,
  todo: CORE_PLUGIN_IDS.tasksWorkflows,
  tasks: CORE_PLUGIN_IDS.tasksWorkflows,
  bashes: CORE_PLUGIN_IDS.tasksWorkflows,
  workflows: CORE_PLUGIN_IDS.tasksWorkflows,

  // psionic/core-coding-harness
  plan: CORE_PLUGIN_IDS.codingHarness,
  mode: CORE_PLUGIN_IDS.codingHarness,
  permissions: CORE_PLUGIN_IDS.codingHarness,
  "permissions-mode": CORE_PLUGIN_IDS.codingHarness,
  perm: CORE_PLUGIN_IDS.codingHarness,
  permission: CORE_PLUGIN_IDS.codingHarness,
  bypass: CORE_PLUGIN_IDS.codingHarness,
  checkpoint: CORE_PLUGIN_IDS.codingHarness,
  checkpoints: CORE_PLUGIN_IDS.codingHarness,
  rewind: CORE_PLUGIN_IDS.codingHarness,
  undo: CORE_PLUGIN_IDS.codingHarness,
  compact: CORE_PLUGIN_IDS.codingHarness,
  notes: CORE_PLUGIN_IDS.codingHarness,
  ask: CORE_PLUGIN_IDS.codingHarness,

  // psionic/core-system-one
  decision: CORE_PLUGIN_IDS.systemOne,
  module: CORE_PLUGIN_IDS.systemOne,
  modules: CORE_PLUGIN_IDS.systemOne,

  // psionic/core-memory
  memory: CORE_PLUGIN_IDS.memory,
  remember: CORE_PLUGIN_IDS.memory,

  // psionic/core-skills (plus all 7 bundled slash skills)
  skills: CORE_PLUGIN_IDS.skills,
  verify: CORE_PLUGIN_IDS.skills,
  simplify: CORE_PLUGIN_IDS.skills,
  debug: CORE_PLUGIN_IDS.skills,
  batch: CORE_PLUGIN_IDS.skills,
  loop: CORE_PLUGIN_IDS.skills,
  "skill-creator": CORE_PLUGIN_IDS.skills,
  "skill-installer": CORE_PLUGIN_IDS.skills,

  // psionic/core-batch-router
  codemode: CORE_PLUGIN_IDS.batchRouter,
  tools: CORE_PLUGIN_IDS.batchRouter,

  // psionic/core-mcp
  mcp: CORE_PLUGIN_IDS.mcp,
  surface: CORE_PLUGIN_IDS.mcp,

  // psionic/core-hooks-rules
  hooks: CORE_PLUGIN_IDS.hooksRules,

  // psionic/core-session-commands
  help: CORE_PLUGIN_IDS.sessionCommands,
  "?": CORE_PLUGIN_IDS.sessionCommands,
  shortcuts: CORE_PLUGIN_IDS.sessionCommands,
  clear: CORE_PLUGIN_IDS.sessionCommands,
  new: CORE_PLUGIN_IDS.sessionCommands,
  reset: CORE_PLUGIN_IDS.sessionCommands,
  model: CORE_PLUGIN_IDS.sessionCommands,
  models: CORE_PLUGIN_IDS.sessionCommands,
  agent: CORE_PLUGIN_IDS.sessionCommands,
  profile: CORE_PLUGIN_IDS.sessionCommands,
  analysis: CORE_PLUGIN_IDS.sessionCommands,
  "upgrade-model": CORE_PLUGIN_IDS.sessionCommands,
  "model-upgrade": CORE_PLUGIN_IDS.sessionCommands,
  effort: CORE_PLUGIN_IDS.sessionCommands,
  resume: CORE_PLUGIN_IDS.sessionCommands,
  sessions: CORE_PLUGIN_IDS.sessionCommands,
  fork: CORE_PLUGIN_IDS.sessionCommands,
  rename: CORE_PLUGIN_IDS.sessionCommands,
  export: CORE_PLUGIN_IDS.sessionCommands,
  log: CORE_PLUGIN_IDS.sessionCommands,
  transcript: CORE_PLUGIN_IDS.sessionCommands,
  copy: CORE_PLUGIN_IDS.sessionCommands,
  btw: CORE_PLUGIN_IDS.sessionCommands,
  side: CORE_PLUGIN_IDS.sessionCommands,
  continue: CORE_PLUGIN_IDS.sessionCommands,
  theme: CORE_PLUGIN_IDS.sessionCommands,
  config: CORE_PLUGIN_IDS.sessionCommands,
  settings: CORE_PLUGIN_IDS.sessionCommands,
  tui: CORE_PLUGIN_IDS.sessionCommands,
  color: CORE_PLUGIN_IDS.sessionCommands,
  keybindings: CORE_PLUGIN_IDS.sessionCommands,
  keys: CORE_PLUGIN_IDS.sessionCommands,
  usage: CORE_PLUGIN_IDS.sessionCommands,
  cost: CORE_PLUGIN_IDS.sessionCommands,
  stats: CORE_PLUGIN_IDS.sessionCommands,
  doctor: CORE_PLUGIN_IDS.sessionCommands,
  version: CORE_PLUGIN_IDS.sessionCommands,
  "release-notes": CORE_PLUGIN_IDS.sessionCommands,
  "whats-new": CORE_PLUGIN_IDS.sessionCommands,
  changelog: CORE_PLUGIN_IDS.sessionCommands,
  feedback: CORE_PLUGIN_IDS.sessionCommands,
  bug: CORE_PLUGIN_IDS.sessionCommands,
  voice: CORE_PLUGIN_IDS.sessionCommands,
  "plugin-studio": CORE_PLUGIN_IDS.sessionCommands,
  "history-search": CORE_PLUGIN_IDS.sessionCommands,

  // psionic/oa-goals-rsi
  goal: CORE_PLUGIN_IDS.goalsRsi,
  persistent: CORE_PLUGIN_IDS.goalsRsi,
  rsi: CORE_PLUGIN_IDS.goalsRsi,

  // psionic/oa-cloud-commerce
  provider: CORE_PLUGIN_IDS.cloudCommerce,
  providers: CORE_PLUGIN_IDS.cloudCommerce,
  login: CORE_PLUGIN_IDS.cloudCommerce,
  logout: CORE_PLUGIN_IDS.cloudCommerce,
  whoami: CORE_PLUGIN_IDS.cloudCommerce,
  credits: CORE_PLUGIN_IDS.cloudCommerce,
  claim: CORE_PLUGIN_IDS.cloudCommerce,
  "remote-control": CORE_PLUGIN_IDS.cloudCommerce,
  delegation: CORE_PLUGIN_IDS.cloudCommerce,
  wallet: CORE_PLUGIN_IDS.cloudCommerce,
  infer: CORE_PLUGIN_IDS.cloudCommerce,
  exec: CORE_PLUGIN_IDS.cloudCommerce,
  docs: CORE_PLUGIN_IDS.cloudCommerce,
  email: CORE_PLUGIN_IDS.cloudCommerce,
  slack: CORE_PLUGIN_IDS.cloudCommerce,
  consult: CORE_PLUGIN_IDS.cloudCommerce,

  // psionic/oa-scheduler
  cron: DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler,

  // psionic/oa-containers
  bench: DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers,
  tbench: DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers,
  tb: DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers,
  "terminal-bench": DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers,

  // psionic/oa-sovereign
  sovereign: DOMAIN_FIRST_PARTY_PLUGIN_IDS.sovereign,
  "spawn-agent": DOMAIN_FIRST_PARTY_PLUGIN_IDS.sovereign,
  "consult-trio": DOMAIN_FIRST_PARTY_PLUGIN_IDS.sovereign,

  // psionic/oa-daytoday-dev suite
  daytoday: DOMAIN_FIRST_PARTY_PLUGIN_IDS.daytodayDev,
  "issue-closer": DOMAIN_FIRST_PARTY_PLUGIN_IDS.issueCloser,
  forensics: DOMAIN_FIRST_PARTY_PLUGIN_IDS.chatForensics,
  handoff: DOMAIN_FIRST_PARTY_PLUGIN_IDS.chatForensics,
  "re-audit": DOMAIN_FIRST_PARTY_PLUGIN_IDS.chatForensics,
  fleet: DOMAIN_FIRST_PARTY_PLUGIN_IDS.fleetOps,
  "tpu-status": DOMAIN_FIRST_PARTY_PLUGIN_IDS.fleetOps,
  mira: DOMAIN_FIRST_PARTY_PLUGIN_IDS.fleetOps,

  // psionic/oa-earn
  ...(typeof __PSIONIC_FEATURE_EARN__ === "undefined" || __PSIONIC_FEATURE_EARN__
    ? {
        earn: CORE_PLUGIN_IDS.earn
      }
    : {}),

  // psionic/oa-trace-seller
  ...(typeof __PSIONIC_FEATURE_TRACE_SELLER__ === "undefined" || __PSIONIC_FEATURE_TRACE_SELLER__
    ? {
        dave: DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller,
        broker: DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller,
        "sell-traces": DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller,
        "trace-seller": DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller
      }
    : {})
}

export function getSlashCommandOwnerPluginId(
  commandName: string
): AnyFirstPartyPluginId | undefined {
  const clean = commandName.trim().replace(/^\/+/, "").toLowerCase()
  if (!clean || IRREDUCIBLE_KERNEL_SLASH_COMMANDS.has(clean)) {
    return undefined
  }
  return CORE_PLUGIN_SLASH_COMMAND_MAP[clean]
}

export function isSlashCommandAllowedByPlugins(
  commandName: string,
  activePluginIds: ReadonlySet<string>,
  options?: {
    readonly allowUnownedCommands?: boolean | undefined
  }
): boolean {
  if (isIrreducibleKernelSlashCommand(commandName)) {
    return true
  }
  const owner = getSlashCommandOwnerPluginId(commandName)
  if (!owner) {
    return options?.allowUnownedCommands !== false && activePluginIds.size > 0
  }
  return activePluginIds.has(owner)
}
