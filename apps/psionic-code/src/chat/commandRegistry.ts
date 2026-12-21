/**
 * Layer 2 — Unified declarative slash CommandRegistry (`ZC-05`, `#14972`).
 *
 * Host kernel retains ONLY irreducible bootstrap commands (`/plugins`, `/exit`) and the
 * `CommandRegistry` dispatcher; all 76+ feature slash commands and bundled slash skills
 * register programmatically from `plugins/coreCommandContributors.ts` gated by active
 * `psionic/*` plugin enablement.
 */
import { syncPersistenceRuntime } from "@openagentsinc/agent/syncPersistenceLayer.ts"
import * as Effect from "effect/Effect"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { OutputStyleDefinition } from "../outputStyles/loader.ts"
import {
  BUILTIN_COMMANDS,
  TRUST_COMMAND_DESCRIPTOR,
  parseSlashCommand,
  type CommandDescriptor,
  type CommandModalId
} from "../contracts/command.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import type { DoctorReport, RunDoctorChecksOptions } from "../modes/doctorCli.ts"
import { VOICE_COMMAND_DESCRIPTOR } from "../modes/voiceCommands.ts"
import type { ContextBreakdownReport } from "./contextBreakdown.ts"
import type { ContextNotesStore } from "./contextNotes.ts"
import type { FileStateCache, WorkspaceTool } from "../tools/workspaceTools.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import {
  expandCustomCommandPrompt,
  expandSkillPrompt,
  readSkillBody,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import { isPluginStudioWorkflowTrigger } from "../plugins/eval/studio.ts"
import type { SessionAccentColor } from "../tools/configTool.ts"
import type { TaskDagStore } from "../tools/taskDagTools.ts"
import type { ImplicitTeamManager } from "../agents/team.ts"
import type { LegacyMemoryEntry } from "../memory/extraction.ts"
import type { PreferenceThemeName } from "./preferences.ts"
import type { ToolSurfaceMode } from "../systemone/toolSurface.ts"
import type { TodoStore } from "../tools/extraTools.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"
import type { ExportFormat } from "./atif.ts"
import type { DecisionAuditStore, DecisionGateSettings } from "./decisionGate.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { GoalStore, ThreadGoal } from "./goalMode.ts"
import type { PsionicMemoryStore } from "./memoryStore.ts"
import type {
  InstalledLocalPsionicModel,
  PsionicHealthGenerateResult,
  PsionicServerInfo
} from "./localPsionic.ts"
import type { HookReloadResult } from "../hooks/runner.ts"
import type { ModelGovernanceCheckResult } from "../policy/managedPolicy.ts"
import type { PromptCacheTracker } from "../telemetry/cacheForensics.ts"
import type { CostLedger } from "../telemetry/costLedger.ts"
import type { AgentPermissionMode, PermissionRule } from "./permissions.ts"
import type {
  AvailableModelOption,
  ChatEndpoint,
  ExecutionMode,
  ReasoningEffortProfile,
  SessionCacheTelemetrySnapshot
} from "./provider.ts"
import type { RsiCloudVerb, RsiLoopStore, RsiSessionLoop } from "./rsiMode.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"
import type { RewindMode, RewindSelector, TurnRewindResult, TurnSnapshotStore } from "./turnSnapshots.ts"
import {
  getSlashCommandOwnerPluginId,
  isIrreducibleKernelSlashCommand,
  type SessionActivePluginSnapshot
} from "../plugins/corePluginContributors.ts"
import {
  ALL_BUILTIN_COMMAND_HANDLERS_MAP,
  FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS,
  KERNEL_BOOTSTRAP_COMMAND_HANDLERS,
  evaluateSafeImmediateSlashCommand,
  filterCustomCommandsForCommandRegistry,
  filterSkillsForCommandRegistry,
  type FirstPartySlashCommandContribution
} from "../plugins/coreCommandContributors.ts"
import { registerSlashStopTaskRunner } from "../plugins/coreHarnessAndDomainCommandHandlers.ts"
import {
  TRUST_COMMAND_HANDLER,
  VOICE_COMMAND_HANDLER,
  executeDoctorSlashCommand,
  executeRemoteControlSlashCommand,
  executeStatusSlashCommand,
  extractFencedCodeBlocks,
  parseStatusSlashArgs
} from "../plugins/coreSessionCommandHandlers.ts"

