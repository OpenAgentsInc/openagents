/**
 * Tier-3 `first-party-effect` Core Plugin Tool Contributors (`ZC-03`, `#14970`).
 *
 * Maps every built-in `ChatSession` tool (`read`, `write`, `edit`, `bash`, `glob`, `grep`,
 * `list`, `env_info`, `todowrite`, `todoread`, `task_*`, `agent`, `team_*`, `send_message`,
 * `list_agents`, `enter_worktree`, `exit_worktree`, `workflow`, `synthetic_output`, `config`,
 * `ask_user_question`, `lsp`, `skill`, `skill_list`, `execute_batch`, `get_dynamic_tools`,
 * `call_dynamic_tool`, `search_capabilities`, `select_tools`, `unload_tools`, `use_capability`,
 * `webfetch`, `websearch`, `list_mcp_resources`, `read_mcp_resource`, `get_goal`, `create_goal`,
 * `update_goal`, `rsi_*`, `openagents_cloud`, `delegation_policy`, `trace_seller`, `wallet_*`,
 * and `containerExtraSlots`) to its owning `psionic/*` plugin with zero VM/IPC overhead.
 */
import {
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS,
  CORE_PLUGIN_IDS,
  CORE_PLUGIN_SLASH_COMMAND_MAP,
  DOMAIN_FIRST_PARTY_PLUGIN_IDS,
  IRREDUCIBLE_KERNEL_SLASH_COMMANDS,
  getSlashCommandOwnerPluginId,
  getToolOwnerPluginId,
  isBuiltInToolAllowedByPlugins,
  isBundledCorePluginId,
  isIrreducibleKernelSlashCommand,
  isSlashCommandAllowedByPlugins,
  resolveActiveCorePluginIds,
  type AnyFirstPartyPluginId,
  type BundledCorePluginId
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import type { ResolvedPluginSnapshot } from "./manifest.ts"
import { matchesPluginSelector } from "./namespaceResolver.ts"
import type { ReconciledPluginCatalog } from "./reconciler.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export {
  CORE_PLUGIN_IDS,
  CORE_PLUGIN_SLASH_COMMAND_MAP,
  DOMAIN_FIRST_PARTY_PLUGIN_IDS,
  IRREDUCIBLE_KERNEL_SLASH_COMMANDS,
  getSlashCommandOwnerPluginId,
  getToolOwnerPluginId,
  isBuiltInToolAllowedByPlugins,
  isBundledCorePluginId,
  isIrreducibleKernelSlashCommand,
  isSlashCommandAllowedByPlugins,
  type AnyFirstPartyPluginId,
  type BundledCorePluginId
}

export interface FirstPartySessionPluginContributor {
  readonly pluginId: BundledCorePluginId
  readonly defaultEnabled: boolean
  readonly ownedTools: ReadonlyArray<string>
  readonly ownedSlashCommands: ReadonlyArray<string>
}

export const FIRST_PARTY_CORE_TOOL_CONTRIBUTORS: ReadonlyArray<FirstPartySessionPluginContributor> =
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS.map((spec) => ({
    pluginId: spec.pluginId,
    defaultEnabled: spec.defaultEnabled,
    ownedTools: spec.toolNames,
    ownedSlashCommands: Object.entries(CORE_PLUGIN_SLASH_COMMAND_MAP)
      .filter(([, owner]) => owner === spec.pluginId)
      .map(([cmd]) => cmd)
  }))

export interface SessionActivePluginSnapshot {
  /** Active `psionic/*` plugin IDs (plus any admitted external plugin IDs). */
  readonly activePluginIds: ReadonlySet<string>
  /** True when 0 `psionic/*` core/domain plugins and 0 external plugins are active. */
  readonly bareModelMode: boolean
  /** True when at least one non-bundled external plugin is admitted in the session. */
  readonly hasExternalAdmittedPlugin: boolean
  readonly isPluginEnabled: (pluginId: string) => boolean
  readonly isToolAllowed: (toolName: string, opts?: { readonly allowUnowned?: boolean }) => boolean
  readonly isSlashCommandAllowed: (
    commandName: string,
    opts?: { readonly allowUnowned?: boolean }
  ) => boolean
  readonly isContainerToolsAllowed: boolean
  readonly isBatchRouterEnabled: boolean
}

