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
import {
  discoverCustomAgentProfiles,
  type CustomAgentProfile
} from "../agents/customProfiles.ts"
import type { HookRunner } from "../hooks/index.ts"
import type { McpManager } from "../mcp/client.ts"
import { extractPluginMcpRegistrations } from "../plugins/mcpLoader.ts"
import type { ReconciledPluginEntry } from "../plugins/reconciler.ts"
import {
  discoverCustomSlashCommands,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import { CommandRegistry } from "./commandRegistry.ts"
import {
  NestedInstructionTracker,
  type DiscoveredInstructionFile
} from "./instructions.ts"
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
  readonly setCommandRegistry: (registry: CommandRegistry) => void
  readonly rebuildTools: () => void
  readonly invalidateFrozenPrefixAndBumpEpoch: () => void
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
      customCommands: nextCustomCommands,
      skills: cb.getAllDiscoveredSkills()
    })
  )
  cb.rebuildTools()
  cb.invalidateFrozenPrefixAndBumpEpoch()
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

  const survivingInstructionPaths: Array<string> = [
    ...workspaceInstructions.map((f) => f.filePath)
  ]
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