export {
  executeDoctorSlashCommand,
  executeRemoteControlSlashCommand,
  executeStatusSlashCommand,
  extractFencedCodeBlocks,
  parseStatusSlashArgs
}

export interface ModalOpenRequest {
  readonly modalId: CommandModalId | string
  readonly commandName: string
  readonly args: string
  readonly rawInput: string
  readonly payload?: unknown | undefined
}

export type CommandModalDispatcher = (
  request: ModalOpenRequest,
  ctx: CommandSessionAdapter
) => SlashActionResult | void

export interface ExtractedCodeBlock {
  readonly index: number
  readonly language: string
  readonly content: string
  readonly lineCount: number
}

export interface ParsedStatusSlashArgs {
  readonly check: boolean
  readonly requireStep: boolean
  readonly timeoutMs?: number | undefined
}

export function stopBackgroundTaskFromSlash(runtime: TaskRuntime, targetId: string): void {
  syncPersistenceRuntime.runFork(runtime.stopTask(targetId).pipe(Effect.ignore))
}

registerSlashStopTaskRunner(stopBackgroundTaskFromSlash)

export type SlashActionResult =
  | {
      readonly kind: "output"
      readonly text: string
      readonly switchedEndpoint?: ChatEndpoint | undefined
      readonly switchedSubagentModel?: string | undefined
      readonly switchedSubagentEffort?: string | undefined
      readonly switchedEffort?: ReasoningEffortProfile | undefined
      readonly openPicker?: "model" | "theme" | "config" | "mcp" | "find" | undefined
      readonly openModal?: CommandModalId | string | undefined
      readonly modalArgs?: string | undefined
      readonly modalPayload?: unknown | undefined
      readonly searchQuery?: string | undefined
    }
  | { readonly kind: "clear"; readonly text: string }
  | {
      readonly kind: "boot-local-psionic"
      readonly option: AvailableModelOption
      readonly spec: InstalledLocalPsionicModel
    }
  | {
      readonly kind: "login-browser"
      readonly provider?: string | undefined
      readonly postLoginModel?: string | undefined
      readonly notice?: string | undefined
    }
  | { readonly kind: "login-email-start"; readonly email: string }
  | { readonly kind: "login-email-verify"; readonly email: string; readonly code: string }
  | { readonly kind: "login-api-key"; readonly apiKey: string }
  | { readonly kind: "logout" }
  | { readonly kind: "whoami" }
  | { readonly kind: "credits" }
  | { readonly kind: "claim" }
  | { readonly kind: "provider-updated"; readonly text: string }
  | { readonly kind: "switch-mode"; readonly mode: ExecutionMode }
  | { readonly kind: "resume"; readonly selector?: string | undefined }
  | { readonly kind: "tbench"; readonly rawCommand: string }
  | {
      readonly kind: "compact"
      readonly driver?: "auto" | "shake" | "smolscan" | undefined
      readonly focus?: string | undefined
    }
  | { readonly kind: "diff"; readonly staged: boolean }
  | { readonly kind: "fork" }
  | {
      readonly kind: "export"
      readonly outputPath?: string | undefined
      readonly format?: ExportFormat | undefined
      readonly redact: boolean
      readonly allSubagents: boolean
      readonly force: boolean
      readonly openModal?: "export" | undefined
    }
  | { readonly kind: "theme"; readonly name: PreferenceThemeName }
  | { readonly kind: "tui-mode"; readonly mode?: "fullscreen" | "classic" | undefined }
  | {
      readonly kind: "todos-overlay"
      readonly action: "clear" | "show" | "hide" | "compact"
      readonly text: string
    }
  | {
      readonly kind: "config"
      readonly action: "open" | "set"
      readonly key?: string | undefined
      readonly value?: string | undefined
    }
  | {
      readonly kind: "mcp"
      readonly action: "status" | "connect" | "disconnect" | "refresh"
      readonly target?: string | undefined
      readonly interactive?: boolean | undefined
    }
  | { readonly kind: "checkpoint-save"; readonly label?: string | undefined }
  | { readonly kind: "checkpoint-list" }
  | {
      readonly kind: "checkpoint-undo"
      readonly checkpointId?: string | undefined
      readonly mode?: RewindMode | undefined
    }
  | {
      readonly kind: "rewind"
      readonly mode: RewindMode
      readonly ok: boolean
      readonly text: string
      readonly targetTurn?: number | undefined
      readonly rewoundTurns?: number | undefined
      readonly restoredFiles?: ReadonlyArray<string> | undefined
      readonly removedFiles?: ReadonlyArray<string> | undefined
    }
  | {
      readonly kind: "permission-changed"
      readonly mode: AgentPermissionMode
      readonly text: string
    }
  | {
      readonly kind: "goal-run"
      readonly prompt: string
      readonly goal: ThreadGoal
      readonly notice: string
    }
  | {
      readonly kind: "rsi-run"
      readonly prompt: string
      readonly loop?: RsiSessionLoop | undefined
      readonly notice: string
    }
  | {
      readonly kind: "rsi-cloud-action"
      readonly verb: RsiCloudVerb
      readonly loopRef?: string | undefined
      readonly capUsdMicros?: number | undefined
      readonly capFormatted?: string | undefined
    }
  | {
      readonly kind: "persistent-changed"
      readonly enabled: boolean
      readonly text: string
    }
  | {
      readonly kind: "coordinator-changed"
      readonly enabled: boolean
      readonly text: string
    }
  | {
      readonly kind: "trust-changed"
      readonly trusted: boolean
      readonly canonicalPath: string
      readonly text: string
    }
  | {
      readonly kind: "skill-fork"
      readonly skillName: string
      readonly args: string
      readonly prompt: string
      readonly skill: DiscoveredSkillEntry
    }
  | { readonly kind: "plugin-studio-draft"; readonly rawInput: string }
  | { readonly kind: "exit" }
  | { readonly kind: "prompt"; readonly prompt: string }

