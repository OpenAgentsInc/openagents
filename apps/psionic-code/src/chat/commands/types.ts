/**
 * Canonical slash-command session adapter, action result, and handler types (`ZC-05`, `#14972`).
 *
 * Lives in a leaf `chat/commands/types.ts` module so `plugins/core*CommandHandlers.ts` and
 * `chat/commandRegistry.ts` form a strictly acyclic DAG (`0` circular imports).
 */
import type { SessionRunnerShape } from "@openagentsinc/agent/psionic-engine/SessionRunner.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type * as Effect from "effect/Effect"
import type { CustomAgentProfile } from "../../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../../auth/openagentsAuth.ts"
import type { SessionDelegationHost } from "../../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../../capabilities/traceSeller.types.ts"
import type { CommandDescriptor, CommandModalId } from "../../contracts/command.ts"
import type { HookReloadResult } from "../../hooks/runner.ts"
import type { LegacyMemoryEntry } from "../../memory/extraction.ts"
import type { DoctorReport, RunDoctorChecksOptions } from "../../modes/doctorCli.ts"
import type { OutputStyleDefinition } from "../../outputStyles/loader.ts"
import type { ModelGovernanceCheckResult } from "../../policy/managedPolicy.ts"
import type { CronScheduler } from "../../runtime/scheduler.ts"
import type { TaskRuntime } from "../../runtime/taskRuntime.ts"
import type { DiscoveredCustomCommand, DiscoveredSkillEntry } from "../../skills/discovery.ts"
import type { ToolSurfaceMode } from "../../systemone/toolSurface.ts"
import type { PromptCacheTracker } from "../../telemetry/cacheForensics.ts"
import type { CostLedger } from "../../telemetry/costLedger.ts"
import type { SessionAccentColor } from "../../tools/configTool.ts"
import type { TodoStore } from "../../tools/extraTools.ts"
import type { TaskDagStore } from "../../tools/taskDagTools.ts"
import type { FileStateCache, WorkspaceTool } from "../../tools/workspaceTools.ts"
import type { ExportFormat } from "../atif.ts"
import type { ContextBreakdownReport } from "../contextBreakdown.ts"
import type { ContextNotesStore } from "../contextNotes.ts"
import type { DecisionAuditStore, DecisionGateSettings } from "../decisionGate.ts"
import type { GoalStore, ThreadGoal } from "../goalMode.ts"
import type {
  InstalledLocalPsionicModel,
  PsionicHealthGenerateResult,
  PsionicServerInfo
} from "../localPsionic.ts"
import type { PsionicMemoryStore } from "../memoryStore.ts"
import type { AgentPermissionMode, PermissionRule } from "../permissions.ts"
import type { PreferenceThemeName } from "../preferences.ts"
import type {
  AvailableModelOption,
  ChatEndpoint,
  ExecutionMode,
  ReasoningEffortProfile,
  SessionCacheTelemetrySnapshot
} from "../provider.ts"
import type { RsiCloudVerb, RsiLoopStore, RsiSessionLoop } from "../rsiMode.ts"
import type { SessionTranscriptWriter } from "../transcript.ts"
import type {
  RewindMode,
  RewindSelector,
  TurnRewindResult,
  TurnSnapshotStore
} from "../turnSnapshots.ts"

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

export type SlashActionResult =
  | {
      readonly kind: "output"
      readonly text: string
      readonly backgroundEffect?: Effect.Effect<void> | undefined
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
  readonly getSessionRunner?: (() => SessionRunnerShape) | undefined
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

export interface RegisteredCommand {
  readonly descriptor: CommandDescriptor
  readonly source: "builtin" | "custom" | "skill"
  readonly execute: CommandHandler
}

export interface CommandRegistryView {
  readonly listEntries: () => ReadonlyArray<RegisteredCommand>
  readonly listDescriptors: () => ReadonlyArray<CommandDescriptor>
  readonly listBuiltinDescriptors: () => ReadonlyArray<CommandDescriptor>
  readonly resolve: (name: string) => RegisteredCommand | undefined
  readonly formatHelp: () => string
}

export type CommandHandler = (
  args: string,
  rawInput: string,
  ctx: CommandSessionAdapter,
  registry: CommandRegistryView
) => SlashActionResult