function readSettingsPluginArrays(rawSettings: unknown): {
  readonly enabled: ReadonlyArray<string>
  readonly disabled: ReadonlyArray<string>
} {
  if (!rawSettings || typeof rawSettings !== "object" || Array.isArray(rawSettings)) {
    return { enabled: [], disabled: [] }
  }
  const rec = rawSettings as Record<string, unknown>
  const enabled: Array<string> = []
  const disabled: Array<string> = []

  const rawEnabled = rec["enabledPlugins"]
  if (Array.isArray(rawEnabled)) {
    for (const item of rawEnabled) {
      if (typeof item === "string" && item.trim()) enabled.push(item.trim().toLowerCase())
    }
  } else if (rawEnabled && typeof rawEnabled === "object" && !Array.isArray(rawEnabled)) {
    for (const [k, v] of Object.entries(rawEnabled as Record<string, unknown>)) {
      if (v === true) enabled.push(k.trim().toLowerCase())
      else if (v === false) disabled.push(k.trim().toLowerCase())
    }
  }
  const rawDisabled = rec["disabledPlugins"]
  if (Array.isArray(rawDisabled)) {
    for (const item of rawDisabled) {
      if (typeof item === "string" && item.trim()) disabled.push(item.trim().toLowerCase())
    }
  }
  return { enabled, disabled }
}

/**
 * Computes the authoritative active plugin state for `ChatSession` across:
 *   1. Standard live sessions (`pluginRuntime.getAdmittedSnapshots()` + explicit CLI settings overrides)
 *   2. `--bare` isolated sessions (skips disk `trust-ledger.json`, evaluates `BUNDLED_CORE_PLUGIN_MANIFEST_SPECS` + CLI `--settings` + `bareModel`)
 *   3. Child subagent sessions (`depth > 0`, inheriting `inheritedActivePluginIds` when provided)
 */