export interface CommandSessionAdapter {
  readonly cwd: string
  readonly getEndpoint: () => ChatEndpoint
  readonly setEndpoint: (endpoint: ChatEndpoint) => void
  readonly setModel: (model: string) => void
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getReasoningEffort: () => ReasoningEffortProfile
  readonly setReasoningEffort: (effort: ReasoningEffortProfile) => void
  readonly getSubagentModel: () => string | undefined
  readonly setSubagentModel: (model: string | undefined) => void
  readonly getSubagentEffort: () => ReasoningEffortProfile | undefined
  readonly setSubagentEffort: (effort: ReasoningEffortProfile | undefined) => void
  readonly getDelegationHost?: (() => SessionDelegationHost | undefined) | undefined
  readonly getTraceSellerHost?: (() => SessionTraceSellerHost | undefined) | undefined
  readonly getAvailableCloudSubagentModels: () => ReadonlyArray<string>
  readonly getToolSurfaceMode: () => ToolSurfaceMode
  readonly setToolSurfaceMode: (mode: ToolSurfaceMode) => void
  readonly getTools: () => ReadonlyArray<WorkspaceTool>
  readonly getVisibleTools: () => ReadonlyArray<WorkspaceTool>
  readonly getTranscript: () => SessionTranscriptWriter | undefined
  readonly getContextNotesStore?: (() => ContextNotesStore | undefined) | undefined
  readonly consumeModelSwitchRecalibrationNotice?: (() => string | undefined) | undefined
  readonly getHistoryLength: () => number
  readonly getStats: () => {
    readonly turns: number
    readonly totalInputTokens: number
    readonly totalOutputTokens: number
  }
  readonly getCostLedger?: (() => CostLedger) | undefined
  readonly getPromptCacheTracker?: (() => PromptCacheTracker) | undefined
  readonly checkModelAllowed?:
    | ((model: string, provider?: string) => ModelGovernanceCheckResult)
    | undefined
  readonly getEstimatedContextTokens: () => number
  readonly isPersistentMode: () => boolean
  readonly enablePersistentMode: () => { readonly enabled: boolean; readonly changed: boolean }
  readonly disablePersistentMode: () => {
    readonly enabled: boolean
    readonly restoredEffort?: ReasoningEffortProfile | undefined
  }
  readonly isCoordinatorMode: () => boolean
  readonly setCoordinatorMode: (enabled: boolean) => boolean
  readonly getPermissionMode: () => AgentPermissionMode
  readonly setPermissionMode: (mode: AgentPermissionMode) => void
  readonly getPermissionRules: () => ReadonlyArray<PermissionRule>
  readonly formatHooksStatus: () => string
  readonly reloadHooks: () => HookReloadResult
  readonly getGoalStore: () => GoalStore
  readonly getRsiStore: () => RsiLoopStore
  readonly getTodoStore: () => TodoStore
  readonly getTaskRuntime: () => TaskRuntime
  readonly getCronScheduler?: (() => CronScheduler) | undefined
  readonly getWorkflowsDir: () => string
  readonly getDecisionStore: () => DecisionAuditStore
  readonly getDecisionSettings: () => DecisionGateSettings
  readonly setDecisionSettings: (patch: Partial<DecisionGateSettings>) => DecisionGateSettings
  readonly getLastDecisionEndpoint: () => DecisionEndpoint | undefined
  readonly getSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly getCustomCommands: () => ReadonlyArray<DiscoveredCustomCommand>
  readonly getCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
  readonly getOutputStyles?: (() => ReadonlyArray<OutputStyleDefinition>) | undefined
  readonly getActiveOutputStyle?: (() => string) | undefined
  readonly setOutputStyle?:
    | ((name: string) => {
        readonly ok: boolean
        readonly style?: OutputStyleDefinition | undefined
        readonly message: string
      })
    | undefined
  readonly recordInvokedSkill?:
    | ((
        skill: DiscoveredSkillEntry,
        body: string,
        source: "tool" | "slash" | "paths" | "mention" | "implicit"
      ) => void)
    | undefined
  readonly formatModelList: () => string
  readonly formatSavedSessionsList: () => string
  readonly searchTranscript: (query: string) => string
  readonly getTurnSnapshots: () => TurnSnapshotStore
  readonly rewind: (options?: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
  }) => TurnRewindResult
  readonly getMemoryStore: () => PsionicMemoryStore
  readonly refreshMemoryPromptSection?: (() => void) | undefined
  readonly getWorkspaceSessionId: () => string
  readonly isCodeModeEnabled: () => boolean
  readonly setCodeModeEnabled: (enabled: boolean) => boolean
  readonly isWorkspaceTrusted: () => boolean
  readonly grantWorkspaceTrust: () => {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  }
  readonly revokeWorkspaceTrust: () => {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  }
  readonly formatWorkspaceTrustStatus: () => string
  readonly formatRemoteControlStatus?: (() => string) | undefined
  readonly startRemoteControl?: (() => string) | undefined
  readonly stopRemoteControl?: (() => string) | undefined
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getContextBreakdown?: (() => ContextBreakdownReport) | undefined
  readonly getLastDoctorReport?: (() => DoctorReport | undefined) | undefined
  readonly runDoctorDiagnostics?:
    | ((options?: RunDoctorChecksOptions) => Promise<{
        readonly report: DoctorReport
        readonly formatted: string
      }>)
    | undefined
  readonly getCachedInputTokens?: (() => number) | undefined
  readonly getServerInfo?: (() => PsionicServerInfo | undefined) | undefined
  readonly getLastHealthGenerate?: (() => PsionicHealthGenerateResult | undefined) | undefined
  readonly getTieredCacheTelemetry?: (() => SessionCacheTelemetrySnapshot | undefined) | undefined
  readonly getSessionDurationMs?: (() => number) | undefined
  readonly getFileStateCache?: (() => FileStateCache) | undefined
  readonly getSessionName?: (() => string | undefined) | undefined
  readonly setSessionName?: ((name: string | undefined) => string | undefined) | undefined
  readonly autoGenerateSessionName?: (() => string | undefined) | undefined
  readonly isHeadless?: (() => boolean) | undefined
  readonly getAdditionalDirs?: (() => ReadonlyArray<string>) | undefined
  readonly addDirectory?:
    | ((dirPath: string) => {
        readonly ok: boolean
        readonly path?: string | undefined
        readonly alreadyAdded?: boolean | undefined
        readonly error?: string | undefined
      })
    | undefined
  readonly getLastAssistantResponse?: (() => string | undefined) | undefined
  readonly getTaskDagStore?: (() => TaskDagStore) | undefined
  readonly getTeamManager?: (() => ImplicitTeamManager | undefined) | undefined
  readonly getSessionColor?: (() => SessionAccentColor) | undefined
  readonly setSessionColor?: ((color: SessionAccentColor) => SessionAccentColor) | undefined
  readonly getPrefersReducedMotion?: (() => boolean) | undefined
  readonly setPrefersReducedMotion?: ((enabled: boolean) => boolean) | undefined
  readonly getLegacyMemoryEntries?: (() => ReadonlyArray<LegacyMemoryEntry>) | undefined
  readonly executePluginsCommand?:
    | ((args: string) => {
        readonly text: string
        readonly openModal?: "plugins" | undefined
        readonly modalArgs?: string | undefined
      })
    | undefined
  readonly executeSyncStudioCommand?:
    | ((args: string) => { readonly text: string } | undefined)
    | undefined
  readonly clear: () => void
  readonly disposeLsp: () => void
}

