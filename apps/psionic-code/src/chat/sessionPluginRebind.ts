/**
 * Atomic Mid-Session Plugin Rebind & Prefix Epoch Helpers (`ZC-02`, `#14969`).
 *
 * Extracted from `session.ts` to keep `session.ts` strictly below its `TC-01` LOC ceiling
 * while closing all 4 mid-session plugin reload bugs:
 *   1. Epoch-aware `turn0SentSystemPrompt` invalidation on plugin surface mutation
 *   2. Atomic `CommandRegistry` + skills + custom-commands + custom-agents + tools rebuild
 *   3. `epochPinnedSurfaceCache` + `contextDeltaTracker` reset and `sessionEpoch` bump
 *   4. Re-pinning of `(turn0SentSystemPrompt, turn0SentInlineTools)` on the next turn
 */
import path from "node:path"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import { discoverCustomAgentProfiles, type CustomAgentProfile } from "../agents/customProfiles.ts"
import type { HookRunner } from "../hooks/index.ts"
import type { McpManager } from "../mcp/client.ts"
import {
  CORE_PLUGIN_IDS,
  filterWorkspaceToolsByPluginSnapshot,
  type SessionActivePluginSnapshot
} from "../plugins/corePluginContributors.ts"
import { extractPluginMcpRegistrations } from "../plugins/mcpLoader.ts"
import type { ReconciledPluginEntry } from "../plugins/reconciler.ts"
import { loadHostTrustLedger } from "../plugins/trustStore.ts"
import {
  discoverCustomSlashCommands,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import { CommandRegistry, type CommandModalDispatcher } from "./commandRegistry.ts"
import {
  assembleSessionTools,
  buildInteractiveAndMcpTools,
  buildSessionSkillTool,
  executeForkedSkillInputForSession
} from "./toolSurfaceAssembler.ts"
import type { AskUserQuestionHandler } from "../tools/askUserQuestionTool.ts"
import type { SessionLspBridge } from "../tools/lspTools.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import type { PermissionRule } from "./permissions.ts"
import type { InvokedSkillSource } from "../skills/discovery.ts"
import { NestedInstructionTracker, type DiscoveredInstructionFile } from "./instructions.ts"
import type { ChatMessage } from "./provider.ts"

export interface SessionPluginRebindCallbacks {
  readonly cwd: string
  readonly homeDir: string | undefined
  readonly workspaceTrusted: boolean
  readonly skipPluginsOrBare: boolean
  readonly managedAgentDirs: ReadonlyArray<string> | undefined
  readonly cliAgentDirs: ReadonlyArray<string> | undefined
  readonly cliAgentProfiles: ReadonlyArray<CustomAgentProfile> | undefined
  readonly hookRunner: HookRunner | undefined
  readonly mcpManager: McpManager | undefined
  readonly resetPluginSubsystems: () => void
  readonly setCustomCommands: (cmds: ReadonlyArray<DiscoveredCustomCommand>) => void
  readonly setCustomAgentProfiles: (profiles: ReadonlyArray<CustomAgentProfile>) => void
  readonly reloadSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly getAllDiscoveredSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly getActivePluginSnapshot?: (() => SessionActivePluginSnapshot) | undefined
  readonly getPrevModalHandlers?: (() => ReadonlyMap<string, CommandModalDispatcher>) | undefined
  readonly setCommandRegistry: (registry: CommandRegistry) => void
  readonly rebuildTools: () => void
  readonly invalidateFrozenPrefixAndBumpEpoch: () => void
}

export function computePluginExcludedBuiltins(
  homeDir: string | undefined,
  skipPlugins: boolean
): ReadonlySet<string> | undefined {
  if (
    typeof __PSIONIC_FEATURE_TRACE_SELLER__ === "undefined" ||
    !__PSIONIC_FEATURE_TRACE_SELLER__
  ) {
    return undefined
  }
  if (skipPlugins) return undefined
  try {
    const ledger = loadHostTrustLedger({ homeDir })
    const tsDisabled =
      ledger.scopedRules.admin.disabled.includes("psionic/oa-trace-seller") ||
      ledger.scopedRules.user.disabled.includes("psionic/oa-trace-seller") ||
      ledger.scopedRules.profile.disabled.includes("psionic/oa-trace-seller") ||
      (ledger.disableAllDefaults === true &&
        !ledger.scopedRules.user.enabled.includes("psionic/oa-trace-seller") &&
        !ledger.scopedRules.admin.enabled.includes("psionic/oa-trace-seller"))
    return tsDisabled
      ? new Set(traceSellerCapabilities.getBuiltinSlashCommands().map((c) => c.name))
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Atomically rebinds `ChatSession` hooks, MCP servers, slash commands, skills, agents,
 * assembled tools, and frozen Turn-0 prefix cache when plugins are enabled/disabled mid-session.
 */
export function applyLiveSessionPluginRebind(
  entries: ReadonlyArray<ReconciledPluginEntry>,
  cb: SessionPluginRebindCallbacks
): void {
  cb.resetPluginSubsystems()
  if (cb.hookRunner) {
    cb.hookRunner.setAdmittedPlugins(entries)
  }
  if (cb.mcpManager && typeof cb.mcpManager.syncPluginMcpServers === "function") {
    cb.mcpManager.syncPluginMcpServers(extractPluginMcpRegistrations(entries))
  }
  const nextCustomCommands = cb.skipPluginsOrBare
    ? []
    : discoverCustomSlashCommands(cb.cwd, {
        homeDir: cb.homeDir
      })
  cb.setCustomCommands(nextCustomCommands)

  if (!cb.skipPluginsOrBare) {
    const nextProfiles = discoverCustomAgentProfiles(cb.cwd, {
      homeDir: cb.homeDir,
      trustedWorkspace: cb.workspaceTrusted,
      managedAgentDirs: cb.managedAgentDirs,
      cliAgentDirs: cb.cliAgentDirs,
      cliProfiles: cb.cliAgentProfiles
    })
    cb.setCustomAgentProfiles(nextProfiles)
  }

  cb.reloadSkills()
  cb.setCommandRegistry(
    new CommandRegistry({
      excludedBuiltins: computePluginExcludedBuiltins(cb.homeDir, cb.skipPluginsOrBare),
      activePluginSnapshot: cb.getActivePluginSnapshot?.(),
      customCommands: nextCustomCommands,
      skills: cb.getAllDiscoveredSkills(),
      modalHandlers: cb.getPrevModalHandlers?.()
    })
  )
  cb.rebuildTools()
  cb.invalidateFrozenPrefixAndBumpEpoch()
}

export function rebuildSessionToolsWithPlugins(input: {
  readonly depth: number
  readonly pluginState: SessionActivePluginSnapshot
  readonly preserveCallerExplicitTools: ReadonlySet<string> | undefined
  readonly baseTools: ReadonlyArray<WorkspaceTool>
  readonly staticExtraBuiltins: ReadonlyArray<WorkspaceTool>
  readonly allowAutoSkillTool: boolean
  readonly getAllDiscoveredSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly workspaceTrusted: () => boolean
  readonly hooks: Parameters<typeof buildSessionSkillTool>[0]["hooks"]
  readonly getPermissionRules: () => ReadonlyArray<PermissionRule>
  readonly onSkillInvoked: (
    skill: DiscoveredSkillEntry,
    body: string,
    source: InvokedSkillSource
  ) => void
  readonly subagentTool: Parameters<typeof executeForkedSkillInputForSession>[0]
  readonly askUserQuestionHandler: AskUserQuestionHandler | undefined
  readonly allowAutoLspTool: boolean
  readonly skipLsp: boolean
  readonly lspBridge: SessionLspBridge
  readonly mcpManager: McpManager | undefined
  readonly toolsFilter: ReadonlyArray<string> | undefined
  readonly activeProfile: CustomAgentProfile | undefined
  readonly getBlanketDeniedToolNames: (tools: ReadonlyArray<WorkspaceTool>) => ReadonlySet<string>
  readonly hookRunner: HookRunner
}): {
  readonly allAssembledTools: ReadonlyArray<WorkspaceTool>
  readonly tools: ReadonlyArray<WorkspaceTool>
} {
  const activeBase = filterWorkspaceToolsByPluginSnapshot(input.baseTools, input.pluginState, {
    preserveCallerExplicitTools: input.preserveCallerExplicitTools
  })
  const activeExtras = filterWorkspaceToolsByPluginSnapshot(
    input.staticExtraBuiltins,
    input.pluginState
  )
  input.hookRunner.setAgentTools(activeBase)
  const rawSkillTool = input.pluginState.isPluginEnabled(CORE_PLUGIN_IDS.skills)
    ? buildSessionSkillTool({
        allowAutoSkillTool: input.allowAutoSkillTool,
        getSkills: input.getAllDiscoveredSkills,
        trustedWorkspace: input.workspaceTrusted,
        hooks: input.hooks,
        getPermissionRules: input.getPermissionRules,
        onSkillInvoked: input.onSkillInvoked,
        executeForkedSkill: (forkIn) =>
          executeForkedSkillInputForSession(input.subagentTool, forkIn)
      })
    : undefined
  const interactiveAndMcp = filterWorkspaceToolsByPluginSnapshot(
    buildInteractiveAndMcpTools({
      depth: input.depth,
      baseTools: activeBase,
      staticExtraBuiltins: activeExtras,
      askUserQuestionHandler: input.askUserQuestionHandler,
      allowAutoLspTool: input.allowAutoLspTool,
      skipLsp: input.skipLsp,
      lspBridge: input.lspBridge,
      mcpManager: input.mcpManager
    }),
    input.pluginState
  )
  return assembleSessionTools({
    baseTools: activeBase,
    staticExtraBuiltins: activeExtras,
    interactiveAndMcp,
    skillTool: rawSkillTool,
    toolsFilter: input.toolsFilter,
    activeProfile: input.activeProfile,
    getBlanketDeniedToolNames: input.getBlanketDeniedToolNames
  })
}

export function rebuildSessionNestedInstructionTracker(input: {
  readonly cwd: string
  readonly skipInstructions: boolean
  readonly shouldLoadInitialWorkspaceInstructions: boolean
  readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  readonly prevTracker: NestedInstructionTracker
  readonly survivingHistory: ReadonlyArray<ChatMessage>
}): NestedInstructionTracker {
  const {
    cwd,
    skipInstructions,
    shouldLoadInitialWorkspaceInstructions,
    workspaceInstructions,
    prevTracker,
    survivingHistory
  } = input
  const prevInstructions = prevTracker.getDiscoveredNestedInstructions()
  const prevGotchas = prevTracker.getDiscoveredNestedGotchas()

  const survivingInstructionPaths: Array<string> = [...workspaceInstructions.map((f) => f.filePath)]
  const survivingGotchaPaths: Array<string> = []
  if (survivingHistory.length > 0 && !skipInstructions) {
    for (const inst of prevInstructions) {
      const needle = inst.content.trim()
      if (
        needle.length > 0 &&
        survivingHistory.some((m) => m.role === "tool" && m.content.includes(needle))
      ) {
        survivingInstructionPaths.push(inst.filePath)
      }
    }
    for (const gotcha of prevGotchas) {
      const needle = gotcha.content.trim()
      if (
        needle.length > 0 &&
        survivingHistory.some((m) => m.role === "tool" && m.content.includes(needle))
      ) {
        survivingGotchaPaths.push(gotcha.filePath)
      }
    }
    const nestedInstTagRe = /<nested_workspace_instructions\s+path="([^"]+)">/g
    const nestedGotchaTagRe = /<nested_gotchas\s+path="([^"]+)">/g
    for (const msg of survivingHistory) {
      if (msg.role !== "tool") continue
      let mInst = nestedInstTagRe.exec(msg.content)
      while (mInst !== null) {
        if (mInst[1]) survivingInstructionPaths.push(path.resolve(cwd, mInst[1]))
        mInst = nestedInstTagRe.exec(msg.content)
      }
      let mGotcha = nestedGotchaTagRe.exec(msg.content)
      while (mGotcha !== null) {
        if (mGotcha[1]) survivingGotchaPaths.push(path.resolve(cwd, mGotcha[1]))
        mGotcha = nestedGotchaTagRe.exec(msg.content)
      }
    }
  }

  return new NestedInstructionTracker({
    cwd,
    initialInstructionPaths: survivingInstructionPaths,
    initialGotchaPaths: survivingGotchaPaths,
    disabled: skipInstructions,
    onlyStrictlyBelowCwd: !shouldLoadInitialWorkspaceInstructions
  })
}
