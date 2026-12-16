/**
 * Layer 2 — Unified declarative slash CommandRegistry driving `/help`, TUI slash
 * autocomplete, and `ChatSession.handleInput()` dispatch from a single source of truth.
 *
 * Guarantees 1:1 parity between `BUILTIN_COMMANDS` (`src/contracts/command.ts`) and
 * runtime handlers, merges discovered `.md` custom commands and `SKILL.md` skills, and
 * disambiguates POSIX paths (`/tmp`, `/etc`, `/usr/local/bin`) as normal prompts.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import {
  formatCustomAgentProfilesSection,
  type CustomAgentProfile
} from "../agents/customProfiles.ts"
import {
  formatOutputStylesList,
  type OutputStyleDefinition
} from "../outputStyles/loader.ts"
import type { LoadedPluginBundle, RejectedPluginRecord } from "../plugins/loader.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import {
  BUILTIN_COMMANDS,
  parseSlashCommand,
  type CommandDescriptor
} from "../contracts/command.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import {
  expandCustomCommandPrompt,
  expandSkillPrompt,
  formatSkillsAndCommandsList,
  readSkillBody,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import {
  formatPolicyManifestSummary,
  formatPolicyTraceTable
} from "../systemone/manifest.ts"
import type { ToolSurfaceMode } from "../systemone/toolSurface.ts"
import { EXECUTE_BATCH_TOOL_NAME } from "../tools/executeBatchTool.ts"
import {
  formatWorkflowRunInspection,
  formatWorkflowRunsList,
  inspectWorkflowRun,
  listWorkflowRuns
} from "../workflows/journal.ts"
import type { HostShellSandboxAuditReceipt, WorkspaceTool } from "../tools/workspaceTools.ts"
import type { TodoStore } from "../tools/extraTools.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"
import { parseExportArgs, type ExportFormat } from "./atif.ts"
import {
  DECISION_USAGE,
  formatDecisionStatus,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "./decisionGate.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  GOAL_USAGE,
  buildGoalContinuationPrompt,
  buildGoalObjectiveUpdatedPrompt,
  formatGoalStatusLabel,
  formatGoalSummary,
  parseGoalBudget,
  type GoalStore,
  type ThreadGoal
} from "./goalMode.ts"
import { handleMemorySlashCommand, type PsionicMemoryStore } from "./memoryStore.ts"
import type { InstalledLocalPsionicModel } from "./localPsionic.ts"
import type { HookReloadResult } from "../hooks/runner.ts"
import type { ModelGovernanceCheckResult } from "../policy/managedPolicy.ts"
import type { PromptCacheTracker } from "../telemetry/cacheForensics.ts"
import type { CostLedger } from "../telemetry/costLedger.ts"
import {
  formatPermissionModeLabel,
  formatPermissionRulesSummary,
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type PermissionRule
} from "./permissions.ts"
import {
  DecoderHarnessProfile,
  ReasoningEffortProfile,
  buildOpenAgentsCloudEndpoint,
  matchCatalogModel,
  optionToEndpoint,
  resolveKnownCloudModel,
  type AvailableModelOption,
  type ChatEndpoint,
  type ExecutionMode
} from "./provider.ts"
import {
  RSI_USAGE,
  buildRsiContinuationPrompt,
  buildRsiMinePrompt,
  buildRsiSingleShiftPrompt,
  buildRsiStartPrompt,
  formatRsiScorecard,
  formatRsiSummary,
  parseRsiCommand,
  type RsiCloudVerb,
  type RsiLoopStore,
  type RsiSessionLoop
} from "./rsiMode.ts"
import { resolveSubagentEndpoint } from "./subagent.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"
import {
  REWIND_USAGE,
  parseRewindArgs,
  type RewindMode,
  type RewindSelector,
  type TurnRewindResult,
  type TurnSnapshotStore
} from "./turnSnapshots.ts"

export interface PluginReloadSummary {
  readonly version: number
  readonly plugins: ReadonlyArray<LoadedPluginBundle>
  readonly rejected: ReadonlyArray<RejectedPluginRecord>
  readonly counts: {
    readonly commands: number
    readonly skills: number
    readonly agents: number
    readonly hooks: number
    readonly mcpServers: number
    readonly lspServers: number
    readonly outputStyles: number
  }
}

export type SlashActionResult =
  | {
      readonly kind: "output"
      readonly text: string
      readonly switchedEndpoint?: ChatEndpoint | undefined
      readonly switchedSubagentModel?: string | undefined
      readonly switchedSubagentEffort?: string | undefined
      readonly switchedHarness?: DecoderHarnessProfile | undefined
      readonly switchedEffort?: ReasoningEffortProfile | undefined
      readonly openPicker?: "model" | "theme" | "config" | "mcp" | "find" | undefined
      readonly searchQuery?: string | undefined
    }
  | { readonly kind: "clear"; readonly text: string }
  | {
      readonly kind: "boot-local-psionic"
      readonly option: AvailableModelOption
      readonly spec: InstalledLocalPsionicModel
    }
  | { readonly kind: "login-browser"; readonly provider?: string | undefined }
  | { readonly kind: "login-email-start"; readonly email: string }
  | { readonly kind: "login-email-verify"; readonly email: string; readonly code: string }
  | { readonly kind: "login-api-key"; readonly apiKey: string }
  | { readonly kind: "logout" }
  | { readonly kind: "whoami" }
  | { readonly kind: "provider-updated"; readonly text: string }
  | { readonly kind: "switch-mode"; readonly mode: ExecutionMode }
  | { readonly kind: "resume"; readonly selector?: string | undefined }
  | { readonly kind: "tbench"; readonly rawCommand: string }
  | { readonly kind: "compact"; readonly focus?: string | undefined }
  | { readonly kind: "diff"; readonly staged: boolean }
  | { readonly kind: "fork" }
  | {
      readonly kind: "export"
      readonly outputPath?: string | undefined
      readonly format?: ExportFormat | undefined
      readonly redact: boolean
      readonly allSubagents: boolean
      readonly force: boolean
    }
  | { readonly kind: "theme"; readonly name: "dark" | "light" | "none" | "auto" }
  | { readonly kind: "tui-mode"; readonly mode?: "fullscreen" | "classic" | undefined }
  | {
      readonly kind: "config"
      readonly action: "open" | "set"
      readonly key?: string | undefined
      readonly value?: string | undefined
    }
  | {
      readonly kind: "vim"
      readonly action: "toggle" | "on" | "off" | "status"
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
  readonly getDecoderHarness: () => DecoderHarnessProfile
  readonly setDecoderHarness: (profile: DecoderHarnessProfile) => void
  readonly getReasoningEffort: () => ReasoningEffortProfile
  readonly setReasoningEffort: (effort: ReasoningEffortProfile) => void
  readonly getSubagentModel: () => string | undefined
  readonly setSubagentModel: (model: string | undefined) => void
  readonly getSubagentEffort: () => ReasoningEffortProfile | undefined
  readonly setSubagentEffort: (effort: ReasoningEffortProfile | undefined) => void
  readonly getAvailableCloudSubagentModels: () => ReadonlyArray<string>
  readonly getToolSurfaceMode: () => ToolSurfaceMode
  readonly setToolSurfaceMode: (mode: ToolSurfaceMode) => void
  readonly getTools: () => ReadonlyArray<WorkspaceTool>
  readonly getVisibleTools: () => ReadonlyArray<WorkspaceTool>
  readonly getTranscript: () => SessionTranscriptWriter | undefined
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
  readonly setHostShellSandboxEnabled: (enabled: boolean) => void
  readonly formatSandboxStatusLine: () => string
  readonly getLastShellSandboxReceipt: () => HostShellSandboxAuditReceipt | undefined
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
  readonly reloadPlugins?: (() => PluginReloadSummary) | undefined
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
    | ((skill: DiscoveredSkillEntry, body: string, source: "tool" | "slash" | "paths") => void)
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

export const BUILTIN_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> = {
  help: (_args, _raw, _ctx, registry) => ({
    kind: "output",
    text: registry.formatHelp()
  }),

  exit: (_args, _raw, ctx) => {
    ctx.disposeLsp()
    return { kind: "exit" }
  },

  clear: (_args, _raw, ctx) => {
    ctx.clear()
    return { kind: "clear", text: "Cleared conversation history." }
  },

  ...(cloudCapabilities.cloudEnabled
    ? {
        login: (args: string): SlashActionResult => {
          if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
            const parts = args.split(/\s+/).filter((p) => p.length > 0)
            const sub = parts[0]?.toLowerCase()
            if (!sub) {
              return { kind: "login-browser" }
            }
            if (sub === "google" || sub === "apple" || sub === "authkit") {
              return { kind: "login-browser", provider: sub }
            }
            if (sub === "email" && parts[1]) {
              return { kind: "login-email-start", email: parts[1] }
            }
            if (sub === "code" && parts[1] && parts[2]) {
              return { kind: "login-email-verify", email: parts[1], code: parts[2] }
            }
            if ((sub === "key" || sub === "token") && parts[1]) {
              return { kind: "login-api-key", apiKey: parts[1] }
            }
            return {
              kind: "output",
              text: [
                "Login usage:",
                "  /login                          Open browser to log in to OpenAgents",
                "  /login google | apple           Open Google or Apple WorkOS login",
                "  /login email <you@domain.com>   Send a 6-digit email login code",
                "  /login code <email> <6-digits>  Verify your 6-digit email login code",
                "  /login key <oa_live_...>        Save an OpenAgents API key"
              ].join("\n")
            }
          }
          return {
            kind: "output",
            text: "/login is not included in Psionic Code v0.2 (local Psionic build)."
          }
        },
        logout: (): SlashActionResult => ({ kind: "logout" }),
        whoami: (): SlashActionResult => ({ kind: "whoami" })
      }
    : {}),

  mode: (args, _raw, ctx) => {
    const target = args.trim()
    const lower = target.toLowerCase()
    if (!cloudCapabilities.cloudEnabled) {
      if (lower.length === 0) {
        return {
          kind: "output",
          text: `Current mode: local (Psionic) · permissions: ${formatPermissionModeLabel(ctx.getPermissionMode())}\nUsage: /mode auto | plan | ask | manual | acceptEdits | dontAsk | bypassPermissions`
        }
      }
      if (lower === "local") {
        return {
          kind: "output",
          text: "Execution mode is locked to local (Psionic) in v0.2."
        }
      }
      if (lower === "cloud") {
        return {
          kind: "output",
          text: "Cloud execution mode is not included in Psionic Code v0.2 (local Psionic build)."
        }
      }
      const permMode = parseAgentPermissionMode(target)
      if (permMode !== undefined) {
        ctx.setPermissionMode(permMode)
        const effective = ctx.getPermissionMode()
        return {
          kind: "permission-changed",
          mode: effective,
          text: `Permission mode set to ${formatPermissionModeLabel(effective)}.`
        }
      }
      return {
        kind: "output",
        text: `Invalid mode '${target}'. Use: /mode auto | plan | ask | manual | acceptEdits | dontAsk | bypassPermissions`
      }
    }
    if (lower.length === 0) {
      return {
        kind: "output",
        text: `Current mode: ${ctx.getMode()} (permissions: ${formatPermissionModeLabel(ctx.getPermissionMode())})\nUsage: /mode auto | cloud | local | plan | ask | manual | acceptEdits | dontAsk | bypassPermissions`
      }
    }
    if (lower === "auto" || lower === "cloud" || lower === "local") {
      return { kind: "switch-mode", mode: lower }
    }
    const permMode = parseAgentPermissionMode(target)
    if (permMode !== undefined) {
      ctx.setPermissionMode(permMode)
      const effective = ctx.getPermissionMode()
      return {
        kind: "permission-changed",
        mode: effective,
        text: `Permission mode set to ${formatPermissionModeLabel(effective)}.`
      }
    }
    return {
      kind: "output",
      text: `Invalid mode '${target}'. Use: /mode auto | cloud | local | plan | ask | manual | acceptEdits | dontAsk | bypassPermissions`
    }
  },

  harness: (args, _raw, ctx) => {
    const target = args.trim().toLowerCase()
    if (target.length === 0) {
      return {
        kind: "output",
        text: [
          `Decoder harness profile: ${ctx.getDecoderHarness()}`,
          "Applies to local Psionic Qwen4 / PQ4A endpoints.",
          "  off       Disable in-decoder harness interventions",
          "  fast      Loop detection, auto-rewind, and close-token nudges",
          "  balanced  Fast + indentation/structure masks and adaptive min-p",
          "  peak      Full GDN rank/oscillation monitors and aggressive recovery",
          "  auto      Let psionic-qwen4-serve select the optimal profile (default)",
          "Usage: /harness <off|fast|balanced|peak|auto>"
        ].join("\n")
      }
    }
    const decoded = Schema.decodeUnknownOption(DecoderHarnessProfile)(target)
    if (Option.isSome(decoded)) {
      ctx.setDecoderHarness(decoded.value)
      return {
        kind: "output",
        text: `Switched decoder harness profile to ${decoded.value}.`,
        switchedHarness: decoded.value
      }
    }
    return {
      kind: "output",
      text: `Invalid harness profile '${target}'. Usage: /harness off | fast | balanced | peak | auto`
    }
  },

  effort: (args, _raw, ctx) => {
    const target = args.trim().toLowerCase()
    if (target.length === 0) {
      return {
        kind: "output",
        text: [
          `Reasoning effort: ${ctx.getReasoningEffort()}`,
          "Applies to local Psionic Qwen4 / PQ4A endpoints (preserves KV prefix via IR6).",
          "  off     No <think> tokens (fastest direct coding)",
          "  low     256-token concise thinking (default for fast coding)",
          "  medium  1024-token balanced thinking",
          "  high    4096-token deep reasoning",
          "  xhigh   8192-token maximum reasoning",
          "  auto    Server-routed effort (escalates on tool errors)",
          "Usage: /effort <off|low|medium|high|xhigh|auto>"
        ].join("\n")
      }
    }
    const decoded = Schema.decodeUnknownOption(ReasoningEffortProfile)(target)
    if (Option.isSome(decoded)) {
      ctx.setReasoningEffort(decoded.value)
      return {
        kind: "output",
        text: `Switched reasoning effort to ${decoded.value}.`,
        switchedEffort: decoded.value
      }
    }
    return {
      kind: "output",
      text: `Invalid reasoning effort '${target}'. Usage: /effort off | low | medium | high | xhigh | auto`
    }
  },

  ...(cloudCapabilities.cloudEnabled
    ? {
        provider: (args: string): SlashActionResult => {
          const parts = args.split(/\s+/).filter((p) => p.length > 0)
          const result = cloudCapabilities.executeCustomProviderSlashCommand(parts)
          if (result.changed) {
            return { kind: "provider-updated", text: result.output }
          }
          return { kind: "output", text: result.output }
        }
      }
    : {}),

  model: (args, _raw, ctx) => {
    if (args.length === 0) {
      return { kind: "output", text: ctx.formatModelList(), openPicker: "model" }
    }
    const matched = matchCatalogModel(ctx.getCatalog(), args)
    if (matched) {
      const policyCheck = ctx.checkModelAllowed?.(matched.id, matched.provider)
      if (policyCheck && !policyCheck.allowed) {
        return {
          kind: "output",
          text: policyCheck.reason ?? `Model '${matched.id}' is blocked by enterprise policy.`
        }
      }
      if (matched.localPsionic && matched.status === "local-installed") {
        return {
          kind: "boot-local-psionic",
          option: matched,
          spec: matched.localPsionic
        }
      }
      const nextEndpoint = optionToEndpoint(matched)
      ctx.setEndpoint(nextEndpoint)
      return {
        kind: "output",
        text: `Switched to ${matched.id} (${matched.provider} · ${matched.baseUrl}).`,
        switchedEndpoint: nextEndpoint
      }
    }
    const knownCloud = resolveKnownCloudModel(args)
    const cloudAuth = ctx.getCloudAuth()
    const mode = ctx.getMode()
    if (knownCloud) {
      if (!cloudCapabilities.cloudEnabled) {
        return {
          kind: "output",
          text: `Model '${knownCloud.id}' is a cloud model and is not included in Psionic Code v0.2 (local Psionic build). Run /model to list local Psionic models.`
        }
      }
      const policyCheck = ctx.checkModelAllowed?.(knownCloud.id, "openagents")
      if (policyCheck && !policyCheck.allowed) {
        return {
          kind: "output",
          text: policyCheck.reason ?? `Model '${knownCloud.id}' is blocked by enterprise policy.`
        }
      }
      if (cloudAuth && mode !== "local") {
        const nextEndpoint = buildOpenAgentsCloudEndpoint(cloudAuth, knownCloud.id)
        ctx.setEndpoint(nextEndpoint)
        return {
          kind: "output",
          text: `Switched to ${knownCloud.id} (${knownCloud.label} · openagents · ${nextEndpoint.baseUrl}).`,
          switchedEndpoint: nextEndpoint
        }
      }
      return {
        kind: "output",
        text:
          mode === "local"
            ? `Model '${knownCloud.id}' (${knownCloud.label}) is an OpenAgents Cloud model and unavailable in local mode. Switch with /mode auto or /mode cloud first.`
            : `Model '${knownCloud.id}' (${knownCloud.label}) requires OpenAgents Cloud login. Run /login (or \`psi login\`) to use Neon or Carbon via OpenAgents Cloud.`
      }
    }
    const currentProvider = ctx.getEndpoint().provider
    const policyCheck = ctx.checkModelAllowed?.(args, currentProvider)
    if (policyCheck && !policyCheck.allowed) {
      return {
        kind: "output",
        text: policyCheck.reason ?? `Model '${args}' is blocked by enterprise policy.`
      }
    }
    ctx.setModel(args)
    const ep = ctx.getEndpoint()
    return {
      kind: "output",
      text: `Switched active model to ${ep.model} (${ep.provider}).`,
      switchedEndpoint: ep
    }
  },

  tools: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    if (sub === "lean") {
      ctx.setToolSurfaceMode("lean")
      return {
        kind: "output",
        text: "Tool surface set to lean (core 6: bash, read, edit, write, glob, grep + dynamic MCP/extra selection)."
      }
    }
    if (sub === "all") {
      ctx.setToolSurfaceMode("all")
      return {
        kind: "output",
        text: "Tool surface set to all (attaching full active tool registry on the wire)."
      }
    }
    const all = ctx.getTools()
    if (all.length === 0) {
      return { kind: "output", text: "No tools enabled in this session." }
    }
    const visibleSet = new Set(ctx.getVisibleTools().map((t) => t.name))
    const rows = all.map(
      (t) =>
        `  • ${t.name} [${visibleSet.has(t.name) ? "wire" : "dynamic"}] (${t.isReadOnly() ? "read-only" : "write/shell"}) — ${t.description}`
    )
    return {
      kind: "output",
      text: [
        `Workspace tools (${ctx.cwd}, surface=${ctx.getToolSurfaceMode()}; use /tools lean|all):`,
        ...rows
      ].join("\n")
    }
  },

  log: (_args, _raw, ctx) => {
    const transcript = ctx.getTranscript()
    return {
      kind: "output",
      text: transcript
        ? `Session transcript: ${transcript.filePath}`
        : "Transcript recording is not enabled for this session."
    }
  },

  status: (_args, _raw, ctx) => {
    const cloudAuth = ctx.getCloudAuth()
    const accountLine = cloudAuth
      ? `${cloudAuth.email || cloudAuth.label} (${cloudAuth.origin})`
      : "not logged in (/login)"
    const activeGoal = ctx.getGoalStore().getGoal()
    const goalLine = activeGoal
      ? `${formatGoalStatusLabel(activeGoal.status)} — ${activeGoal.objective}`
      : "none (/goal <objective>)"
    const ep = ctx.getEndpoint()
    const subModel = ctx.getSubagentModel()
    const subEffort = ctx.getSubagentEffort()
    const lines = [
      `Mode:        ${cloudCapabilities.cloudEnabled ? ctx.getMode() : "local (Psionic)"}`,
      `Permissions: ${formatPermissionModeLabel(ctx.getPermissionMode())}`,
      `Sandbox:    ${ctx.formatSandboxStatusLine()}`,
      `Coordinator: ${ctx.isCoordinatorMode() ? "on" : "off"} (/coordinator)`,
      `Persistent:  ${ctx.isPersistentMode() ? "on" : "off"} (/persistent)`,
      `Goal:        ${goalLine}`,
      ...(cloudCapabilities.cloudEnabled ? [`Account:     ${accountLine}`] : []),
      `Provider:    ${ep.provider} (${ep.protocol})`,
      `Endpoint:    ${ep.baseUrl}`,
      `Model:       ${ep.model}`,
      `Subagents:   ${subModel ? `${subModel}` : `inherit (${ep.model})`}${subEffort ? ` · effort: ${subEffort}` : ""}`,
      `Harness:     ${ctx.getDecoderHarness()}`,
      `Effort:      ${ctx.getReasoningEffort()}`,
      `Catalog:     ${ctx.getCatalog().length} chat model(s) (/model)`,
      `Messages:    ${ctx.getHistoryLength()}`
    ]
    const transcript = ctx.getTranscript()
    if (transcript) {
      lines.push(`Log:         ${transcript.filePath}`)
    }
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  sandbox: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    if (sub === "on" || sub === "enable") {
      ctx.setHostShellSandboxEnabled(true)
      return {
        kind: "output",
        text: `Host shell sandbox enabled (${ctx.formatSandboxStatusLine()}).`
      }
    }
    if (sub === "off" || sub === "disable") {
      ctx.setHostShellSandboxEnabled(false)
      return {
        kind: "output",
        text: "Host shell sandbox disabled (off). Shell commands will run unsandboxed until re-enabled with /sandbox on."
      }
    }
    const last = ctx.getLastShellSandboxReceipt()
    const receiptLine = last
      ? `Last bash:  ${last.receipt.wrapped ? `wrapped (${last.receipt.backend})` : `unwrapped (${last.status})`}${last.dangerouslyDisableSandbox ? " · dangerouslyDisableSandbox=true" : ""}${last.watchdogTriggered ? ` · watchdog killed (${last.watchdogBytesObserved ?? 0}B)` : ""}`
      : "Last bash:  none"
    return {
      kind: "output",
      text: [
        `Sandbox:    ${ctx.formatSandboxStatusLine()}`,
        receiptLine,
        "Usage: /sandbox [status|on|off]"
      ].join("\n")
    }
  },

  sessions: (_args, _raw, ctx) => ({
    kind: "output",
    text: ctx.formatSavedSessionsList()
  }),

  resume: (args) => {
    const selector = args.trim()
    return { kind: "resume", selector: selector.length > 0 ? selector : undefined }
  },

  ...(tbenchCapabilities.tbenchEnabled
    ? {
        bench: (_args: string, rawInput: string): SlashActionResult => ({
          kind: "tbench",
          rawCommand: rawInput.trim()
        })
      }
    : {}),

  fork: () => ({ kind: "fork" }),

  export: (args) => {
    const exportArgs = parseExportArgs(args)
    if (exportArgs.error) {
      return { kind: "output", text: exportArgs.error }
    }
    return {
      kind: "export",
      outputPath: exportArgs.outputPath,
      format: exportArgs.format,
      redact: exportArgs.redact,
      allSubagents: exportArgs.allSubagents,
      force: exportArgs.force
    }
  },

  compact: (args) => {
    const focus = args.trim()
    return { kind: "compact", focus: focus.length > 0 ? focus : undefined }
  },

  find: (args, _raw, ctx) => ({
    kind: "output",
    text: ctx.searchTranscript(args),
    openPicker: "find",
    searchQuery: args.trim()
  }),

  theme: (args) => {
    const target = args.trim().toLowerCase()
    if (target.length === 0) {
      return {
        kind: "output",
        text: "Usage: /theme dark | light | none | auto",
        openPicker: "theme"
      }
    }
    if (target === "dark" || target === "light" || target === "none" || target === "auto") {
      return { kind: "theme", name: target }
    }
    return {
      kind: "output",
      text: "Usage: /theme dark | light | none | auto"
    }
  },

  config: (args) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    if (parts.length === 0) {
      return { kind: "config", action: "open" }
    }
    if (parts.length >= 2) {
      return {
        kind: "config",
        action: "set",
        key: parts[0]!,
        value: parts.slice(1).join(" ")
      }
    }
    return {
      kind: "output",
      text: "Usage: /config [editorMode <normal|vim> | theme <dark|light|none|auto> | screenMode <alternate-screen|inline>]",
      openPicker: "config"
    }
  },

  vim: (args) => {
    const sub = args.trim().toLowerCase()
    if (sub === "on" || sub === "enable" || sub === "true") {
      return { kind: "vim", action: "on" }
    }
    if (sub === "off" || sub === "disable" || sub === "false") {
      return { kind: "vim", action: "off" }
    }
    if (sub === "status") {
      return { kind: "vim", action: "status" }
    }
    if (sub.length === 0) {
      return { kind: "vim", action: "toggle" }
    }
    return {
      kind: "output",
      text: "Usage: /vim [on|off|status]"
    }
  },

  tui: (args) => {
    const target = args.trim().toLowerCase()
    if (target.length === 0 || target === "status") {
      return { kind: "tui-mode" }
    }
    if (
      target === "fullscreen" ||
      target === "full" ||
      target === "alt" ||
      target === "alternate" ||
      target === "alternate-screen"
    ) {
      return { kind: "tui-mode", mode: "fullscreen" }
    }
    if (
      target === "classic" ||
      target === "split-footer" ||
      target === "split" ||
      target === "inline" ||
      target === "scrollback"
    ) {
      return { kind: "tui-mode", mode: "classic" }
    }
    return {
      kind: "output",
      text: "Usage: /tui [fullscreen | classic | split-footer]"
    }
  },

  diff: (args) => {
    const staged = args.trim() === "--staged" || args.trim() === "staged"
    return { kind: "diff", staged }
  },

  usage: (_args, _raw, ctx) => {
    const stats = ctx.getStats()
    const lines: Array<string> = [
      `Turns:           ${stats.turns}`,
      `Messages:        ${ctx.getHistoryLength()} (~${ctx.getEstimatedContextTokens().toLocaleString("en-US")} est. context tok)`,
      `Input tokens:    ${stats.totalInputTokens.toLocaleString("en-US")}`,
      `Output tokens:   ${stats.totalOutputTokens.toLocaleString("en-US")}`
    ]
    const ledger = ctx.getCostLedger?.()
    if (ledger) {
      lines.push(ledger.formatSummary())
    }
    const cacheTracker = ctx.getPromptCacheTracker?.()
    if (cacheTracker) {
      lines.push(cacheTracker.formatSummary())
    }
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  agents: (args, _raw, ctx) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    const ep = ctx.getEndpoint()
    if (sub === "model" || sub === "models") {
      const target = parts.slice(1).join(" ").trim()
      if (target.length === 0) {
        return {
          kind: "output",
          text: [
            `Default subagent model: ${ctx.getSubagentModel() ?? `inherit (${ep.model})`}`,
            cloudCapabilities.cloudEnabled
              ? "Usage: /agents model <neon | carbon | model-id | inherit>"
              : "Usage: /agents model <local-model-id | inherit>"
          ].join("\n")
        }
      }
      if (target.toLowerCase() === "inherit" || target.toLowerCase() === "default") {
        ctx.setSubagentModel(undefined)
        return {
          kind: "output",
          text: `Subagents now inherit the active main model (${ep.model}).`,
          switchedSubagentModel: ""
        }
      }
      const check = resolveSubagentEndpoint(target, ep, ctx.getCatalog(), {
        cloudAuth: ctx.getCloudAuth(),
        mode: ctx.getMode()
      })
      if (!check.ok) {
        return { kind: "output", text: check.error }
      }
      ctx.setSubagentModel(check.endpoint.model)
      return {
        kind: "output",
        text: `Default subagent model set to ${check.endpoint.model} (${check.endpoint.provider} · ${check.endpoint.baseUrl}).`,
        switchedSubagentModel: check.endpoint.model
      }
    }
    if (sub === "effort" || sub === "reasoning") {
      const target = parts.slice(1).join(" ").trim().toLowerCase()
      if (target.length === 0) {
        return {
          kind: "output",
          text: [
            `Default subagent reasoning effort: ${ctx.getSubagentEffort() ?? `inherit (${ctx.getReasoningEffort()})`}`,
            "Usage: /agents effort <off | low | medium | high | xhigh | auto | inherit>"
          ].join("\n")
        }
      }
      if (target === "inherit" || target === "default") {
        ctx.setSubagentEffort(undefined)
        return {
          kind: "output",
          text: `Subagents now inherit the active main reasoning effort (${ctx.getReasoningEffort()}).`,
          switchedSubagentEffort: ""
        }
      }
      const decoded = Schema.decodeUnknownOption(ReasoningEffortProfile)(target)
      if (Option.isSome(decoded)) {
        ctx.setSubagentEffort(decoded.value)
        return {
          kind: "output",
          text: `Default subagent reasoning effort set to ${decoded.value}.`,
          switchedSubagentEffort: decoded.value
        }
      }
      return {
        kind: "output",
        text: `Invalid subagent reasoning effort '${target}'. Usage: /agents effort off | low | medium | high | xhigh | auto | inherit`
      }
    }
    const cloudSubModels = cloudCapabilities.cloudEnabled
      ? ctx.getAvailableCloudSubagentModels()
      : []
    const cloudLine =
      cloudSubModels.length > 0
        ? `Cloud models ready for subagents: ${cloudSubModels.join(", ")}`
        : "Cloud subagent models (Neon & Carbon): run /login to unlock via OpenAgents Cloud"
    const customProfiles = ctx.getCustomAgentProfiles?.() ?? []
    const customSection = formatCustomAgentProfilesSection(customProfiles)
    const lines = [
      'Built-in subagent profiles (via the `agent` tool, parallelizable, optional `isolation: "worktree"`):',
      "  explore    Read-only codebase researcher (`read`, `list`, `glob`, `grep`, `env_info`, read-only MCP)",
      "  plan       Read-only architecture & implementation planner",
      "  general    Autonomous worker with full read/write/shell + MCP workspace tools",
      "  fork       Cache-exact context fork inheriting parent prompt & conversation history",
      "  verify     Independent clean-room verifier (`read`, `glob`, `grep`, `bash`, MCP — no edits)",
      "  past_chat  Read-only session transcript archaeologist"
    ]
    if (customSection.length > 0) {
      lines.push("", customSection)
    }
    lines.push(
      "",
      `Default subagent model:  ${ctx.getSubagentModel() ?? `inherit (${ep.model})`}`,
      `Default subagent effort: ${ctx.getSubagentEffort() ?? `inherit (${ctx.getReasoningEffort()})`}`,
      ...(cloudCapabilities.cloudEnabled ? [cloudLine] : []),
      cloudCapabilities.cloudEnabled
        ? "Configure with: /agents model <neon|carbon|id|inherit>  ·  /agents effort <off|low|medium|high|xhigh|auto|inherit>"
        : "Configure with: /agents model <local-model-id|inherit>  ·  /agents effort <off|low|medium|high|xhigh|auto|inherit>"
    )
    return {
      kind: "output",
      text: lines.join("\n")
    }
  },

  coordinator: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Coordinator Mode is ${ctx.isCoordinatorMode() ? "ON" : "OFF"}. Toggle with /coordinator [on|off|status].`
      }
    }
    if (arg.length > 0 && arg !== "on" && arg !== "enable" && arg !== "off" && arg !== "disable") {
      return {
        kind: "output",
        text: "Usage: /coordinator [on|off|status]"
      }
    }
    const shouldEnable =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isCoordinatorMode()
    const effective = ctx.setCoordinatorMode(shouldEnable)
    return {
      kind: "coordinator-changed",
      enabled: effective,
      text: effective
        ? "Coordinator Mode enabled — 4-phase orchestration active (`edit`, `write`, `bash` stripped from leader; use `agent`, `send_message`, `list_agents`, and read-only tools)."
        : "Coordinator Mode disabled — direct workspace tools restored on leader."
    }
  },

  persistent: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Persistent mode is ${ctx.isPersistentMode() ? "ON" : "OFF"}. Toggle with /persistent.`
      }
    }
    const shouldEnable =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isPersistentMode()
    if (shouldEnable) {
      ctx.enablePersistentMode()
      return {
        kind: "persistent-changed",
        enabled: true,
        text: "Persistent mode enabled — agent will proactively close open loops, verify results, and continue across turns. Run /persistent again to disable."
      }
    }
    const res = ctx.disablePersistentMode()
    const restoredSuffix =
      res.restoredEffort !== undefined ? ` (restored effort: ${res.restoredEffort})` : ""
    return {
      kind: "persistent-changed",
      enabled: false,
      text: `Persistent mode disabled${restoredSuffix}.`
    }
  },

  rsi: (args, _raw, ctx) => {
    const rsiStore = ctx.getRsiStore()
    const cmd = parseRsiCommand(args)
    if (cmd.kind === "help") {
      return { kind: "output", text: RSI_USAGE }
    }
    if (cmd.kind === "invalid") {
      return { kind: "output", text: cmd.message }
    }
    if (cmd.kind === "clear") {
      const existed = rsiStore.getLoop() !== undefined
      rsiStore.clear()
      return {
        kind: "output",
        text: existed ? "Cleared session RSI loop." : "No active RSI loop to clear."
      }
    }
    if (cmd.kind === "status-or-onboard") {
      const existing = rsiStore.getLoop()
      if (existing) {
        return { kind: "output", text: formatRsiSummary(existing) }
      }
      return {
        kind: "rsi-run",
        prompt: cloudCapabilities.cloudEnabled
          ? "Start guided OpenAgents RSI onboarding for this workspace: inspect the repository, propose a 3-split Dev/Confirm/Vault benchmark and reproducible verification command, explain the Cloud USD credit cap ($25.00 default, $5.00 reserve floor), and ask me to confirm the objective or run `/rsi <objective>`."
          : "Start guided local Psionic RSI onboarding for this workspace: inspect the repository, propose a 3-split Dev/Confirm/Vault benchmark and reproducible local verification command, suggest a local `--budget <tokens>` limit, and ask me to confirm the objective or run `/rsi <objective>`.",
        notice: cloudCapabilities.cloudEnabled
          ? "Starting guided OpenAgents RSI onboarding…"
          : "Starting guided local Psionic RSI onboarding…"
      }
    }
    if (cmd.kind === "status") {
      const existing = rsiStore.getLoop()
      const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return { kind: "rsi-cloud-action", verb: "status", loopRef: cloudRef }
      }
      return { kind: "output", text: formatRsiSummary(existing) }
    }
    if (cmd.kind === "scorecard") {
      const existing = rsiStore.getLoop()
      const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return { kind: "rsi-cloud-action", verb: "scorecard", loopRef: cloudRef }
      }
      return { kind: "output", text: formatRsiScorecard(existing) }
    }
    if (cmd.kind === "pause") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        if (existing) rsiStore.setStatus("paused")
        return {
          kind: "rsi-cloud-action",
          verb: "pause",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return { kind: "output", text: "No active RSI loop to pause." }
      }
      rsiStore.setStatus("paused")
      return { kind: "output", text: `Paused RSI loop (${existing.loopId}): ${existing.objective}` }
    }
    if (cmd.kind === "resume") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        if (existing) rsiStore.setStatus("active")
        return {
          kind: "rsi-cloud-action",
          verb: "resume",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return {
          kind: "output",
          text: "No RSI loop to resume. Start one with `/rsi <objective>`."
        }
      }
      ctx.enablePersistentMode()
      const resumed = rsiStore.setStatus("active") ?? existing
      return {
        kind: "rsi-run",
        prompt: buildRsiContinuationPrompt(resumed),
        loop: resumed,
        notice: `Resumed RSI loop (${resumed.loopId}): ${resumed.objective}`
      }
    }
    if (cmd.kind === "run-shift") {
      const existing = rsiStore.getLoop()
      if (cloudCapabilities.cloudEnabled && (cmd.loopRef || existing?.mode === "cloud")) {
        return {
          kind: "rsi-cloud-action",
          verb: "run_shift",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId
        }
      }
      if (!existing) {
        return {
          kind: "output",
          text: cloudCapabilities.cloudEnabled
            ? "No active RSI loop. Start one with `/rsi <objective>` or pass a Cloud loop ID (`/rsi run-shift <loop-id>`)."
            : "No active RSI loop. Start a local RSI loop with `/rsi <objective>`."
        }
      }
      return {
        kind: "rsi-run",
        prompt: buildRsiSingleShiftPrompt(existing),
        loop: existing,
        notice: `Running bounded 5-stage RSI shift on ${existing.loopId}…`
      }
    }
    if (cmd.kind === "cap") {
      if (!cloudCapabilities.cloudEnabled) {
        return {
          kind: "output",
          text: "Cloud USD credit caps are not included in Psionic Code v0.2 (local Psionic build). Use `/rsi --budget <tokens> <objective>` for local token budgets."
        }
      }
      const existing = rsiStore.getLoop()
      if (existing) {
        rsiStore.setCapUsdMicros(cmd.capUsdMicros)
      }
      if (cmd.loopRef || existing?.cloudLoopId) {
        return {
          kind: "rsi-cloud-action",
          verb: "set_cap",
          loopRef: cmd.loopRef ?? existing?.cloudLoopId,
          capUsdMicros: cmd.capUsdMicros,
          capFormatted: cmd.capFormatted
        }
      }
      return {
        kind: "output",
        text: existing
          ? `Updated RSI loop (${existing.loopId}) USD credit cap to ${cmd.capFormatted} ($5.00 reserve floor preserved).`
          : `No active RSI loop yet. Pass a Cloud loop ref (\`/rsi cap ${cmd.capFormatted} <loop-id>\`) or start a loop with \`/rsi --cap ${cmd.capFormatted} <objective>\`.`
      }
    }
    if (cmd.kind === "mine") {
      const useCloudMine = cloudCapabilities.cloudEnabled && cmd.cloud
      return {
        kind: "rsi-run",
        prompt: buildRsiMinePrompt(cmd.source, cmd.sourcePath, useCloudMine),
        notice: `Mining 3-split Dev/Confirm/Vault RSI benchmark from ${cmd.source}${useCloudMine ? " (Cloud)" : " (local)"}…`
      }
    }
    if (!cloudCapabilities.cloudEnabled && cmd.cloud) {
      return {
        kind: "output",
        text: "Cloud RSI (`--cloud`) is not included in Psionic Code v0.2 (local Psionic build). Re-run without `--cloud` for local RSI."
      }
    }
    ctx.enablePersistentMode()
    const created = rsiStore.createLoop({
      objective: cmd.objective,
      mode: cloudCapabilities.cloudEnabled && cmd.cloud ? "cloud" : "local",
      benchmarkCmd: cmd.benchmarkCmd,
      direction: cmd.direction,
      capUsdMicros: cmd.capUsdMicros,
      tokenBudget: cmd.tokenBudget,
      activeLever: cmd.lever
    })
    return {
      kind: "rsi-run",
      prompt: buildRsiStartPrompt(created),
      loop: created,
      notice: `Started RSI loop (${created.loopId} · ${created.mode} · lever ${created.activeLever}): ${created.objective}`
    }
  },

  goal: (args, _raw, ctx) => {
    const goalStore = ctx.getGoalStore()
    const rawArgs = args.trim()
    if (rawArgs.length === 0 || rawArgs.toLowerCase() === "status") {
      const existing = goalStore.getGoal()
      return {
        kind: "output",
        text: existing ? formatGoalSummary(existing) : `No active goal.\n${GOAL_USAGE}`
      }
    }
    const lower = rawArgs.toLowerCase()
    if (lower === "clear") {
      const cleared = goalStore.clearGoal()
      return {
        kind: "output",
        text: cleared ? "Cleared thread goal." : "No thread goal to clear."
      }
    }
    if (lower === "pause") {
      const existing = goalStore.getGoal()
      if (!existing) {
        return { kind: "output", text: "No active goal to pause." }
      }
      if (existing.status === "budget_limited") {
        return {
          kind: "output",
          text: "Goal is already budget_limited (takes precedence over paused)."
        }
      }
      goalStore.setStatus("paused")
      return { kind: "output", text: `Paused goal: ${existing.objective}` }
    }
    if (lower === "resume") {
      const existing = goalStore.getGoal()
      if (!existing) {
        return { kind: "output", text: "No goal to resume. Start one with /goal <objective>." }
      }
      ctx.enablePersistentMode()
      const resumed = goalStore.setStatus("active") ?? existing
      return {
        kind: "goal-run",
        prompt: buildGoalContinuationPrompt(resumed),
        goal: resumed,
        notice: `Resumed goal (${resumed.goalId}): ${resumed.objective}`
      }
    }
    if (lower === "edit" || lower.startsWith("edit ")) {
      const nextObjective = rawArgs.slice(4).trim()
      if (nextObjective.length === 0) {
        return { kind: "output", text: "Usage: /goal edit <new objective>" }
      }
      const updated = goalStore.editObjective(nextObjective)
      if (!updated) {
        return {
          kind: "output",
          text: "No goal exists to edit. Start one with /goal <objective>."
        }
      }
      if (updated.status === "active") {
        ctx.enablePersistentMode()
        return {
          kind: "goal-run",
          prompt: buildGoalObjectiveUpdatedPrompt(updated),
          goal: updated,
          notice: `Updated goal objective: ${updated.objective}`
        }
      }
      return { kind: "output", text: `Updated goal objective: ${updated.objective}` }
    }

    let tokenBudget: number | undefined
    let objectiveText = rawArgs
    const budgetMatch = /^--budget\s+(\S+)\s+([\s\S]+)$/.exec(rawArgs)
    if (budgetMatch) {
      const parsedBudget = parseGoalBudget(budgetMatch[1])
      if (parsedBudget === undefined) {
        return {
          kind: "output",
          text: `Invalid goal token budget '${budgetMatch[1]}'. Example: /goal --budget 200k Fix failing tests`
        }
      }
      tokenBudget = parsedBudget
      objectiveText = (budgetMatch[2] ?? "").trim()
    }

    ctx.enablePersistentMode()
    const created = goalStore.createGoal(objectiveText, tokenBudget)
    const budgetSuffix =
      created.tokenBudget !== undefined
        ? ` · budget: ${created.tokenBudget.toLocaleString("en-US")} tok`
        : ""
    return {
      kind: "goal-run",
      prompt: `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`,
      goal: created,
      notice: `Goal started (${created.goalId}${budgetSuffix}): ${created.objective}`
    }
  },

  mcp: (args) => {
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub) {
      return { kind: "mcp", action: "status", interactive: true }
    }
    if (sub === "status" || sub === "list") {
      return { kind: "mcp", action: "status", interactive: false }
    }
    if (sub === "connect" || sub === "reconnect") {
      return { kind: "mcp", action: "connect", target: parts[1] ?? "all" }
    }
    if (sub === "disconnect" || sub === "stop") {
      return { kind: "mcp", action: "disconnect", target: parts[1] ?? "all" }
    }
    if (sub === "refresh" || sub === "reload") {
      return { kind: "mcp", action: "refresh" }
    }
    return {
      kind: "output",
      text: "Usage: /mcp [status | connect <name|all> | disconnect <name|all> | refresh]"
    }
  },

  todos: (_args, _raw, ctx) => ({
    kind: "output",
    text: ctx.getTodoStore().formatList()
  }),

  tasks: (args, _raw, ctx) => {
    const runtime = ctx.getTaskRuntime()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return { kind: "output", text: runtime.formatTaskList() }
    }
    if (sub === "tail" || sub === "log" || sub === "output") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /tasks tail <taskId>" }
      }
      const delta = runtime.readTaskOutputDelta(targetId)
      if (!delta) {
        return { kind: "output", text: `Unknown background task '${targetId}'.` }
      }
      const body =
        delta.content.trim().length > 0
          ? delta.content.trimEnd()
          : `(no new output since offset ${delta.offset}; status=${delta.status}, size=${delta.totalSize}B)`
      return {
        kind: "output",
        text: [`Task ${delta.taskId} [${delta.status}] (${delta.outputFile}):`, body].join("\n")
      }
    }
    if (sub === "stop" || sub === "kill" || sub === "cancel") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /tasks stop <taskId>" }
      }
      const existing = runtime.getTask(targetId)
      if (!existing) {
        return { kind: "output", text: `Unknown background task '${targetId}'.` }
      }
      void Effect.runPromise(runtime.stopTask(targetId))
      return {
        kind: "output",
        text: `Stopping background task ${existing.id} (${existing.kind}: ${existing.label}).`
      }
    }
    return {
      kind: "output",
      text: "Usage: /tasks [list | tail <taskId> | stop <taskId>]"
    }
  },

  cron: (args, _raw, ctx) => {
    const scheduler = ctx.getCronScheduler?.()
    if (!scheduler) {
      return { kind: "output", text: "Cron scheduler is not available in this session." }
    }
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return { kind: "output", text: scheduler.formatList() }
    }
    if (sub === "delete" || sub === "del" || sub === "rm" || sub === "remove") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /cron delete <id>" }
      }
      const res = scheduler.deleteTask(targetId)
      if (!res.ok || !res.deleted) {
        return { kind: "output", text: res.error ?? `Scheduled task '${targetId}' not found.` }
      }
      return {
        kind: "output",
        text: `Deleted scheduled ${res.deleted.scope} task ${res.deleted.id} (${res.deleted.expression}).`
      }
    }
    return {
      kind: "output",
      text: "Usage: /cron [list | delete <id>]"
    }
  },

  workflows: (args, _raw, ctx) => {
    const workflowsDir = ctx.getWorkflowsDir()
    const parts = args
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0)
    const sub = parts[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: formatWorkflowRunsList(listWorkflowRuns({ workflowsDir }))
      }
    }
    if (sub === "inspect" || sub === "show" || sub === "view") {
      const targetId = parts[1]?.trim()
      if (!targetId) {
        return { kind: "output", text: "Usage: /workflows inspect <runId>" }
      }
      const inspection = inspectWorkflowRun(targetId, { workflowsDir })
      if (!inspection) {
        return { kind: "output", text: `Workflow run '${targetId}' not found.` }
      }
      return { kind: "output", text: formatWorkflowRunInspection(inspection) }
    }
    if (sub.startsWith("wf_")) {
      const inspection = inspectWorkflowRun(parts[0]!.trim(), { workflowsDir })
      if (!inspection) {
        return { kind: "output", text: `Workflow run '${parts[0]}' not found.` }
      }
      return { kind: "output", text: formatWorkflowRunInspection(inspection) }
    }
    return {
      kind: "output",
      text: "Usage: /workflows [list | inspect <runId>]"
    }
  },

  decision: (args, _raw, ctx) => {
    const raw = args.trim()
    const parts = raw.length > 0 ? raw.split(/\s+/) : []
    const sub = (parts[0] ?? "status").toLowerCase()
    const decisionStore = ctx.getDecisionStore()
    if (sub === "status") {
      return {
        kind: "output",
        text: formatDecisionStatus(
          ctx.getDecisionSettings(),
          ctx.getLastDecisionEndpoint(),
          decisionStore.getReceipts()
        )
      }
    }
    if (sub === "on" || sub === "enable") {
      ctx.setDecisionSettings({ enabled: true })
      return { kind: "output", text: "Nemotron-3.5-Decision gate enabled." }
    }
    if (sub === "off" || sub === "disable") {
      ctx.setDecisionSettings({ enabled: false })
      return { kind: "output", text: "Nemotron-3.5-Decision gate disabled." }
    }
    if (sub === "layout") {
      const arg = (parts[1] ?? "").toLowerCase()
      if (arg === "accuracy" || arg === "state_sees_own_question") {
        ctx.setDecisionSettings({ layout: "state_sees_own_question" })
        return { kind: "output", text: "Decision layout set to accuracy (state_sees_own_question)." }
      }
      if (arg === "throughput" || arg === "packed" || arg === "state_sees_no_questions") {
        ctx.setDecisionSettings({ layout: "state_sees_no_questions" })
        return {
          kind: "output",
          text: "Decision layout set to throughput (state_sees_no_questions)."
        }
      }
      if (arg === "all" || arg === "state_sees_all_questions") {
        ctx.setDecisionSettings({ layout: "state_sees_all_questions" })
        return { kind: "output", text: "Decision layout set to all (state_sees_all_questions)." }
      }
      return { kind: "output", text: DECISION_USAGE }
    }
    if (sub === "url") {
      const targetUrl = parts[1]?.trim()
      if (!targetUrl) return { kind: "output", text: DECISION_USAGE }
      if (targetUrl.toLowerCase() === "clear" || targetUrl.toLowerCase() === "auto") {
        ctx.setDecisionSettings({ explicitBaseUrl: undefined })
        return { kind: "output", text: "Cleared explicit decision URL (will auto-discover)." }
      }
      try {
        assertLocalPsionicEndpointUrl(targetUrl, { context: "/decision url" })
      } catch (err) {
        return {
          kind: "output",
          text: err instanceof Error ? err.message : String(err)
        }
      }
      ctx.setDecisionSettings({ explicitBaseUrl: targetUrl })
      return { kind: "output", text: `Decision endpoint URL set to ${targetUrl}.` }
    }
    if (sub === "receipts") {
      const receipts = decisionStore.getReceipts()
      if (receipts.length === 0) {
        return { kind: "output", text: "No decision receipts recorded in this session yet." }
      }
      const lines = receipts
        .slice(-12)
        .map(
          (r) =>
            `${r.id} · ${r.kind} -> ${r.verdict} (${r.fallback ? "fallback" : `${r.model} · ${r.layout} · ${Math.round(r.latencyMs)}ms`})`
        )
      return { kind: "output", text: lines.join("\n") }
    }
    if (sub === "trace") {
      return {
        kind: "output",
        text: formatPolicyTraceTable(decisionStore.getManifest(), decisionStore.getSpans())
      }
    }
    if (sub === "manifest") {
      return {
        kind: "output",
        text: formatPolicyManifestSummary(decisionStore.getManifest())
      }
    }
    return { kind: "output", text: DECISION_USAGE }
  },

  permissions: (args, _raw, ctx) => {
    const target = args.trim()
    if (target.length === 0) {
      return {
        kind: "output",
        text: [
          `Permission mode: ${formatPermissionModeLabel(ctx.getPermissionMode())}`,
          formatPermissionRulesSummary(ctx.getPermissionRules()),
          "Usage: /permissions auto | plan | ask | manual | acceptEdits | dontAsk | bypassPermissions   (alias: /perm, or Shift+Tab)"
        ].join("\n")
      }
    }
    const parsedMode = parseAgentPermissionMode(target)
    if (parsedMode !== undefined) {
      ctx.setPermissionMode(parsedMode)
      const effective = ctx.getPermissionMode()
      return {
        kind: "permission-changed",
        mode: effective,
        text: `Permission mode set to ${formatPermissionModeLabel(effective)}.`
      }
    }
    return {
      kind: "output",
      text: `Invalid permission mode '${target}'. Use: /permissions auto | plan | ask | manual | acceptEdits | dontAsk | bypassPermissions`
    }
  },

  hooks: (args, _raw, ctx) => {
    const sub = args.trim().toLowerCase()
    if (sub.length === 0 || sub === "status" || sub === "list") {
      return {
        kind: "output",
        text: ctx.formatHooksStatus()
      }
    }
    if (sub === "reload") {
      const reloaded = ctx.reloadHooks()
      const fileNote =
        reloaded.loadedFiles.length > 0
          ? ` from ${reloaded.loadedFiles.join(", ")}`
          : ""
      return {
        kind: "output",
        text: `Reloaded hooks snapshot v${reloaded.version}: ${reloaded.previousCount} -> ${reloaded.nextCount} active hook${reloaded.nextCount === 1 ? "" : "s"}${fileNote}.`
      }
    }
    return {
      kind: "output",
      text: "Usage: /hooks [status|reload]"
    }
  },

  checkpoint: (args) => {
    const label = args.trim()
    return { kind: "checkpoint-save", label: label.length > 0 ? label : undefined }
  },

  checkpoints: () => ({ kind: "checkpoint-list" }),

  rewind: (args, _raw, ctx) => {
    const cmd = parseRewindArgs(args)
    if (cmd.kind === "help") {
      return { kind: "output", text: REWIND_USAGE }
    }
    if (cmd.kind === "error") {
      return { kind: "output", text: cmd.message }
    }
    if (cmd.kind === "list") {
      return { kind: "output", text: ctx.getTurnSnapshots().formatTurnList(ctx.cwd) }
    }
    if (cmd.kind === "checkpoint") {
      return {
        kind: "checkpoint-undo",
        checkpointId: cmd.checkpointId,
        mode: cmd.mode
      }
    }
    if (
      ctx.getTurnSnapshots().count() === 0 &&
      !cmd.explicitTarget &&
      cmd.mode !== "conversation-only"
    ) {
      return { kind: "checkpoint-undo", checkpointId: undefined, mode: cmd.mode }
    }
    const res = ctx.rewind({ selector: cmd.selector, mode: cmd.mode })
    return {
      kind: "rewind",
      mode: res.mode,
      ok: res.ok,
      text: res.message,
      targetTurn: res.targetTurn,
      rewoundTurns: res.rewoundTurns,
      restoredFiles: res.restoredFiles,
      removedFiles: res.removedFiles
    }
  },

  skills: (_args, _raw, ctx) => ({
    kind: "output",
    text: formatSkillsAndCommandsList(ctx.getSkills(), ctx.getCustomCommands())
  }),

  "reload-plugins": (_args, _raw, ctx) => {
    if (!ctx.reloadPlugins) {
      return { kind: "output", text: "Plugin reloading is not available in this session." }
    }
    const summary = ctx.reloadPlugins()
    const lines: Array<string> = [
      `Reloaded plugins (v${summary.version}): ${summary.plugins.length} active, ${summary.rejected.length} rejected.`,
      `Hot-swapped: ${summary.counts.commands} command(s), ${summary.counts.skills} skill(s), ${summary.counts.agents} agent(s), ${summary.counts.hooks} hook(s), ${summary.counts.mcpServers} MCP server(s), ${summary.counts.lspServers} LSP server(s), ${summary.counts.outputStyles} output style(s).`
    ]
    if (summary.plugins.length > 0) {
      lines.push("Loaded plugins:")
      for (const p of summary.plugins) {
        lines.push(`  • ${p.name}@${p.version} [${p.layer}]${p.description ? ` — ${p.description}` : ""}`)
      }
    }
    if (summary.rejected.length > 0) {
      lines.push("Rejected plugins:")
      for (const r of summary.rejected) {
        lines.push(`  • ${r.name} [${r.layer} · ${r.code}] — ${r.reason}`)
      }
    }
    return { kind: "output", text: lines.join("\n") }
  },

  "output-style": (args, _raw, ctx) => {
    const styles = ctx.getOutputStyles?.() ?? []
    const active = ctx.getActiveOutputStyle?.() ?? "default"
    const target = args.trim()
    const lower = target.toLowerCase()
    if (lower.length === 0 || lower === "list" || lower === "status") {
      return {
        kind: "output",
        text: formatOutputStylesList(styles, active)
      }
    }
    if (!ctx.setOutputStyle) {
      return { kind: "output", text: "Output style switching is not available in this session." }
    }
    const normalized = lower === "reset" || lower === "off" ? "default" : target
    const res = ctx.setOutputStyle(normalized)
    return { kind: "output", text: res.message }
  },

  memory: (args, _raw, ctx) => {
    const text = handleMemorySlashCommand(ctx.getMemoryStore(), args, ctx.getWorkspaceSessionId())
    const verb = args.trim().split(/\s+/)[0]?.toLowerCase() ?? ""
    if (verb === "remember" || verb === "revise" || verb === "forget") {
      ctx.refreshMemoryPromptSection?.()
    }
    return {
      kind: "output",
      text
    }
  },

  codemode: (args, _raw, ctx) => {
    const arg = args.trim().toLowerCase()
    if (arg === "status") {
      return {
        kind: "output",
        text: `Code Mode (\`${EXECUTE_BATCH_TOOL_NAME}\`) is ${ctx.isCodeModeEnabled() ? "ON" : "OFF"}. Toggle with /codemode [on|off].`
      }
    }
    const next =
      arg === "on" || arg === "enable"
        ? true
        : arg === "off" || arg === "disable"
          ? false
          : !ctx.isCodeModeEnabled()
    ctx.setCodeModeEnabled(next)
    return {
      kind: "output",
      text: next
        ? `Code Mode enabled — programmatic \`${EXECUTE_BATCH_TOOL_NAME}\` is now registered (every inner tool call remains gated by session permissions).`
        : `Code Mode disabled — \`${EXECUTE_BATCH_TOOL_NAME}\` removed from active tools.`
    }
  },

  trust: (args, _raw, ctx) => {
    const sub = (args.trim().split(/\s+/)[0] ?? "status").toLowerCase()
    if (sub === "" || sub === "status") {
      return {
        kind: "output",
        text: ctx.formatWorkspaceTrustStatus()
      }
    }
    if (sub === "grant" || sub === "allow" || sub === "on") {
      const res = ctx.grantWorkspaceTrust()
      return {
        kind: "trust-changed",
        trusted: res.trusted,
        canonicalPath: res.canonicalPath,
        text: res.text
      }
    }
    if (sub === "revoke" || sub === "deny" || sub === "off") {
      const res = ctx.revokeWorkspaceTrust()
      return {
        kind: "trust-changed",
        trusted: res.trusted,
        canonicalPath: res.canonicalPath,
        text: res.text
      }
    }
    return {
      kind: "output",
      text: "Usage: /trust [status|grant|revoke]"
    }
  },

  ...(cloudCapabilities.remoteEnabled
    ? {
        "remote-control": (args: string, _raw: string, ctx: CommandSessionAdapter): SlashActionResult => {
          const sub = (args.trim().split(/\s+/)[0] ?? "status").toLowerCase()
          if (sub === "" || sub === "status") {
            return {
              kind: "output",
              text:
                ctx.formatRemoteControlStatus?.() ??
                "Remote Control: OFF (start with /remote-control start)"
            }
          }
          if (sub === "start" || sub === "on" || sub === "enable") {
            return {
              kind: "output",
              text:
                ctx.startRemoteControl?.() ??
                "Remote control bridge is not available in this session."
            }
          }
          if (sub === "stop" || sub === "off" || sub === "disable") {
            return {
              kind: "output",
              text:
                ctx.stopRemoteControl?.() ??
                "Remote control bridge is not available in this session."
            }
          }
          return {
            kind: "output",
            text: "Usage: /remote-control [status|start|stop]"
          }
        }
      }
    : {})
}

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

  constructor(options: {
    readonly builtins?: ReadonlyArray<CommandDescriptor> | undefined
    readonly customCommands?: ReadonlyArray<DiscoveredCustomCommand> | undefined
    readonly skills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  } = {}) {
    const builtins = options.builtins ?? BUILTIN_COMMANDS
    for (const descriptor of builtins) {
      const handler = BUILTIN_COMMAND_HANDLERS[descriptor.name]
      if (!handler) {
        throw new Error(`Missing built-in command handler for '/${descriptor.name}'`)
      }
      this.register({
        descriptor,
        source: "builtin",
        execute: handler
      })
    }

    for (const cmd of options.customCommands ?? []) {
      const key = cmd.name.toLowerCase()
      if (this.byKey.has(key)) continue
      const scopeTag = cmd.pluginName ? `plugin:${cmd.pluginName}` : `custom:${cmd.scope}`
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

    for (const skill of options.skills ?? []) {
      if (skill.userInvocable === false) continue
      const key = skill.name.toLowerCase()
      if (this.byKey.has(key)) continue
      const scopeTag = skill.pluginName
        ? `plugin:${skill.pluginName}`
        : `skill:${skill.scope}`
      const forkSuffix = skill.context === "fork" ? " · fork" : ""
      this.register({
        descriptor: {
          name: skill.name,
          kind: "prompt",
          description: `${(skill.description || skill.name).slice(0, 64)} [${scopeTag}${forkSuffix}]`,
          argumentHint: skill.argumentHint ?? "[prompt]"
        },
        source: "skill",
        execute: (args, _raw, ctx) => {
          const body = readSkillBody(skill)
          const expanded = expandSkillPrompt(skill, args)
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

  dispatch(rawInput: string, ctx: CommandSessionAdapter): SlashActionResult {
    const parsed = parseSlashCommand(rawInput, {
      knownCommandNames: this.knownNames
    })
    if (!parsed) {
      return { kind: "prompt", prompt: rawInput.trim() }
    }
    const entry = this.resolve(parsed.name)
    if (!entry) {
      return {
        kind: "output",
        text: `Unknown command '/${parsed.name}'. Type /help for available commands.`
      }
    }
    return entry.execute(parsed.args, rawInput, ctx, this)
  }
}