export type CommandHandler = (
  args: string,
  rawInput: string,
  ctx: CommandSessionAdapter,
  registry: CommandRegistry
) => SlashActionResult

export interface RegisteredCommand {
  readonly descriptor: CommandDescriptor
  readonly source: "builtin" | "custom" | "skill"
  readonly execute: CommandHandler
}

export const BUILTIN_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> =
  ALL_BUILTIN_COMMAND_HANDLERS_MAP

export function commandDescriptorToAutocomplete(
  descriptor: CommandDescriptor
): SlashCommandDescriptor {
  return {
    name: descriptor.name,
    ...(descriptor.argumentHint ? { argsHint: descriptor.argumentHint } : {}),
    description: descriptor.description,
    ...(descriptor.aliases && descriptor.aliases.length > 0 ? { aliases: descriptor.aliases } : {}),
    ...(descriptor.submitImmediately === true ? { submitImmediately: true } : {})
  }
}

export class CommandRegistry {
  private readonly entries: Array<RegisteredCommand> = []
  private readonly byKey = new Map<string, RegisteredCommand>()
  private readonly knownNames = new Set<string>()
  private readonly disabledSkillNames = new Map<string, string>()
  private readonly modalHandlers = new Map<string, CommandModalDispatcher>()
  private readonly activePluginSnapshot: SessionActivePluginSnapshot | undefined