export function computeSessionActivePluginSnapshot(input: {
  readonly depth: number
  readonly bareIsolationEnabled: boolean
  readonly bareModel?: boolean | undefined
  readonly inheritedActivePluginIds?: ReadonlySet<string> | undefined
  readonly admittedSnapshots: ReadonlyArray<ResolvedPluginSnapshot>
  readonly reconciledCatalog?: ReconciledPluginCatalog | undefined
  readonly cascadedSettings?: unknown
}): SessionActivePluginSnapshot {
  if (input.bareModel === true) {
    return {
      activePluginIds: new Set<string>(),
      bareModelMode: true,
      hasExternalAdmittedPlugin: false,
      isPluginEnabled: () => false,
      isToolAllowed: (_name, opts) => opts?.allowUnowned === true && getToolOwnerPluginId(_name) === undefined,
      isSlashCommandAllowed: (name) => isIrreducibleKernelSlashCommand(name),
      isContainerToolsAllowed: false,
      isBatchRouterEnabled: false
    }
  }

  const cliSettings = readSettingsPluginArrays(input.cascadedSettings)
  let activeSet: Set<string>
  let hasExternalAdmittedPlugin = false

  if (input.depth > 0) {
    activeSet = input.inheritedActivePluginIds
      ? new Set(input.inheritedActivePluginIds)
      : new Set(
          resolveActiveCorePluginIds({
            enabledPlugins: cliSettings.enabled,
            disabledPlugins: cliSettings.disabled,
            includeDomainDefaults: true
          })
        )
  } else if (input.bareIsolationEnabled) {
    activeSet = new Set(
      resolveActiveCorePluginIds({
        enabledPlugins: cliSettings.enabled,
        disabledPlugins: cliSettings.disabled,
        includeDomainDefaults: true
      })
    )
  } else {
    activeSet = new Set<string>()
    for (const snap of input.admittedSnapshots) {
      activeSet.add(snap.pluginId)
      if (!isBundledCorePluginId(snap.pluginId) && !snap.pluginId.startsWith("psionic/oa-")) {
        hasExternalAdmittedPlugin = true
      } else if (snap.pluginId.startsWith("psionic/oa-") && !isBundledCorePluginId(snap.pluginId)) {
        // Optional TC-05 sandboxed-mod plugin (`oa-pdf`, `oa-notebooks`, etc.) installed & enabled!
        hasExternalAdmittedPlugin = true
      }
    }
    // Apply explicit CLI `--settings` `disabledPlugins` / `enabledPlugins` overrides on top
    if (cliSettings.enabled.length > 0) {
      for (const spec of BUNDLED_CORE_PLUGIN_MANIFEST_SPECS) {
        if (cliSettings.enabled.some((pat) => matchesPluginSelector(pat, spec.pluginId))) {
          activeSet.add(spec.pluginId)
        }
      }
    }
    if (cliSettings.disabled.length > 0) {
      for (const existing of [...activeSet]) {
        if (cliSettings.disabled.some((pat) => matchesPluginSelector(pat, existing))) {
          activeSet.delete(existing)
        }
      }
    }
  }

  // `containerExtraSlots` (`container_logs`, `read_image`, `vnc_*`) attach on bound container sessions
  // unless `psionic/oa-containers` is explicitly disabled in scope rules or all core plugins are off!
  const containersExplicitlyDisabled =
    cliSettings.disabled.some((pat) =>
      matchesPluginSelector(pat, DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers)
    ) ||
    Boolean(
      input.reconciledCatalog?.diagnostics.some(
        (d) =>
          d.code === "DISABLED_BY_SCOPE" &&
          d.pluginId === DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers
      )
    )
  const isContainerToolsAllowed =
    !containersExplicitlyDisabled &&
    (activeSet.has(DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers) ||
      activeSet.has(CORE_PLUGIN_IDS.shell) ||
      activeSet.has(CORE_PLUGIN_IDS.filesystem))

  const traceSellerExplicitlyDisabled =
    cliSettings.disabled.some((pat) =>
      matchesPluginSelector(pat, DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller)
    ) ||
    Boolean(
      input.reconciledCatalog?.diagnostics.some(
        (d) =>
          d.code === "DISABLED_BY_SCOPE" &&
          d.pluginId === DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller
      )
    )
  const isTraceSellerAllowed =
    !traceSellerExplicitlyDisabled &&
    (activeSet.has(DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller) ||
      activeSet.has(CORE_PLUGIN_IDS.cloudCommerce))

  const schedulerExplicitlyDisabled =
    cliSettings.disabled.some((pat) =>
      matchesPluginSelector(pat, DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler)
    ) ||
    Boolean(
      input.reconciledCatalog?.diagnostics.some(
        (d) =>
          d.code === "DISABLED_BY_SCOPE" &&
          d.pluginId === DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler
      )
    )
  const isSchedulerAllowed =
    !schedulerExplicitlyDisabled &&
    (activeSet.has(DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler) ||
      activeSet.has(CORE_PLUGIN_IDS.tasksWorkflows))

  const bareModelMode = activeSet.size === 0
  const isBatchRouterEnabled = activeSet.has(CORE_PLUGIN_IDS.batchRouter)

  return {
    activePluginIds: activeSet,
    bareModelMode,
    hasExternalAdmittedPlugin,
    isPluginEnabled: (pluginId: string) => activeSet.has(pluginId.trim().toLowerCase()),
    isToolAllowed: (toolName: string, opts?: { readonly allowUnowned?: boolean }) => {
      const owner = getToolOwnerPluginId(toolName)
      if (!owner) {
        return opts?.allowUnowned !== false
      }
      if (owner === DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers) {
        return isContainerToolsAllowed
      }
      if (owner === DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller) {
        return isTraceSellerAllowed
      }
      return activeSet.has(owner)
    },
    isSlashCommandAllowed: (commandName: string, opts?: { readonly allowUnowned?: boolean }) => {
      if (isIrreducibleKernelSlashCommand(commandName)) {
        return true
      }
      const owner = getSlashCommandOwnerPluginId(commandName)
      if (!owner) {
        return opts?.allowUnowned !== false && !bareModelMode
      }
      if (owner === DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers) {
        return isContainerToolsAllowed
      }
      if (owner === DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller) {
        return isTraceSellerAllowed
      }
      if (owner === DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler) {
        return isSchedulerAllowed
      }
      return activeSet.has(owner)
    },
    isContainerToolsAllowed,
    isBatchRouterEnabled
  }
}

export function filterWorkspaceToolsByPluginSnapshot(
  tools: ReadonlyArray<WorkspaceTool>,
  pluginState: SessionActivePluginSnapshot,
  options?: {
    readonly preserveCallerExplicitTools?: ReadonlySet<string> | undefined
  }
): ReadonlyArray<WorkspaceTool> {
  return tools.filter((tool) => {
    if (options?.preserveCallerExplicitTools?.has(tool.name)) {
      return !pluginState.bareModelMode
    }
    return pluginState.isToolAllowed(tool.name, { allowUnowned: true })
  })
}
