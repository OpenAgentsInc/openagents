/**
 * Canonical First-Party Toggleable Core Plugin Catalog (`ZC-03` `#14970`, `ZC-04` `#14971`, `ZC-05` `#14972`).
 *
 * Single source of truth across `apps/psionic-code`, `@openagentsinc/agent`, `@openagentsinc/ui`,
 * `apps/desktop`, and `apps/web` mapping every built-in tool, slash command, and prompt contributor
 * to its owning `psionic/*` first-party plugin.
 */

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
  cloudCommerce: "psionic/oa-cloud-commerce"
} as const

export type BundledCorePluginId = (typeof CORE_PLUGIN_IDS)[keyof typeof CORE_PLUGIN_IDS]

export const DOMAIN_FIRST_PARTY_PLUGIN_IDS = {
  imageGen: "psionic/oa-image-gen",
  notebooks: "psionic/oa-notebooks",
  pdf: "psionic/oa-pdf",
  scheduler: "psionic/oa-scheduler",
  containers: "psionic/oa-containers",
  sovereign: "psionic/oa-sovereign",
  traceSeller: "psionic/oa-trace-seller"
} as const

export type DomainFirstPartyPluginId =
  (typeof DOMAIN_FIRST_PARTY_PLUGIN_IDS)[keyof typeof DOMAIN_FIRST_PARTY_PLUGIN_IDS]

export type AnyFirstPartyPluginId = BundledCorePluginId | DomainFirstPartyPluginId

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
    toolNames: ["bash", "shell", "env_info"]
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
    description: "Cloud control plane, delegation policy, wallet, and trace commerce tools.",
    defaultEnabled: true,
    startupEstimatedTokens: 48,
    toolNames: [
      "openagents_cloud",
      "get_delegation_policy",
      "update_delegation_policy",
      "wallet_balance",
      "wallet_receive",
      "wallet_send",
      "wallet_history",
      "wallet_claim_deposits"
    ]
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
    clean.startsWith("dave_") ||
    clean.startsWith("trace_seller") ||
    clean.startsWith("spark_wallet_")
  ) {
    return DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller
  }
  if (clean.startsWith("wallet_")) {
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