  constructor(options: {
    readonly builtins?: ReadonlyArray<CommandDescriptor> | undefined
    readonly excludedBuiltins?: ReadonlySet<string> | undefined
    readonly activePluginSnapshot?: SessionActivePluginSnapshot | undefined
    readonly pluginContributions?: ReadonlyArray<FirstPartySlashCommandContribution> | undefined
    readonly customCommands?: ReadonlyArray<DiscoveredCustomCommand> | undefined
    readonly skills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
    readonly modalHandlers?: ReadonlyMap<string, CommandModalDispatcher> | undefined
  } = {}) {
    this.activePluginSnapshot = options.activePluginSnapshot
    if (options.modalHandlers) {
      for (const [id, handler] of options.modalHandlers) {
        this.modalHandlers.set(id, handler)
      }
    }

    const isAllowed = (commandName: string): boolean => {
      if (isIrreducibleKernelSlashCommand(commandName)) return true
      if (options.excludedBuiltins?.has(commandName)) return false
      if (this.activePluginSnapshot && !this.activePluginSnapshot.isSlashCommandAllowed(commandName)) {
        return false
      }
      return true
    }

    if (options.builtins) {
      for (const descriptor of options.builtins) {
        if (!isAllowed(descriptor.name)) continue
        const handler =
          BUILTIN_COMMAND_HANDLERS[descriptor.name] ??
          KERNEL_BOOTSTRAP_COMMAND_HANDLERS[descriptor.name] ??
          (descriptor.name === "trust" ? TRUST_COMMAND_HANDLER : undefined) ??
          (descriptor.name === "voice" ? VOICE_COMMAND_HANDLER : undefined)
        if (!handler) {
          throw new Error(`Missing built-in command handler for '/${descriptor.name}'`)
        }
        this.register({ descriptor, source: "builtin", execute: handler })
      }
    } else {
      const contributionByName = new Map<string, FirstPartySlashCommandContribution>()
      for (const c of FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS) {
        contributionByName.set(c.descriptor.name.toLowerCase(), c)
      }
      for (const extra of options.pluginContributions ?? []) {
        contributionByName.set(extra.descriptor.name.toLowerCase(), extra)
      }

      // Preserve canonical BUILTIN_COMMANDS order across kernel + enabled plugin contributors
      for (const descriptor of BUILTIN_COMMANDS) {
        if (!isAllowed(descriptor.name)) continue
        const kernelHandler = KERNEL_BOOTSTRAP_COMMAND_HANDLERS[descriptor.name]
        if (kernelHandler) {
          this.register({ descriptor, source: "builtin", execute: kernelHandler })
          continue
        }
        const contrib = contributionByName.get(descriptor.name.toLowerCase())
        const handler =
          contrib?.execute ??
          BUILTIN_COMMAND_HANDLERS[descriptor.name] ??
          (descriptor.name === "trust" ? TRUST_COMMAND_HANDLER : undefined) ??
          (descriptor.name === "voice" ? VOICE_COMMAND_HANDLER : undefined)
        if (!handler) {
          throw new Error(`Missing command handler for '/${descriptor.name}'`)
        }
        this.register({ descriptor, source: "builtin", execute: handler })
      }

      if (isWorkspaceTrustFeatureEnabled() && !this.byKey.has("trust") && isAllowed("trust")) {
        this.register({
          descriptor: TRUST_COMMAND_DESCRIPTOR,
          source: "builtin",
          execute: TRUST_COMMAND_HANDLER
        })
      }
      if (!this.byKey.has("voice") && isAllowed("voice")) {
        this.register({
          descriptor: VOICE_COMMAND_DESCRIPTOR,
          source: "builtin",
          execute: VOICE_COMMAND_HANDLER
        })
      }
      for (const extra of options.pluginContributions ?? []) {
        const key = extra.descriptor.name.toLowerCase()
        if (this.byKey.has(key)) continue
        if (options.excludedBuiltins?.has(extra.descriptor.name)) continue
        if (this.activePluginSnapshot && !this.activePluginSnapshot.isPluginEnabled(extra.pluginId)) {
          continue
        }
        this.register({
          descriptor: extra.descriptor,
          source: "builtin",
          execute: extra.execute
        })
      }
    }

    const effectiveCustomCommands = filterCustomCommandsForCommandRegistry(
      options.customCommands ?? [],
      this.activePluginSnapshot
    )
    for (const cmd of effectiveCustomCommands) {
      const key = cmd.name.toLowerCase()
      if (this.byKey.has(key)) continue
      const scopeTag = `custom:${cmd.scope}`
      this.register({
        descriptor: {
          name: cmd.name,
          kind: "prompt",
          description: `${cmd.description} [${scopeTag}]`,
          argumentHint: cmd.argumentHint ?? "[args]"
        },
        source: "custom",
        execute: (args) => {
          const expanded = expandCustomCommandPrompt(cmd, args)
          return expanded
            ? { kind: "prompt", prompt: expanded }
            : { kind: "output", text: `Custom command '/${cmd.name}' could not be loaded.` }
        }
      })
    }

    this.registerSkills(options.skills ?? [])
  }

  private registerSkills(skills: ReadonlyArray<DiscoveredSkillEntry>): void {
    const filteredSkills = filterSkillsForCommandRegistry(skills, this.activePluginSnapshot)
    for (const skill of filteredSkills) {
      if (skill.userInvocable === false) continue
      const key = skill.name.toLowerCase()
      if (this.byKey.has(key)) continue
      if (skill.enabled === false) {
        if (!this.disabledSkillNames.has(key)) {
          this.disabledSkillNames.set(key, skill.name)
        }
        continue
      }
      this.disabledSkillNames.delete(key)
      const scopeTag = `skill:${skill.scope}`
      const forkSuffix = skill.context === "fork" ? " · fork" : ""
      const summary = skill.description || skill.sidecar?.interface?.shortDescription || skill.name
      this.register({
        descriptor: {
          name: skill.name,
          kind: "prompt",
          description: `${summary.slice(0, 64)} [${scopeTag}${forkSuffix}]`,
          argumentHint: skill.argumentHint ?? "[prompt]"
        },
        source: "skill",
        execute: (args, _raw, ctx) => {
          const liveDisabled =
            skill.enabled === false ||
            ctx.getSkills?.().find((s) => s.name.toLowerCase() === key)?.enabled === false
          if (liveDisabled) {
            return {
              kind: "output",
              text: `Skill '/${skill.name}' is disabled in settings. Run /skills to enable it.`
            }
          }
          const body = readSkillBody(skill)
          const expanded = expandSkillPrompt(skill, args, {
            trustedWorkspace: false,
            cwd: ctx.cwd
          })
          if (!expanded || !body) {
            return { kind: "output", text: `Skill '/${skill.name}' could not be loaded.` }
          }
          ctx.recordInvokedSkill?.(skill, body, "slash")
          if (skill.context === "fork") {
            return {
              kind: "skill-fork",
              skillName: skill.name,
              args,
              prompt: expanded,
              skill
            }
          }
          return { kind: "prompt", prompt: expanded }
        }
      })
    }
  }

  setSkills(skills: ReadonlyArray<DiscoveredSkillEntry>): void {
    const retained = this.entries.filter((entry) => entry.source !== "skill")
    this.entries.length = 0
    this.byKey.clear()
    this.knownNames.clear()
    this.disabledSkillNames.clear()
    for (const entry of retained) {
      this.register(entry)
    }
    this.registerSkills(skills)
  }

  isSkillDisabled(name: string): boolean {
    return this.disabledSkillNames.has(name.trim().toLowerCase())
  }

  isSafeImmediateCommand(raw: string): boolean {
    return evaluateSafeImmediateSlashCommand(raw, this.knownNames)
  }

  private register(entry: RegisteredCommand): void {
    this.entries.push(entry)
    const canonicalKey = entry.descriptor.name.toLowerCase()
    this.byKey.set(canonicalKey, entry)
    this.knownNames.add(canonicalKey)
    if (entry.descriptor.aliases) {
      for (const alias of entry.descriptor.aliases) {
        const aliasKey = alias.toLowerCase()
        if (!this.byKey.has(aliasKey)) {
          this.byKey.set(aliasKey, entry)
        }
        this.knownNames.add(aliasKey)
      }
    }
  }

  listEntries(): ReadonlyArray<RegisteredCommand> {
    return this.entries
  }

  listDescriptors(): ReadonlyArray<CommandDescriptor> {
    return this.entries.map((e) => e.descriptor)
  }

  listBuiltinDescriptors(): ReadonlyArray<CommandDescriptor> {
    return this.entries.filter((e) => e.source === "builtin").map((e) => e.descriptor)
  }

  toAutocompleteDescriptors(): ReadonlyArray<SlashCommandDescriptor> {
    return this.entries.map((e) => commandDescriptorToAutocomplete(e.descriptor))
  }

  getKnownCommandNames(): ReadonlySet<string> {
    return this.knownNames
  }

  resolve(name: string): RegisteredCommand | undefined {
    return this.byKey.get(name.trim().toLowerCase())
  }

  formatHelp(): string {
    const lines: Array<string> = ["Available commands:"]
    const builtins = this.entries.filter((e) => e.source === "builtin")
    for (const entry of builtins) {
      const d = entry.descriptor
      const hint = d.argumentHint ? ` ${d.argumentHint}` : ""
      const label = `/${d.name}${hint}`.padEnd(24, " ")
      const aliasSuffix =
        d.aliases && d.aliases.length > 0
          ? ` (alias: ${d.aliases.map((a) => `/${a}`).join(", ")})`
          : ""
      lines.push(`  ${label} ${d.description}${aliasSuffix}`)
    }
    const dynamic = this.entries.filter((e) => e.source !== "builtin")
    if (dynamic.length > 0) {
      lines.push("")
      lines.push("Custom commands & skills:")
      for (const entry of dynamic) {
        const d = entry.descriptor
        const label = `/${d.name}`.padEnd(24, " ")
        lines.push(`  ${label} ${d.description}`)
      }
    }
    return lines.join("\n")
  }

  registerModalHandler(
    modalId: CommandModalId | string,
    handler: CommandModalDispatcher
  ): () => void {
    const key = modalId.trim().toLowerCase()
    this.modalHandlers.set(key, handler)
    return () => {
      if (this.modalHandlers.get(key) === handler) {
        this.modalHandlers.delete(key)
      }
    }
  }

  unregisterModalHandler(modalId: CommandModalId | string): boolean {
    return this.modalHandlers.delete(modalId.trim().toLowerCase())
  }

  hasModalHandler(modalId: CommandModalId | string): boolean {
    const key = modalId.trim().toLowerCase()
    return this.modalHandlers.has(key) || this.modalHandlers.has("*")
  }

  listRegisteredModals(): ReadonlyArray<string> {
    return [...this.modalHandlers.keys()]
  }

  getModalHandlersSnapshot(): ReadonlyMap<string, CommandModalDispatcher> {
    return new Map(this.modalHandlers)
  }

  dispatch(rawInput: string, ctx: CommandSessionAdapter): SlashActionResult {
    const parsed = parseSlashCommand(rawInput, {
      knownCommandNames: this.knownNames
    })
    if (!parsed) {
      const studioAllowed =
        !this.activePluginSnapshot ||
        this.activePluginSnapshot.isSlashCommandAllowed("plugin-studio")
      if (studioAllowed && isPluginStudioWorkflowTrigger(rawInput)) {
        return { kind: "plugin-studio-draft", rawInput: rawInput.trim() }
      }
      return { kind: "prompt", prompt: rawInput.trim() }
    }
    const entry = this.resolve(parsed.name)
    if (!entry) {
      if (this.activePluginSnapshot && !this.activePluginSnapshot.isSlashCommandAllowed(parsed.name)) {
        const owner = getSlashCommandOwnerPluginId(parsed.name)
        return {
          kind: "output",
          text: owner
            ? `Command '/${parsed.name}' is disabled (plugin '${owner}' is off). Run /plugins to manage plugins.`
            : `Command '/${parsed.name}' is disabled in Bare Model Mode. Run /plugins to manage plugins.`
        }
      }
      const disabledSkillName =
        this.disabledSkillNames.get(parsed.name) ??
        ctx
          .getSkills?.()
          .find((s) => s.name.toLowerCase() === parsed.name && s.enabled === false)?.name
      if (disabledSkillName) {
        return {
          kind: "output",
          text: `Skill '/${disabledSkillName}' is disabled in settings. Run /skills to enable it.`
        }
      }
      const helpHint = this.resolve("help")
        ? "Type /help for available commands."
        : "Run /plugins to manage available commands."
      return {
        kind: "output",
        text: `Unknown command '/${parsed.name}'. ${helpHint}`
      }
    }
    const result = entry.execute(parsed.args, rawInput, ctx, this)
    const modalId =
      "openModal" in result && result.openModal
        ? result.openModal
        : parsed.args.length === 0 && entry.descriptor.modal
          ? entry.descriptor.modal
          : undefined
    if (modalId) {
      const normalizedId = modalId.toLowerCase()
      const dispatcher = this.modalHandlers.get(normalizedId) ?? this.modalHandlers.get("*")
      if (dispatcher) {
        const intercepted = dispatcher(
          {
            modalId: normalizedId,
            commandName: entry.descriptor.name,
            args: parsed.args,
            rawInput,
            payload: result.kind === "output" ? result.modalPayload : undefined
          },
          ctx
        )
        if (intercepted) {
          return intercepted
        }
      }
    }
    return result
  }
}
