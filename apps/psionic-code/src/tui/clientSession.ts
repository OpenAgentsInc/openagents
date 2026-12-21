/**
 * `clientSession.ts` — Thin-Client `TuiSessionController` driving `PsionicClient` over
 * `ServerConnection.resolve` (`~/.openagents/psionic-code/service.json` or `0-TCP ServerFetch`).
 *
 * Zero imports from `src/chat/session.ts`, `src/chat/turnLoop.ts`, `src/chat/compaction.ts`,
 * `src/chat/subagent.ts`, `src/chat/turnSnapshots.ts`, `src/runtime/taskRuntime.ts`,
 * `src/server/*`, or `@openagentsinc/agent/psionic-engine`.
 */
import fs from "node:fs"
import path from "node:path"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  ServerConnection,
  makeSharedEvents,
  type PsionicClientShape,
  type SharedEventsHandle
} from "@openagentsinc/agent/client/index.ts"
import type { SessionSummaryInfo, SessionTaskSummary } from "@openagentsinc/agent/protocol/index.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import { calculateContextBreakdown, type ContextBreakdownReport } from "../chat/contextBreakdown.ts"
import {
  GoalStore,
  buildGoalBudgetLimitPrompt,
  buildGoalContinuationPrompt,
  buildPersistentFollowUpPrompt
} from "../chat/goalMode.ts"
import {
  discoverWorkspaceInstructions,
  type DiscoveredInstructionFile
} from "../chat/instructions.ts"
import {
  normalizeToolApprovalDecision,
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type PermissionRule
} from "../chat/permissions.ts"
import { selectNextPrimaryModel, type CyclePrimaryModelResult } from "../chat/primaryModelCycle.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  ChatProviderError,
  ChatTurnEvent,
  matchCatalogModel,
  optionToEndpoint,
  resolveCanonicalLocalPsionicEndpoint,
  streamChatTurn,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode
} from "../chat/provider.ts"
import {
  RsiLoopStore,
  buildRsiBudgetLimitPrompt,
  buildRsiContinuationPrompt
} from "../chat/rsiMode.ts"
import type { LoadedSession, SessionTranscriptWriter } from "../chat/transcript.ts"
import { parseSlashCommand, type CommandDescriptor } from "../contracts/command.ts"
import { makeAgentId, makeSessionId, makeTaskId, type AgentId, type SessionId } from "../contracts/ids.ts"
import {
  resolveModelContextWindowTokens,
  type AutonomousContinuationStepView,
  type BackgroundTaskKind,
  type ChatSessionStatsView,
  type RewindMode,
  type SubagentRecordView,
  type SubagentRegistryView,
  type TaskRuntimeView,
  type TaskState,
  type TuiSessionController,
  type TurnDiffStats,
  type TurnRewindResult,
  type TurnSnapshotStoreView,
  type TurnSnapshotSummary
} from "../contracts/sessionView.ts"
import { runDoctorChecks, type DoctorReport } from "../modes/doctorCli.ts"
import { discoverOutputStyles, findOutputStyle, type OutputStyleDefinition } from "../outputStyles/loader.ts"
import { loadSettingsCascade, type SettingsCascadeResult, type SettingsWarning } from "../runtime/settingsCascade.ts"
import { discoverSkills, expandHomePrefix, type DiscoveredSkillEntry } from "../skills/discovery.ts"
import { buildDefaultPolicyManifest, type PolicyManifest } from "../systemone/manifest.ts"
import type { SessionAccentColor } from "../tools/configTool.ts"
import { TaskDagStore } from "../tools/taskDagTools.ts"
import { TodoItemSchema, TodoStore, type TodoItem } from "../tools/extraTools.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  getHostActiveCommandDescriptors,
  getHostActiveSlashCommandDescriptors
} from "../plugins/coreCommandContributors.ts"
import { getSlashCommandOwnerPluginId } from "../plugins/corePluginContributors.ts"
import type { UiEffectRunner } from "./uiEffectRunner.ts"

export interface ClientServerBridgeLike {
  readonly client: PsionicClientShape
  readonly sharedEvents: SharedEventsHandle
  readonly inProcess?: boolean | undefined
  readonly getRawSession?: ((sessionID: string) => unknown) | undefined
  readonly ensureSession?: ((input?: {
    readonly sessionID?: string | undefined
    readonly cwd?: string | undefined
    readonly model?: string | undefined
    readonly provider?: string | undefined
    readonly baseUrl?: string | undefined
    readonly protocol?: string | undefined
    readonly contextLimit?: number | undefined
    readonly systemPrompt?: string | undefined
    readonly permissionMode?: string | undefined
    readonly reasoningEffort?: string | undefined
  }) => Promise<SessionSummaryInfo>) | undefined
  readonly close: () => Promise<void>
}

export interface ConnectTuiClientSessionOptions {
  readonly uiEffectRunner: UiEffectRunner<never>
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly mode: ExecutionMode
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly reasoningEffort: ReasoningEffortProfile
  readonly subagentModel?: string | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly persistentMode?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined
  readonly maxGoalContinuations?: number | undefined
  readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined
  readonly prefersReducedMotion?: boolean | undefined
  readonly trustedWorkspace: boolean
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly transcriptWriter?: SessionTranscriptWriter | undefined
  readonly serverBridge?: ClientServerBridgeLike | undefined
  readonly bootLocalPsionicModel?: TuiSessionController["bootLocalPsionicModel"] | undefined
  readonly ensureLocalPsionicPort?: TuiSessionController["ensureLocalPsionicPort"] | undefined
}

function normalizeTaskKind(raw: string): BackgroundTaskKind {
  if (
    raw === "local_bash" ||
    raw === "local_agent" ||
    raw === "mcp_task" ||
    raw === "systemone_review" ||
    raw === "local_workflow"
  ) {
    return raw
  }
  return "local_bash"
}

function mapSummaryTaskToState(t: SessionTaskSummary, ownerAgentId: AgentId): TaskState {
  const kind = normalizeTaskKind(t.kind)
  const base = {
    id: makeTaskId(t.id),
    status: t.status,
    label: t.label,
    ownerAgentId,
    outputFile: t.outputFile,
    outputOffset: 0,
    startedAt: t.startedAt,
    notified: t.status !== "running",
    ...(t.finishedAt !== undefined ? { finishedAt: t.finishedAt } : {}),
    ...(t.exitCode !== undefined ? { exitCode: t.exitCode } : {}),
    ...(t.error !== undefined ? { error: t.error } : {}),
    ...(t.pid !== undefined ? { pid: t.pid } : {})
  }
  switch (kind) {
    case "local_agent":
      return { ...base, kind: "local_agent" }
    case "mcp_task":
      return { ...base, kind: "mcp_task" }
    case "systemone_review":
      return { ...base, kind: "systemone_review" }
    case "local_workflow":
      return { ...base, kind: "local_workflow" }
    case "local_bash":
      return { ...base, kind: "local_bash" }
  }
}

export function handleClientSlashInput(
  raw: string,
  state: {
    readonly getEndpoint: () => ChatEndpoint
    readonly setEndpoint: (ep: ChatEndpoint) => void
    readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
    readonly getPermissionMode: () => AgentPermissionMode
    readonly setPermissionMode: (m: AgentPermissionMode) => void
    readonly getReasoningEffort: () => ReasoningEffortProfile
    readonly setReasoningEffort: (e: ReasoningEffortProfile) => void
    readonly isPersistentMode: () => boolean
    readonly setPersistentMode: (v: boolean) => void
    readonly isCoordinatorMode: () => boolean
    readonly setCoordinatorMode: (v: boolean) => void
    readonly goalStore: GoalStore
    readonly todoStore?: TodoStore | undefined
    readonly cwd?: string | undefined
    readonly getAdditionalDirs?: (() => ReadonlyArray<string>) | undefined
    readonly addDirectory?: ((dirPath: string) => {
      readonly ok: boolean
      readonly path?: string | undefined
      readonly alreadyAdded?: boolean | undefined
      readonly error?: string | undefined
    }) | undefined
    readonly commands: ReadonlyArray<CommandDescriptor>
  }
): SlashActionResult {
  const knownCommandNames = new Set(
    state.commands.flatMap((c) => [
      c.name.toLowerCase(),
      ...(c.aliases ?? []).map((a) => a.toLowerCase())
    ])
  )
  const parsed = parseSlashCommand(raw, { knownCommandNames })
  if (!parsed) {
    return { kind: "prompt", prompt: raw }
  }
  const cmd = parsed.name.toLowerCase()
  const arg = parsed.args.trim()
  if (!knownCommandNames.has(cmd)) {
    const owner = getSlashCommandOwnerPluginId(cmd)
    if (owner) {
      return {
        kind: "output",
        text: `Command '/${cmd}' is disabled (plugin '${owner}' is off). Run /plugins to manage plugins.`
      }
    }
    return { kind: "prompt", prompt: raw }
  }

  if (cmd === "exit" || cmd === "quit" || cmd === "q") return { kind: "exit" }
  if (cmd === "clear" || cmd === "new" || cmd === "reset") {
    return { kind: "clear", text: "Cleared conversation history." }
  }
  if (cmd === "compact") {
    return { kind: "compact", ...(arg.length > 0 ? { focus: arg } : {}) }
  }
  if (cmd === "tui") {
    const low = arg.toLowerCase()
    if (!low) return { kind: "tui-mode" }
    if (low === "fullscreen" || low === "alt" || low === "alternate-screen") {
      return { kind: "tui-mode", mode: "fullscreen" }
    }
    if (low === "classic" || low === "split-footer" || low === "inline") {
      return { kind: "tui-mode", mode: "classic" }
    }
    return { kind: "output", text: "Usage: /tui [fullscreen | classic]" }
  }
  if (cmd === "theme") {
    if (!arg) return { kind: "output", text: "", openPicker: "theme" }
    return { kind: "theme", name: arg as any }
  }
  if (cmd === "config" || cmd === "settings") {
    if (!arg) return { kind: "config", action: "open" }
    const [k, ...rest] = arg.split(/\s+/)
    return { kind: "config", action: "set", key: k, value: rest.join(" ") }
  }
  if (cmd === "status") return { kind: "output", text: "", openModal: "config", modalArgs: "status" }
  if (cmd === "usage" || cmd === "cost") return { kind: "output", text: "", openModal: "stats" }
  if (cmd === "tasks" || cmd === "bashes") return { kind: "output", text: "", openModal: "tasks", modalArgs: arg }
  if (cmd === "todos" || cmd === "todo") {
    const store = state.todoStore
    const sub = arg.split(/\s+/).filter((p) => p.length > 0)[0]?.toLowerCase()
    if (!sub || sub === "list" || sub === "ls" || sub === "status") {
      return {
        kind: "output",
        text: store ? store.formatList() : "No active todos in this session.",
        ...(arg.length === 0 ? { openModal: "todos" as const } : {})
      }
    }
    if (sub === "clear" || sub === "reset") {
      const count = store?.list().length ?? 0
      store?.clear()
      return {
        kind: "todos-overlay",
        action: "clear",
        text: count > 0 ? `Cleared ${count} session ${count === 1 ? "todo" : "todos"}.` : "No active todos to clear."
      }
    }
    if (sub === "show" || sub === "auto" || sub === "expand" || sub === "on") {
      return { kind: "todos-overlay", action: "show", text: "Todo overlay mode set to auto." }
    }
    if (sub === "compact" || sub === "collapse" || sub === "mini") {
      return { kind: "todos-overlay", action: "compact", text: "Todo overlay mode set to compact." }
    }
    if (sub === "hide" || sub === "off") {
      return { kind: "todos-overlay", action: "hide", text: "Todo overlay hidden (run /todos show to re-enable)." }
    }
    return { kind: "output", text: "Usage: /todos [clear | show | hide | compact]" }
  }
  if (cmd === "context") return { kind: "output", text: "", openModal: "context" }
  if (cmd === "doctor") return { kind: "output", text: "", openModal: "doctor" }
  if (cmd === "hooks") return { kind: "output", text: "", openModal: "hooks" }
  if (cmd === "plugins" || cmd === "plugin") return { kind: "output", text: "", openModal: "plugins", modalArgs: arg }
  if (cmd === "plugin-studio") {
    return { kind: "plugin-studio-draft", rawInput: raw.trim() }
  }
  if (cmd === "agents") return { kind: "output", text: "", openModal: "agents" }
  if (cmd === "skills") return { kind: "output", text: "", openModal: "skills" }
  if (
    typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
    __PSIONIC_FEATURE_WALLET__ &&
    cmd === "wallet"
  ) {
    return { kind: "output", text: "", openModal: "wallet", modalArgs: arg }
  }
  if (cmd === "memory") return { kind: "output", text: "", openModal: "memory" }
  if (cmd === "team") return { kind: "output", text: "", openModal: "team" }
  if (cmd === "permissions") return { kind: "output", text: "", openModal: "permissions" }
  if (cmd === "keybindings" || cmd === "keys") return { kind: "output", text: "", openModal: "keybindings" }
  if (cmd === "help" || cmd === "?") return { kind: "output", text: "", openModal: "help" }
  if (cmd === "shortcuts") return { kind: "output", text: "", openModal: "shortcuts" }
  if (cmd === "copy") return { kind: "output", text: "", openModal: "copy" }
  if (cmd === "btw") return { kind: "output", text: "", openModal: "btw", modalArgs: arg }
  if (cmd === "output-style") return { kind: "output", text: "", openModal: "output-style", modalArgs: arg }
  if (cmd === "color") return { kind: "output", text: "", openModal: "color", modalArgs: arg }
  if (cmd === "search") return { kind: "output", text: "", openModal: "search", modalArgs: arg }
  if (cmd === "find") return { kind: "output", text: "", openPicker: "find", searchQuery: arg }
  if (cmd === "resume" || cmd === "continue") {
    return { kind: "resume", ...(arg.length > 0 ? { selector: arg } : {}) }
  }
  if (cmd === "fork") return { kind: "fork" }
  if (cmd === "export") {
    if (!arg) {
      return { kind: "export", redact: false, allSubagents: false, force: false, openModal: "export" }
    }
    return { kind: "export", outputPath: arg, redact: false, allSubagents: false, force: false }
  }
  if (cmd === "diff") {
    return { kind: "diff", staged: arg.toLowerCase() === "staged" || arg === "--staged" }
  }
  if (cmd === "checkpoint") {
    if (arg.toLowerCase() === "list") return { kind: "checkpoint-list" }
    return { kind: "checkpoint-save", ...(arg.length > 0 ? { label: arg } : {}) }
  }
  if (cmd === "rewind" || cmd === "undo") {
    const n = Number.parseInt(arg, 10)
    if (Number.isFinite(n) && n > 0) {
      return { kind: "rewind", mode: "both", ok: true, rewoundTurns: n, text: `Rewound ${n} turn(s).` }
    }
    return { kind: "output", text: "", openModal: "rewind" }
  }
  if (cmd === "mcp") {
    if (!arg) return { kind: "mcp", action: "status", interactive: true }
    const [sub = "status", target] = arg.split(/\s+/)
    if (sub === "connect" || sub === "disconnect" || sub === "refresh" || sub === "status") {
      return { kind: "mcp", action: sub, ...(target ? { target } : {}) }
    }
    return { kind: "mcp", action: "status" }
  }
  if (cmd === "model") {
    if (!arg) return { kind: "output", text: "", openModal: "model" }
    const match = matchCatalogModel(state.getCatalog(), arg)
    if (match?.localPsionic && match.status === "local-installed") {
      return {
        kind: "boot-local-psionic",
        option: match,
        spec: match.localPsionic
      }
    }
    if (match?.status === "not-installed") {
      return {
        kind: "output",
        text: `Model '${match.id}' is not installed on disk yet. Opening /models to download or resume…`,
        openModal: "models",
        modalArgs: match.id
      }
    }
    const nextEp: ChatEndpoint = match
      ? optionToEndpoint(match)
      : (resolveCanonicalLocalPsionicEndpoint(arg) ?? { ...state.getEndpoint(), model: arg })
    state.setEndpoint(nextEp)
    return {
      kind: "output",
      text: `Switched model to ${nextEp.model} (${nextEp.provider}).`,
      switchedEndpoint: nextEp
    }
  }
  if (cmd === "models") return { kind: "output", text: "", openModal: "models", modalArgs: arg }
  if (cmd === "effort") {
    const low = arg.toLowerCase()
    if (low === "off" || low === "low" || low === "medium" || low === "high" || low === "xhigh" || low === "auto") {
      state.setReasoningEffort(low)
      return { kind: "output", text: `Reasoning effort set to ${low}.`, switchedEffort: low }
    }
    return { kind: "output", text: `Current reasoning effort: ${state.getReasoningEffort()}. Usage: /effort <off|low|medium|high|xhigh|auto>` }
  }
  if (cmd === "mode") {
    const low = arg.toLowerCase()
    if (low === "local" || low === "cloud" || low === "auto") {
      return { kind: "switch-mode", mode: low }
    }
    return { kind: "output", text: "Usage: /mode <local|cloud|auto>" }
  }
  if (cmd === "bypass") {
    const sub = arg.toLowerCase()
    const current = state.getPermissionMode()
    if (sub === "status") {
      return {
        kind: "output",
        text: `Bypass permissions is ${current === "bypassPermissions" ? "ON" : "OFF"} (current permission mode: ${current}). Toggle with /bypass.`
      }
    }
    const next: AgentPermissionMode =
      sub === "off" || sub === "false" || sub === "disable" || sub === "0"
        ? "ask"
        : sub === "on" || sub === "true" || sub === "enable" || sub === "1"
          ? "bypassPermissions"
          : current === "bypassPermissions"
            ? "ask"
            : "bypassPermissions"
    state.setPermissionMode(next)
    return {
      kind: "permission-changed",
      mode: next,
      text:
        next === "bypassPermissions"
          ? "Bypass permissions enabled (bypassPermissions)."
          : `Bypass permissions disabled (permission mode: ${next}).`
    }
  }
  if (cmd === "permissions-mode" || cmd === "perm") {
    const pm = parseAgentPermissionMode(arg)
    if (pm) {
      state.setPermissionMode(pm)
      return { kind: "permission-changed", mode: pm, text: `Permission mode set to ${pm}.` }
    }
    return { kind: "output", text: `Permission mode: ${state.getPermissionMode()}` }
  }
  if (cmd === "persistent") {
    const next = arg ? arg.toLowerCase() !== "off" && arg.toLowerCase() !== "false" : !state.isPersistentMode()
    state.setPersistentMode(next)
    return { kind: "persistent-changed", enabled: next, text: `Persistent mode ${next ? "enabled" : "disabled"}.` }
  }
  if (cmd === "coordinator") {
    const next = arg ? arg.toLowerCase() !== "off" && arg.toLowerCase() !== "false" : !state.isCoordinatorMode()
    state.setCoordinatorMode(next)
    return { kind: "coordinator-changed", enabled: next, text: `Coordinator mode ${next ? "enabled" : "disabled"}.` }
  }
  if (cmd === "login") {
    if (arg.startsWith("oa_") || arg.startsWith("sk-")) return { kind: "login-api-key", apiKey: arg }
    if (arg.toLowerCase().startsWith("email ")) {
      const email = arg.slice(6).trim()
      if (email) return { kind: "login-email-start", email }
    }
    if (arg.toLowerCase().startsWith("code ")) {
      const [email = "", code = ""] = arg.slice(5).trim().split(/\s+/)
      if (email && code) return { kind: "login-email-verify", email, code }
    }
    return { kind: "login-browser" }
  }
  if (cmd === "logout") return { kind: "logout" }
  if (cmd === "whoami") return { kind: "whoami" }
  if (cmd === "credits") return { kind: "credits" }
  if (cmd === "claim") return { kind: "claim" }
  if (cmd === "goal") {
    if (!arg || arg === "status") {
      const g = state.goalStore.getGoal()
      return { kind: "output", text: g ? `Active goal (${g.status}): ${g.objective}` : "No active goal." }
    }
    if (arg === "stop" || arg === "pause" || arg === "clear") {
      state.goalStore.setStatus("paused")
      return { kind: "output", text: "Paused active goal." }
    }
    let budget: number | undefined
    let objective = arg
    const bm = /^--budget\s+(\d+)\s+([\s\S]+)$/i.exec(arg)
    if (bm) {
      budget = Number.parseInt(bm[1]!, 10)
      objective = bm[2]!.trim()
    }
    const created = state.goalStore.createGoal(objective, budget)
    return {
      kind: "goal-run",
      goal: created,
      notice: `Started goal: ${created.objective}`,
      prompt: `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`
    }
  }
  if (cmd === "add-dir") {
    const baseCwd = state.cwd ?? process.cwd()
    if (!arg) {
      const dirs = state.getAdditionalDirs?.() ?? []
      if (dirs.length === 0) {
        return {
          kind: "output",
          text: `Primary workspace: ${baseCwd}\nAdditional directories: (none)\nUsage: /add-dir <directory-path>`
        }
      }
      return {
        kind: "output",
        text: [
          `Primary workspace: ${baseCwd}`,
          `Additional directories (${dirs.length}):`,
          ...dirs.map((d) => `  • ${d}`),
          "Usage: /add-dir <directory-path>"
        ].join("\n")
      }
    }
    if (!state.addDirectory) {
      return { kind: "output", text: "Adding secondary workspace directories is not available in this session." }
    }
    const res = state.addDirectory(arg)
    if (!res.ok) {
      return { kind: "output", text: res.error ?? `Failed to add directory '${arg}'.` }
    }
    if (res.alreadyAdded) {
      return { kind: "output", text: `Directory already authorized: ${res.path}` }
    }
    return { kind: "output", text: `Authorized additional workspace directory: ${res.path}` }
  }
  if (cmd === "bench" || cmd === "tbench") {
    return { kind: "tbench", rawCommand: raw }
  }
  return { kind: "output", text: `Unknown command '/${cmd}'. Type /help for available commands.` }
}

export function createUnconnectedSlashController(options: {
  readonly cwd: string
  readonly mode: ExecutionMode
  readonly reasoningEffort: ReasoningEffortProfile
}): Pick<TuiSessionController, "handleInput"> {
  let endpoint: ChatEndpoint = {
    provider: "unconnected",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8093/v1",
    model: "none"
  }
  let perm: AgentPermissionMode = "bypassPermissions"
  let effort: ReasoningEffortProfile = options.reasoningEffort
  let persistent = false
  let coordinator = false
  const goalStore = new GoalStore({ sessionId: "unconnected", persist: false })
  const todoStore = new TodoStore()
  return {
    handleInput: (raw) =>
      handleClientSlashInput(raw, {
        getEndpoint: () => endpoint,
        setEndpoint: (ep) => { endpoint = ep },
        getCatalog: () => [],
        getPermissionMode: () => perm,
        setPermissionMode: (m) => { perm = m },
        getReasoningEffort: () => effort,
        setReasoningEffort: (e) => { effort = e },
        isPersistentMode: () => persistent,
        setPersistentMode: (v) => { persistent = v },
        isCoordinatorMode: () => coordinator,
        setCoordinatorMode: (v) => { coordinator = v },
        goalStore,
        todoStore,
        cwd: options.cwd,
        commands: getHostActiveCommandDescriptors()
      })
  }
}

export async function connectTuiClientSession(
  options: ConnectTuiClientSessionOptions
): Promise<TuiSessionController> {
  const { uiEffectRunner, cwd } = options
  let ownedScope: Scope.Closeable | undefined
  let client: PsionicClientShape
  let sharedEvents: SharedEventsHandle
  let rawHostGetter: ((sessionID: string) => any) | undefined

  if (options.serverBridge) {
    client = options.serverBridge.client
    sharedEvents = options.serverBridge.sharedEvents
    rawHostGetter = options.serverBridge.getRawSession
  } else {
    const scope = await uiEffectRunner.run("tui.clientScope", Scope.make())
    ownedScope = scope
    const resolved = await uiEffectRunner.run(
      "tui.resolveStandalone",
      ServerConnection.resolve({
        autostart: false,
        standalone: true,
        directory: cwd,
        version: PSIONIC_CODE_VERSION
      }).pipe(Scope.provide(scope))
    )
    const events = await uiEffectRunner.run(
      "tui.sharedEvents",
      makeSharedEvents(resolved.client).pipe(Scope.provide(scope))
    )
    client = resolved.client
    sharedEvents = events
    rawHostGetter =
      "fetchHandle" in resolved && resolved.fetchHandle !== undefined
        ? (sid: string) => resolved.fetchHandle!.host.getRawSession(sid)
        : undefined
  }

  const effectiveSystemPrompt =
    options.systemPrompt && options.appendSystemPrompt
      ? `${options.systemPrompt}\n\n${options.appendSystemPrompt}`
      : options.systemPrompt ?? options.appendSystemPrompt

  const createdSummary = options.serverBridge?.ensureSession
    ? await options.serverBridge.ensureSession({
        sessionID: options.sessionId,
        cwd,
        model: options.endpoint.model,
        provider: options.endpoint.provider,
        baseUrl: options.endpoint.baseUrl,
        protocol: options.endpoint.protocol,
        contextLimit: options.endpoint.contextLimit,
        systemPrompt: effectiveSystemPrompt,
        ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
        reasoningEffort: options.reasoningEffort
      })
    : await uiEffectRunner.run(
        "tui.createSession",
        client.createSession({
          sessionID: options.sessionId,
          cwd,
          model: options.endpoint.model,
          provider: options.endpoint.provider,
          baseUrl: options.endpoint.baseUrl,
          protocol: options.endpoint.protocol,
          contextLimit: options.endpoint.contextLimit,
          systemPrompt: effectiveSystemPrompt,
          ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
          reasoningEffort: options.reasoningEffort,
          headless: false
        })
      )

  const serverSessionId = createdSummary.id
  let sessionId: SessionId = makeSessionId(
    options.transcriptWriter?.sessionId ?? options.sessionId ?? serverSessionId
  )
  const agentId: AgentId = makeAgentId(`agent_${serverSessionId}`)
  const startedAtIso = createdSummary.createdAt || new Date().toISOString()
  const startedAtMs = Date.now()
  let transcriptWriter = options.transcriptWriter
  const sessionName = options.sessionName
  let endpoint: ChatEndpoint = { ...options.endpoint }
  let catalog: ReadonlyArray<AvailableModelOption> = [...options.catalog]
  let mode: ExecutionMode = options.mode
  let cloudAuth = options.cloudAuth
  let permissionMode: AgentPermissionMode =
    parseAgentPermissionMode(createdSummary.permissionMode) ?? options.permissionMode ?? "bypassPermissions"
  const permissionRules: Array<PermissionRule> = []
  const additionalDirs: Array<string> = [...(options.additionalDirectories ?? [])]
  let reasoningEffort: ReasoningEffortProfile = options.reasoningEffort
  let subagentModel = options.subagentModel
  let prefersReducedMotion = options.prefersReducedMotion ?? false
  let sessionColor: SessionAccentColor | undefined
  let outputStyles: ReadonlyArray<OutputStyleDefinition> = discoverOutputStyles(cwd)
  let activeOutputStyle = "default"
  let persistentMode = options.persistentMode ?? false
  let coordinatorMode = options.coordinatorMode ?? false
  let persistentFollowUpTurns = 0
  let activeTurn = false
  let inFlightServerAbort: Deferred.Deferred<void> | null = null
  const foregroundToolIds = new Set<string>()
  let remoteHasForegroundTask = Boolean(createdSummary.hasForegroundTask)
  let turnsCount = createdSummary.turns
  let totalInputTokens = createdSummary.totalInputTokens
  let totalOutputTokens = createdSummary.totalOutputTokens
  let cachedInputTokens = 0
  let lastObservedContextTokens: number | undefined =
    createdSummary.totalInputTokens > 0 ? createdSummary.totalInputTokens : undefined
  let history: Array<ChatMessage> = []
  let turnSnapshotsCache: Array<TurnSnapshotSummary> = []
  let lastDoctorReport: DoctorReport | undefined
  let settingsCascade: SettingsCascadeResult = loadSettingsCascade({
    cwd,
    trustedWorkspace: options.trustedWorkspace
  })
  let skills: ReadonlyArray<DiscoveredSkillEntry> = discoverSkills(cwd)
  let workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile> =
    discoverWorkspaceInstructions(cwd)
  const policyManifest = buildDefaultPolicyManifest()
  const goalStore = new GoalStore({ sessionId: String(sessionId), persist: false })
  const rsiStore = new RsiLoopStore({ sessionId: String(sessionId), persist: false })
  const todoStore = new TodoStore()
  let suppressTodoPersist = false
  const TodoWriteRawArgsDecode = Schema.fromJsonString(
    Schema.Struct({
      todos: Schema.Union([
        Schema.Array(TodoItemSchema),
        Schema.fromJsonString(Schema.Array(TodoItemSchema))
      ])
    })
  )
  const applyRawTodoWriteArgs = (rawArgs: unknown): void => {
    if (getRawHost()?.getTodoStore?.()) return
    if (typeof rawArgs !== "string" || !rawArgs.trim()) return
    const decoded = Schema.decodeOption(TodoWriteRawArgsDecode)(rawArgs.trim())
    if (decoded._tag === "Some") {
      todoStore.replaceAll(decoded.value.todos)
    }
  }
  todoStore.subscribe(() => {
    if (!suppressTodoPersist && !getRawHost()?.getTodoStore?.()) {
      transcriptWriter?.recordTodoSnapshot?.(todoStore.list())
    }
  })
  const taskDagStore = new TaskDagStore({ boardId: String(sessionId) })

  let cachedTasks: Array<TaskState> = []
  const taskListeners = new Set<() => void>()
  const notifyTaskListeners = (): void => {
    for (const fn of taskListeners) {
      try { fn() } catch { /* ignore */ }
    }
  }
  const refreshTasksFromServer = (): void => {
    uiEffectRunner.runFireAndForget(
      "tui.refreshTasks",
      client.listTasks(serverSessionId).pipe(
        Effect.tap((res) =>
          Effect.sync(() => {
            remoteHasForegroundTask = res.hasForegroundTask
            cachedTasks = res.tasks.map((t) => mapSummaryTaskToState(t, agentId))
            notifyTaskListeners()
          })
        ),
        Effect.ignore
      )
    )
  }

  let pendingConfigSyncCount = 0
  let eventSubActive = true
  uiEffectRunner.runFireAndForget(
    "tui.watchSharedEvents",
    sharedEvents.events.pipe(
      Stream.takeWhile(() => eventSubActive),
      Stream.runForEach((ev) =>
        Effect.sync(() => {
          if (ev.sessionID !== serverSessionId) return
          if (ev.type === "session.updated") {
            const data = ev.data
            if (typeof data["hasForegroundTask"] === "boolean") {
              remoteHasForegroundTask = data["hasForegroundTask"]
            }
            if (typeof data["permissionMode"] === "string") {
              const pm = parseAgentPermissionMode(data["permissionMode"])
              if (pm) permissionMode = pm
            }
            if (typeof data["model"] === "string" && data["model"].trim().length > 0 && pendingConfigSyncCount === 0) {
              const nextModel = data["model"].trim()
              const nextProvider =
                typeof data["provider"] === "string" && data["provider"].trim().length > 0
                  ? data["provider"].trim()
                  : endpoint.provider
              const nextBaseUrl =
                typeof data["baseUrl"] === "string" && data["baseUrl"].trim().length > 0
                  ? data["baseUrl"].trim()
                  : endpoint.baseUrl
              endpoint = {
                ...endpoint,
                model: nextModel,
                provider: nextProvider,
                baseUrl: nextBaseUrl
              }
            }
            refreshTasksFromServer()
          }
        })
      ),
      Effect.ignore
    )
  )

  const getRawHost = (): any => rawHostGetter?.(serverSessionId)

  const subagentListeners = new Set<() => void>()
  const subagentRecords = new Map<string, SubagentRecordView>()
  const subagentRegistryView: SubagentRegistryView = {
    get: (id) => getRawHost()?.getSubagentRegistry?.()?.get(id) ?? subagentRecords.get(String(id)),
    listVisible: () =>
      getRawHost()?.getSubagentRegistry?.()?.listVisible() ??
      [...subagentRecords.values()].filter((r) => !r.dismissed),
    listAll: () =>
      getRawHost()?.getSubagentRegistry?.()?.listAll() ?? [...subagentRecords.values()],
    hasRunning: () =>
      getRawHost()?.getSubagentRegistry?.()?.hasRunning() ??
      [...subagentRecords.values()].some((r) => !r.dismissed && r.status === "running"),
    stopOrDismiss: (id) => {
      const hostRegistry = getRawHost()?.getSubagentRegistry?.()
      if (hostRegistry) {
        return hostRegistry.stopOrDismiss(id)
      }
      const key = String(id).trim()
      const record = subagentRecords.get(key)
      if (!record) return "missing"
      if (record.status === "running") {
        record.status = "stopped"
        record.endTime = Date.now()
        record.activitySummary = undefined
        record.progressSummary = "Stopped"
        for (const fn of subagentListeners) fn()
        const targetId = record.taskId ? String(record.taskId) : String(record.id)
        Effect.runFork(
          client.stopTask(serverSessionId, targetId).pipe(
            Effect.tap(() => Effect.sync(() => refreshTasksFromServer())),
            Effect.ignore
          )
        )
        return "stopped"
      }
      record.dismissed = true
      for (const fn of subagentListeners) fn()
      return "dismissed"
    },
    clearAll: () => {
      getRawHost()?.getSubagentRegistry?.()?.clearAll()
      subagentRecords.clear()
      for (const fn of subagentListeners) fn()
    },
    subscribe: (listener) => {
      const hostUnsub = getRawHost()?.getSubagentRegistry?.()?.subscribe(listener)
      subagentListeners.add(listener)
      return () => {
        hostUnsub?.()
        subagentListeners.delete(listener)
      }
    }
  }

  const taskRuntimeView: TaskRuntimeView = {
    listTasks: (filter) => {
      const rawTasks: ReadonlyArray<TaskState> =
        getRawHost()?.getTaskRuntime?.()?.listTasks(filter) ?? cachedTasks
      return rawTasks.filter((t) => {
        if (filter?.status && t.status !== filter.status) return false
        if (filter?.kind && t.kind !== filter.kind) return false
        return true
      })
    },
    getTask: (taskId) =>
      getRawHost()?.getTaskRuntime?.()?.getTask(taskId) ??
      cachedTasks.find((t) => String(t.id) === taskId),
    stopTask: (taskId) =>
      client.stopTask(serverSessionId, taskId).pipe(
        Effect.map((res) => {
          refreshTasksFromServer()
          return {
            ok: res.ok,
            ...(res.task ? { task: mapSummaryTaskToState(res.task, agentId) } : {}),
            ...(res.error ? { error: res.error } : {})
          }
        }),
        Effect.orElseSucceed(() => ({ ok: false, error: `Failed to stop task '${taskId}'` }))
      ),
    hasForegroundTask: () =>
      foregroundToolIds.size > 0 ||
      remoteHasForegroundTask ||
      Boolean(getRawHost()?.getTaskRuntime?.()?.hasForegroundTask()),
    getRunningBackgroundBashCount: () =>
      getRawHost()?.getTaskRuntime?.()?.getRunningBackgroundBashCount() ??
      cachedTasks.filter((t) => t.status === "running" && t.kind === "local_bash").length,
    subscribe: (listener) => {
      const hostUnsub = getRawHost()?.getTaskRuntime?.()?.subscribe(listener)
      taskListeners.add(listener)
      refreshTasksFromServer()
      return () => {
        hostUnsub?.()
        taskListeners.delete(listener)
      }
    }
  }

  const turnSnapshotsView: TurnSnapshotStoreView = {
    listTurns: () => getRawHost()?.getTurnSnapshots?.()?.listTurns() ?? turnSnapshotsCache,
    getDiffStatsSinceTurn: (turnNumber, diffOpts) =>
      getRawHost()?.getTurnSnapshots?.()?.getDiffStatsSinceTurn(turnNumber, diffOpts) ??
      ({
        targetTurn: turnNumber,
        turnsCount: 0,
        filesChanged: 0,
        addedLines: 0,
        removedLines: 0,
        files: [],
        summary: "no file changes"
      } satisfies TurnDiffStats)
  }

  const computeEndpointSyncKey = (ep: ChatEndpoint): string =>
    `${ep.provider}|${ep.protocol}|${ep.baseUrl}|${ep.model}|${String(ep.contextLimit ?? "")}`

  const toEndpointConfigPatch = (ep: ChatEndpoint) => ({
    model: ep.model,
    provider: ep.provider,
    baseUrl: ep.baseUrl,
    protocol: ep.protocol,
    ...(ep.contextLimit !== undefined ? { contextLimit: ep.contextLimit } : {})
  })

  let lastSyncedEndpointKey = computeEndpointSyncKey({
    provider: createdSummary.provider || options.endpoint.provider,
    protocol: options.endpoint.protocol,
    baseUrl: createdSummary.baseUrl || options.endpoint.baseUrl,
    model: createdSummary.model || options.endpoint.model,
    ...(options.endpoint.contextLimit !== undefined
      ? { contextLimit: options.endpoint.contextLimit }
      : {})
  })

  const syncConfigPatch = (patch: {
    readonly model?: string | undefined
    readonly provider?: string | undefined
    readonly baseUrl?: string | undefined
    readonly protocol?: string | undefined
    readonly contextLimit?: number | undefined
    readonly permissionMode?: string | undefined
    readonly reasoningEffort?: string | undefined
  }): void => {
    const syncedKeyAtDispatch =
      patch.model !== undefined || patch.baseUrl !== undefined || patch.provider !== undefined
        ? computeEndpointSyncKey(endpoint)
        : undefined
    pendingConfigSyncCount += 1
    uiEffectRunner.runFireAndForget(
      "tui.configureSession",
      client.configureSession(serverSessionId, patch).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (syncedKeyAtDispatch !== undefined && computeEndpointSyncKey(endpoint) === syncedKeyAtDispatch) {
              lastSyncedEndpointKey = syncedKeyAtDispatch
            }
          })
        ),
        Effect.ensuring(
          Effect.sync(() => {
            pendingConfigSyncCount = Math.max(0, pendingConfigSyncCount - 1)
          })
        ),
        Effect.ignore
      )
    )
  }

  const ensureServerEndpointSyncedEffect = (): Effect.Effect<void, ChatProviderError> =>
    Effect.gen(function* () {
      const targetEndpoint = endpoint
      const targetKey = computeEndpointSyncKey(targetEndpoint)
      if (lastSyncedEndpointKey === targetKey && pendingConfigSyncCount === 0) {
        return
      }
      pendingConfigSyncCount += 1
      yield* client
        .configureSession(serverSessionId, {
          ...toEndpointConfigPatch(targetEndpoint),
          permissionMode,
          reasoningEffort
        })
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (computeEndpointSyncKey(endpoint) === targetKey) {
                lastSyncedEndpointKey = targetKey
              }
            })
          ),
          Effect.ensuring(
            Effect.sync(() => {
              pendingConfigSyncCount = Math.max(0, pendingConfigSyncCount - 1)
            })
          ),
          Effect.mapError((err) => new ChatProviderError({ message: err.message }))
        )
    })

  const resolveAndAddDirectory = (
    dirPath: string
  ): {
    readonly ok: boolean
    readonly path?: string | undefined
    readonly alreadyAdded?: boolean | undefined
    readonly error?: string | undefined
  } => {
    const trimmed = dirPath.trim()
    if (trimmed.length === 0) return { ok: false, error: "Directory path must not be empty." }
    const resolved = path.resolve(cwd, expandHomePrefix(trimmed))
    let canonical = resolved
    try {
      const stat = fs.statSync(resolved)
      if (!stat.isDirectory()) return { ok: false, error: `Not a directory: ${resolved}` }
      canonical = fs.realpathSync(resolved)
    } catch {
      return { ok: false, error: `Directory does not exist or is unreadable: ${resolved}` }
    }
    const alreadyAdded = additionalDirs.includes(canonical)
    if (!alreadyAdded) additionalDirs.push(canonical)
    const rawHost = getRawHost()
    if (rawHost?.addDirectory) {
      rawHost.addDirectory(canonical)
    } else if (!alreadyAdded) {
      uiEffectRunner.runFireAndForget(
        "tui.addDirectory",
        client
          .executeCommand(serverSessionId, { command: `/add-dir ${canonical}` })
          .pipe(Effect.ignore)
      )
    }
    return { ok: true, path: canonical, alreadyAdded }
  }

  const controller: TuiSessionController = {
    getSessionId: () => sessionId,
    getTranscriptSessionId: () => String(sessionId),
    getTranscriptPath: () => transcriptWriter?.filePath,
    getSessionName: () => sessionName,
    getAgentId: () => agentId,
    getStartedAt: () => startedAtIso,
    getSessionDurationMs: () => Math.max(0, Date.now() - startedAtMs),
    getCwd: () => cwd,
    getWorktreeRoot: () => getRawHost()?.getWorktreeRoot?.(),
    getEndpoint: () => endpoint,
    setEndpoint: (next) => {
      endpoint = next
      getRawHost()?.setEndpoint?.(next)
      syncConfigPatch(toEndpointConfigPatch(next))
    },
    getCatalog: () => catalog,
    getMode: () => mode,
    getCloudAuth: () => cloudAuth,
    updateSelection: (sel) => {
      endpoint = sel.endpoint
      catalog = [...sel.catalog]
      mode = sel.mode
      cloudAuth = sel.cloudAuth
      getRawHost()?.updateSelection?.(sel)
      syncConfigPatch(toEndpointConfigPatch(sel.endpoint))
    },
    cyclePrimaryModel: (): CyclePrimaryModelResult => {
      const cycled = selectNextPrimaryModel({
        currentEndpoint: endpoint,
        catalog,
        cloudAuth,
        checkModelAllowed: () => ({ allowed: true })
      })
      if (cycled.changed) {
        controller.setEndpoint(cycled.next.endpoint)
      }
      return cycled
    },
    getPermissionMode: () => permissionMode,
    setPermissionMode: (next) => {
      permissionMode = next
      getRawHost()?.setPermissionMode?.(next)
      syncConfigPatch({ permissionMode: next })
    },
    getPermissionRules: () => getRawHost()?.getPermissionRules?.() ?? permissionRules,
    addPermissionRule: (rule) => {
      permissionRules.push(rule)
      getRawHost()?.addPermissionRule?.(rule)
    },
    addSessionAllowRule: (toolName, pattern) => {
      permissionRules.push({
        source: "session",
        behavior: "allow",
        toolName,
        ...(pattern ? { pattern } : {})
      })
      getRawHost()?.addSessionAllowRule?.(toolName, pattern)
    },
    getAdditionalDirs: () => getRawHost()?.getAdditionalDirs?.() ?? additionalDirs,
    addDirectory: (dirPath) => {
      resolveAndAddDirectory(dirPath)
    },
    getReasoningEffort: () => reasoningEffort,
    setReasoningEffort: (eff) => {
      reasoningEffort = eff
      getRawHost()?.setReasoningEffort?.(eff)
      syncConfigPatch({ reasoningEffort: eff })
    },
    getSubagentModel: () => subagentModel,
    setSubagentModel: (m) => {
      subagentModel = m
      getRawHost()?.setSubagentModel?.(m)
    },
    getPrefersReducedMotion: () => prefersReducedMotion,
    setPrefersReducedMotion: (r) => {
      prefersReducedMotion = r
      getRawHost()?.setPrefersReducedMotion?.(r)
    },
    getSessionColor: () => getRawHost()?.getSessionColor?.() ?? sessionColor,
    setSessionColor: (c) => {
      sessionColor = c
      getRawHost()?.setSessionColor?.(c)
    },
    getOutputStyles: () => outputStyles,
    getActiveOutputStyle: () => getRawHost()?.getActiveOutputStyle?.() ?? activeOutputStyle,
    setOutputStyle: (name) => {
      if (getRawHost()?.setOutputStyle) {
        return getRawHost().setOutputStyle(name)
      }
      const match = findOutputStyle(outputStyles, name)
      if (!match) {
        return { ok: false, message: `Unknown output style '${name}'.` }
      }
      activeOutputStyle = match.name
      return { ok: true, style: match, message: `Output style set to '${match.name}'.` }
    },
    isPersistentMode: () => persistentMode,
    isCoordinatorMode: () => coordinatorMode,
    isWorkspaceTrusted: () => options.trustedWorkspace,
    hasActiveTurn: () => activeTurn,
    hasForegroundTask: () => taskRuntimeView.hasForegroundTask(),
    promoteForegroundTask: async () => {
      const res = await uiEffectRunner.run(
        "tui.backgroundSession",
        client.background(serverSessionId).pipe(Effect.option)
      )
      foregroundToolIds.clear()
      remoteHasForegroundTask = false
      refreshTasksFromServer()
      if (res._tag === "None" || res.value.promoted.length === 0) return undefined
      const first = res.value.promoted[0]!
      return {
        taskId: makeTaskId(first.taskId),
        kind: first.kind,
        label: first.label,
        outputFile: first.outputFile,
        status: "running",
        ...(first.pid !== undefined ? { pid: first.pid } : {})
      }
    },
    getStats: (): ChatSessionStatsView => ({
      turns: turnsCount,
      totalInputTokens,
      totalOutputTokens
    }),
    getExportStats: (): ChatSessionStatsView =>
      getRawHost()?.getExportStats?.() ?? {
        turns: turnsCount,
        totalInputTokens,
        totalOutputTokens
      },
    getExportHistory: () => getRawHost()?.getExportHistory?.() ?? [...history],
    getCachedInputTokens: () => getRawHost()?.getCachedInputTokens?.() ?? cachedInputTokens,
    getEstimatedContextTokens: () => {
      const rawEst = getRawHost()?.getEstimatedContextTokens?.()
      if (typeof rawEst === "number") return rawEst
      let chars = (effectiveSystemPrompt?.length ?? 0) + 64
      for (const m of history) chars += m.content.length + 24
      const charEst = Math.ceil(chars / 4)
      return lastObservedContextTokens !== undefined
        ? Math.max(lastObservedContextTokens, charEst)
        : charEst
    },
    getEffectiveContextWindowTokens: () =>
      getRawHost()?.getEffectiveContextWindowTokens?.() ?? resolveModelContextWindowTokens(endpoint),
    getSubagentRegistry: () => subagentRegistryView,
    getTaskRuntime: () => taskRuntimeView,
    getTurnSnapshots: () => turnSnapshotsView,
    getFileStateCache: () => ({
      clear: () => {
        getRawHost()?.getFileStateCache?.()?.clear()
      }
    }),
    getGoalStore: () => getRawHost()?.getGoalStore?.() ?? goalStore,
    getRsiStore: () => getRawHost()?.getRsiStore?.() ?? rsiStore,
    getTodoStore: () => getRawHost()?.getTodoStore?.() ?? todoStore,
    getTaskDagStore: () => getRawHost()?.getTaskDagStore?.() ?? taskDagStore,
    getTeamManager: () => getRawHost()?.getTeamManager?.(),
    getCommandRegistry: () => ({
      listDescriptors: () =>
        getRawHost()?.getCommandRegistry?.()?.listDescriptors?.() ?? getHostActiveCommandDescriptors(),
      setSkills: (nextSkills) => {
        skills = [...nextSkills]
        getRawHost()?.getCommandRegistry?.()?.setSkills?.(nextSkills)
      }
    }),
    getSlashCommandDescriptors: () =>
      getRawHost()?.getSlashCommandDescriptors?.() ?? getHostActiveSlashCommandDescriptors(),
    getSkills: () => getRawHost()?.getSkills?.() ?? skills,
    getSettingsCascade: () => getRawHost()?.getSettingsCascade?.() ?? settingsCascade,
    getSettingsWarnings: (): ReadonlyArray<SettingsWarning> =>
      getRawHost()?.getSettingsWarnings?.() ?? settingsCascade.warnings,
    reloadSettingsCascade: () => {
      settingsCascade = loadSettingsCascade({ cwd, trustedWorkspace: options.trustedWorkspace })
      skills = discoverSkills(cwd)
      outputStyles = discoverOutputStyles(cwd)
      workspaceInstructions = discoverWorkspaceInstructions(cwd)
      getRawHost()?.reloadSettingsCascade?.()
    },
    reloadPlugins: () => getRawHost()?.reloadPlugins?.(),
    isPluginEnabled: (pluginId: string) =>
      getRawHost()?.getActivePluginSnapshot?.()?.isPluginEnabled?.(pluginId) ?? true,
    getTools: () => getRawHost()?.getTools?.() ?? [],
    getLastTurnCapabilityProvenance: () =>
      getRawHost()?.getLastTurnCapabilityProvenance?.(),
    reloadHooks: () => {
      getRawHost()?.reloadHooks?.()
    },
    getHookRunner: () => getRawHost()?.getHookRunner?.(),
    getCustomAgentProfiles: () => getRawHost()?.getCustomAgentProfiles?.() ?? [],
    getWorkspaceInstructionFiles: () =>
      getRawHost()?.getWorkspaceInstructionFiles?.() ?? workspaceInstructions,
    getContextBreakdown: (): ContextBreakdownReport =>
      getRawHost()?.getContextBreakdown?.() ??
      calculateContextBreakdown({
        contextWindowTokens: resolveModelContextWindowTokens(endpoint),
        model: endpoint.model,
        provider: endpoint.provider,
        systemPrompt: effectiveSystemPrompt ?? "",
        memoryInstructions: workspaceInstructions.map((f) => ({
          label: f.relativePath,
          path: f.filePath,
          tokens: Math.ceil(f.content.length / 4)
        })),
        messages: history
      }),
    getLastDoctorReport: () => getRawHost()?.getLastDoctorReport?.() ?? lastDoctorReport,
    runDoctorDiagnostics: async () => {
      if (getRawHost()?.runDoctorDiagnostics) {
        return getRawHost().runDoctorDiagnostics()
      }
      const report = await runDoctorChecks({ cwd, trustWorkspace: options.trustedWorkspace })
      lastDoctorReport = report
      return { report }
    },
    getDecisionReceipts: () => getRawHost()?.getDecisionReceipts?.() ?? [],
    getPolicyManifest: (): PolicyManifest =>
      getRawHost()?.getPolicyManifest?.() ?? policyManifest,
    getComponentSpans: () => getRawHost()?.getComponentSpans?.() ?? [],
    handleInput: (raw) => {
      const trimmed = raw.trim()
      if (
        /^\/(?:clear|new|reset)\s*$/i.test(trimmed) &&
        controller.getCommandRegistry().listDescriptors().some((d) => d.name === "clear")
      ) {
        history = []
        turnsCount = 0
        totalInputTokens = 0
        totalOutputTokens = 0
        cachedInputTokens = 0
        lastObservedContextTokens = undefined
        todoStore.clear()
        uiEffectRunner.runFireAndForget(
          "tui.clearSession",
          client.executeCommand(serverSessionId, { command: "clear" }).pipe(Effect.ignore)
        )
        return { kind: "clear", text: "Cleared conversation history." }
      }
      if (getRawHost()?.handleInput) {
        return getRawHost().handleInput(raw)
      }
      return handleClientSlashInput(raw, {
        getEndpoint: () => endpoint,
        setEndpoint: (ep) => controller.setEndpoint(ep),
        getCatalog: () => catalog,
        getPermissionMode: () => permissionMode,
        setPermissionMode: (m) => controller.setPermissionMode(m),
        getReasoningEffort: () => reasoningEffort,
        setReasoningEffort: (e) => controller.setReasoningEffort(e),
        isPersistentMode: () => persistentMode,
        setPersistentMode: (v) => { persistentMode = v },
        isCoordinatorMode: () => coordinatorMode,
        setCoordinatorMode: (v) => { coordinatorMode = v },
        goalStore,
        todoStore,
        cwd,
        getAdditionalDirs: () => controller.getAdditionalDirs(),
        addDirectory: (dirPath) => resolveAndAddDirectory(dirPath),
        commands: controller.getCommandRegistry().listDescriptors()
      })
    },
    streamTurn: (prompt, turnOpts = {}) =>
      Stream.callback<ChatTurnEvent, ChatProviderError>((queue) =>
        Effect.gen(function* () {
          activeTurn = true
          foregroundToolIds.clear()
          const logAbort = new AbortController()
          let abortedByCaller = false
          let turnAbortDone: Deferred.Deferred<void> | null = null

          const fireServerAbortOnce = (): Effect.Effect<void> => {
            if (!logAbort.signal.aborted) logAbort.abort()
            if (turnAbortDone) {
              return Deferred.await(turnAbortDone)
            }
            const done = Deferred.makeUnsafe<void>()
            turnAbortDone = done
            inFlightServerAbort = done
            return client.abort(serverSessionId, { reason: "user", stopSession: false }).pipe(
              Effect.ignore,
              Effect.ensuring(
                Effect.sync(() => {
                  if (inFlightServerAbort === done) {
                    inFlightServerAbort = null
                  }
                  Deferred.doneUnsafe(done, Exit.void)
                })
              )
            )
          }

          const onCallerSignalAbort = (): void => {
            abortedByCaller = true
            logAbort.abort()
            uiEffectRunner.runFireAndForget("tui.abortTurnSignal", fireServerAbortOnce())
          }
          if (turnOpts.signal?.aborted) {
            abortedByCaller = true
            activeTurn = false
            yield* Queue.end(queue)
            return
          }
          turnOpts.signal?.addEventListener("abort", onCallerSignalAbort, { once: true })

          if (inFlightServerAbort) {
            yield* Deferred.await(inFlightServerAbort)
          }
          if (abortedByCaller || turnOpts.signal?.aborted) {
            activeTurn = false
            turnOpts.signal?.removeEventListener("abort", onCallerSignalAbort)
            yield* Queue.fail(queue, new ChatProviderError({ message: "Interrupted" }))
            return
          }

          history.push({
            role: "user",
            content: prompt,
            ...(turnOpts.images && turnOpts.images.length > 0 ? { images: turnOpts.images } : {})
          })

          // Always synchronize the active TUI endpoint (provider, baseUrl, protocol, model,
          // contextLimit) to the server session BEFORE sending the turn so a switched local
          // or cloud model can never race ahead of fire-and-forget configureSession.
          yield* ensureServerEndpointSyncedEffect()

          const before = yield* client.getSession(serverSessionId).pipe(
            Effect.mapError((err) => new ChatProviderError({ message: err.message }))
          )

          yield* client
            .prompt(serverSessionId, {
              prompt,
              ...(turnOpts.images && turnOpts.images.length > 0 ? { images: turnOpts.images } : {})
            })
            .pipe(
              Effect.catchTag("SessionBusyError", () =>
                client
                  .abort(serverSessionId, { reason: "steer", stopSession: false })
                  .pipe(
                    Effect.ignore,
                    Effect.andThen(
                      client.prompt(serverSessionId, {
                        prompt,
                        ...(turnOpts.images && turnOpts.images.length > 0
                          ? { images: turnOpts.images }
                          : {})
                      })
                    )
                  )
              ),
              Effect.mapError((err) => new ChatProviderError({ message: err.message }))
            )

          let finalReply = ""
          let finalReasoning = ""
          let turnErrorMsg: string | undefined

          yield* client
            .followSessionLog(serverSessionId, {
              afterSeq: before.latestSeq,
              follow: true,
              signal: logAbort.signal
            })
            .pipe(
              Stream.runForEach((entry) =>
                Effect.gen(function* () {
                  if (entry.type === "approval_required" && entry.approval) {
                    const ap = entry.approval
                    if (!turnOpts.onApprovalRequest || turnOpts.signal?.aborted) {
                      yield* client
                        .settleApproval(serverSessionId, ap.approvalID, {
                          decision: "deny",
                          source: "tui"
                        })
                        .pipe(Effect.ignore)
                      return
                    }
                    const rawDec = yield* Effect.promise(() =>
                      turnOpts.onApprovalRequest!({
                        toolName: ap.toolName,
                        summary: ap.summary,
                        rawArgs: ap.rawArgs,
                        ...(ap.reason !== undefined ? { reason: ap.reason } : {})
                      })
                    )
                    const norm = normalizeToolApprovalDecision(rawDec)
                    if (norm.switchToMode) {
                      controller.setPermissionMode(norm.switchToMode)
                    }
                    yield* client
                      .settleApproval(serverSessionId, ap.approvalID, {
                        decision: norm.kind,
                        source: "tui",
                        ...(norm.feedback ? { feedback: norm.feedback } : {})
                      })
                      .pipe(Effect.ignore)
                    return
                  }

                  if (entry.type === "turn_event" && entry.event !== undefined) {
                    const rawEv = entry.event as Record<string, any>
                    const tag = rawEv["_tag"]
                    let ev = rawEv as ChatTurnEvent
                    if (tag === "ToolCallStart") {
                      if (rawEv["name"] === "bash" || rawEv["name"] === "agent") {
                        foregroundToolIds.add(String(rawEv["id"]))
                      }
                      if (rawEv["name"] === "todowrite") {
                        applyRawTodoWriteArgs(rawEv["rawArgs"])
                      }
                    } else if (tag === "ToolCallResult") {
                      foregroundToolIds.delete(String(rawEv["id"]))
                      if (/^Backgrounded \(/i.test(String(rawEv["preview"] ?? ""))) {
                        refreshTasksFromServer()
                      }
                    } else if (tag === "Delta") {
                      finalReply += String(rawEv["text"] ?? "")
                    } else if (tag === "ReasoningDelta") {
                      finalReasoning += String(rawEv["text"] ?? "")
                    } else if (tag === "Done") {
                      const normalizedReasoning =
                        typeof rawEv["reasoning"] === "string"
                          ? rawEv["reasoning"]
                          : typeof rawEv["reasoningText"] === "string"
                            ? rawEv["reasoningText"]
                            : ""
                      const normalizedText = typeof rawEv["text"] === "string" ? rawEv["text"] : ""
                      ev = {
                        ...rawEv,
                        _tag: "Done",
                        text: normalizedText,
                        reasoning: normalizedReasoning
                      } as ChatTurnEvent
                      finalReply = normalizedText
                      finalReasoning = normalizedReasoning
                      turnsCount += 1
                      const u = rawEv["usage"] as Record<string, any> | undefined
                      if (u) {
                        const turnIn = Number(u["inputTokens"] ?? 0)
                        const turnOut = Number(u["outputTokens"] ?? 0)
                        totalInputTokens += turnIn
                        totalOutputTokens += turnOut
                        if (u["cachedInputTokens"]) {
                          cachedInputTokens += Number(u["cachedInputTokens"])
                        }
                        const ctxTok = Number(u["contextTokens"] ?? 0)
                        if (Number.isFinite(ctxTok) && ctxTok > 0) {
                          lastObservedContextTokens = ctxTok
                        } else if (Number.isFinite(turnIn) && turnIn > 0) {
                          lastObservedContextTokens = turnIn + Math.max(0, turnOut)
                        }
                      }
                    } else if (tag === "StatusUpdate" || tag === "CompactionEvent") {
                      return
                    }
                    yield* Queue.offer(queue, ev)
                    return
                  }

                  if (entry.type === "turn_error") {
                    turnErrorMsg = entry.error ?? "Turn failed"
                    logAbort.abort()
                    return
                  }

                  if (entry.type === "turn_aborted" || entry.type === "turn_complete") {
                    logAbort.abort()
                  }
                })
              ),
              Effect.ignore,
              Effect.onInterrupt(() => fireServerAbortOnce()),
              Effect.ensuring(
                Effect.sync(() => {
                  activeTurn = false
                  foregroundToolIds.clear()
                  turnOpts.signal?.removeEventListener("abort", onCallerSignalAbort)
                })
              )
            )

          if (finalReply.length > 0 || finalReasoning.length > 0) {
            history.push({
              role: "assistant",
              content: finalReply,
              ...(finalReasoning.length > 0 ? { reasoningContent: finalReasoning } : {})
            })
          }

          if (abortedByCaller || turnOpts.signal?.aborted) {
            yield* fireServerAbortOnce()
            yield* Queue.fail(queue, new ChatProviderError({ message: "Interrupted" }))
            return
          }
          if (turnErrorMsg !== undefined) {
            yield* Queue.fail(queue, new ChatProviderError({ message: turnErrorMsg }))
            return
          }
          yield* Queue.end(queue)
        })
      ),
    evaluatePostTurnContinuation: (delta): AutonomousContinuationStepView => {
      if (getRawHost()?.evaluatePostTurnContinuation) {
        return getRawHost().evaluatePostTurnContinuation(delta)
      }
      const activeGoal = goalStore.getGoal()
      if (activeGoal) {
        if (delta.wasInterrupted) {
          if (activeGoal.status === "active") goalStore.setStatus("paused")
          return { kind: "stop", reason: "Goal paused by user interrupt." }
        }
        const acct = goalStore.accountTurnUsage({
          tokensDelta: delta.tokensDelta,
          elapsedSeconds: delta.elapsedSeconds,
          emptyResponse: delta.emptyResponse
        })
        const updatedGoal = acct.goal
        if (!updatedGoal) {
          return { kind: "stop", reason: "Goal cleared." }
        }
        if (acct.transitionedToBudgetLimited) {
          return {
            kind: "goal-budget-wrapup",
            goal: updatedGoal,
            prompt: buildGoalBudgetLimitPrompt(updatedGoal)
          }
        }
        if (acct.transitionedToBlockedOnEmpty) {
          return {
            kind: "stop",
            reason: "Goal marked stalled after consecutive empty responses."
          }
        }
        if (updatedGoal.status !== "active") {
          return { kind: "stop", reason: `Goal ${updatedGoal.status}.` }
        }
        const maxCont = options.maxGoalContinuations ?? Number.POSITIVE_INFINITY
        if (updatedGoal.continuationTurns >= maxCont) {
          goalStore.setStatus("paused")
          return {
            kind: "stop",
            reason: `Goal paused after reaching max continuation limit (${maxCont}). Resume with /goal resume.`
          }
        }
        return {
          kind: "goal-continuation",
          goal: updatedGoal,
          prompt: buildGoalContinuationPrompt(updatedGoal)
        }
      }
      const activeRsi = rsiStore.getLoop()
      if (activeRsi) {
        if (delta.wasInterrupted) {
          if (activeRsi.status === "active") rsiStore.setStatus("paused")
          return { kind: "stop", reason: "RSI loop paused by user interrupt." }
        }
        const acct = rsiStore.accountTurn({
          tokensUsed: delta.tokensDelta,
          elapsedSeconds: delta.elapsedSeconds,
          isContinuation: activeRsi.status === "active",
          emptyResponse: delta.emptyResponse
        })
        const updatedRsi = acct.loop
        if (!updatedRsi) {
          return { kind: "stop", reason: "RSI loop cleared." }
        }
        if (acct.transitionedToBudgetLimited) {
          return {
            kind: "rsi-budget-wrapup",
            loop: updatedRsi,
            prompt: buildRsiBudgetLimitPrompt(updatedRsi)
          }
        }
        if (acct.transitionedToBlockedOnEmpty) {
          return {
            kind: "stop",
            reason: "RSI loop marked blocked after consecutive empty responses."
          }
        }
        if (updatedRsi.status !== "active") {
          return { kind: "stop", reason: `RSI loop ${updatedRsi.status}.` }
        }
        const maxCont = options.maxGoalContinuations ?? Number.POSITIVE_INFINITY
        if (updatedRsi.continuationTurns >= maxCont) {
          rsiStore.setStatus("paused")
          return {
            kind: "stop",
            reason: `RSI loop paused after reaching max shift continuation limit (${maxCont}). Resume with /rsi resume.`
          }
        }
        return {
          kind: "rsi-continuation",
          loop: updatedRsi,
          prompt: buildRsiContinuationPrompt(updatedRsi)
        }
      }
      if (delta.wasInterrupted) {
        return { kind: "stop", reason: "Turn interrupted." }
      }
      const maxPersistCont = options.maxGoalContinuations ?? Number.POSITIVE_INFINITY
      if (persistentMode && persistentFollowUpTurns < maxPersistCont) {
        const openTodos = todoStore
          .list()
          .filter((t) => t.status === "pending" || t.status === "in_progress")
          .map((t) => t.content)
        if (openTodos.length > 0) {
          persistentFollowUpTurns += 1
          return {
            kind: "persistent-followup",
            prompt: buildPersistentFollowUpPrompt(openTodos)
          }
        }
      }
      return { kind: "stop", reason: "Turn finished." }
    },
    rewind: (rewindOpts = {}): TurnRewindResult => {
      if (getRawHost()?.rewind) {
        return getRawHost().rewind(rewindOpts)
      }
      const mode: RewindMode = rewindOpts.mode ?? "both"
      const wireMode =
        mode === "code-only" ? "code" : mode === "conversation-only" ? "conversation" : "both"
      const steps =
        rewindOpts.selector?.kind === "steps"
          ? rewindOpts.selector.steps
          : 1
      uiEffectRunner.runFireAndForget(
        "tui.rewind",
        client
          .rewind(serverSessionId, {
            turns: steps,
            mode: wireMode,
            ...(rewindOpts.selector?.kind === "to-turn"
              ? { targetTurn: rewindOpts.selector.turn }
              : {})
          })
          .pipe(Effect.ignore)
      )
      if (mode !== "code-only" && history.length > 0) {
        history = history.slice(0, Math.max(0, history.length - steps * 2))
      }
      turnsCount = Math.max(0, turnsCount - steps)
      return {
        ok: true,
        mode,
        targetTurn: turnsCount,
        rewoundTurns: steps,
        restoredFiles: [],
        removedFiles: [],
        warnings: [],
        message: `Rewound ${steps} turn(s) (${mode}).`
      }
    },
    compactHistoryWithDecision: (focus, compactOpts) => {
      if (getRawHost()?.compactHistoryWithDecision) {
        return getRawHost().compactHistoryWithDecision(focus, compactOpts)
      }
      return client
        .executeCommand(serverSessionId, {
          command: "compact",
          args: {
            ...(focus ? { focus } : {}),
            ...(compactOpts?.driver ? { driver: compactOpts.driver } : {})
          }
        })
        .pipe(
          Effect.map((res) => {
            const d = res.data ?? {}
            const afterTokens = typeof d["afterTokens"] === "number" ? d["afterTokens"] : 0
            if (afterTokens > 0) {
              lastObservedContextTokens = afterTokens
            } else {
              lastObservedContextTokens = undefined
            }
            return {
              beforeMessages: typeof d["beforeMessages"] === "number" ? d["beforeMessages"] : history.length,
              afterMessages: typeof d["afterMessages"] === "number" ? d["afterMessages"] : Math.min(2, history.length),
              beforeTokens: typeof d["beforeTokens"] === "number" ? d["beforeTokens"] : 0,
              afterTokens,
              summary: res.output || "Compacted conversation history.",
              usedModel: Boolean(d["usedModel"])
            }
          }),
          Effect.orElseSucceed(() => ({
            beforeMessages: 0,
            afterMessages: 0,
            beforeTokens: 0,
            afterTokens: 0,
            summary: "Nothing to compact.",
            usedModel: false
          }))
        )
    },
    runForkedSkill: (skillName, args = "", skillOpts) => {
      if (getRawHost()?.runForkedSkill) {
        return getRawHost().runForkedSkill(skillName, args, skillOpts)
      }
      return Effect.succeed({
        ok: false,
        content: `Skill '/${skillName}' requires standalone session access.`,
        preview: "unsupported"
      })
    },
    runEphemeralSideQuery: (question, sideOpts = {}) => {
      if (getRawHost()?.runEphemeralSideQuery) {
        return getRawHost().runEphemeralSideQuery(question, sideOpts)
      }
      const messages: ReadonlyArray<ChatMessage> = [
        {
          role: "system",
          content: `${effectiveSystemPrompt ?? "You are Psionic Code."}\n\nAnswer concisely from existing context without calling tools.`
        },
        ...history,
        { role: "user", content: question.trim() }
      ]
      return streamChatTurn(endpoint, messages, {
        toolChoice: "none",
        reasoningEffort: "low",
        retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
        signal: sideOpts.signal
      })
    },
    ...(options.bootLocalPsionicModel !== undefined
      ? { bootLocalPsionicModel: options.bootLocalPsionicModel }
      : {}),
    ...(options.ensureLocalPsionicPort !== undefined
      ? { ensureLocalPsionicPort: options.ensureLocalPsionicPort }
      : {}),
    restoreLoadedSession: (loaded: LoadedSession, writer?: SessionTranscriptWriter) => {
      transcriptWriter = writer
      sessionId = makeSessionId(writer?.sessionId ?? loaded.summary.sessionId)
      history = [...loaded.history]
      turnsCount = loaded.summary.turns
      lastObservedContextTokens = undefined
      if (!getRawHost()?.getTodoStore?.()) {
        suppressTodoPersist = true
        try {
          const restored: Array<TodoItem> = []
          for (const rawItem of loaded.todos ?? []) {
            const dec = Schema.decodeUnknownOption(TodoItemSchema)(rawItem)
            if (dec._tag === "Some") restored.push(dec.value)
          }
          todoStore.replaceAll(restored)
        } finally {
          suppressTodoPersist = false
        }
      }
      getRawHost()?.restoreLoadedSession?.(loaded, writer)
    },
    forkToTranscript: (writer?: SessionTranscriptWriter) => {
      transcriptWriter = writer
      if (writer) {
        sessionId = makeSessionId(writer.sessionId)
        if (!getRawHost()?.getTodoStore?.() && todoStore.list().length > 0) {
          writer.recordTodoSnapshot?.(todoStore.list())
        }
      }
      getRawHost()?.forkToTranscript?.(writer)
    },
    setDynamicTools: (tools: ReadonlyArray<WorkspaceTool>) => {
      getRawHost()?.setDynamicTools?.(tools)
    },
    bindContainer: (binding: unknown) => {
      getRawHost()?.bindContainer?.(binding)
    },
    unbindContainer: () => {
      getRawHost()?.unbindContainer?.()
    },
    prewarmPrefix: () => {
      const rawHost = getRawHost()
      if (rawHost?.prewarmPrefix) {
        rawHost.prewarmPrefix()
        return
      }
      uiEffectRunner.runFireAndForget(
        "tui.prewarmPrefix",
        client.executeCommand(serverSessionId, { command: "prewarm" }).pipe(Effect.ignore)
      )
    },
    setAskUserQuestionHandler: (handler) => {
      getRawHost()?.setAskUserQuestionHandler?.(handler)
    },
    appendBashEscapeContext: (entry) => {
      history.push({
        role: "user",
        content: `<bash-input>! ${entry.command}</bash-input>\n<bash-stdout>${entry.stdout}</bash-stdout>${entry.stderr ? `\n<bash-stderr>${entry.stderr}</bash-stderr>` : ""}`
      })
      getRawHost()?.appendBashEscapeContext?.(entry)
    },
    disposeLsp: () => {
      getRawHost()?.disposeLsp?.()
    },
    disposeTasks: async () => {
      eventSubActive = false
      if (ownedScope) {
        const s = ownedScope
        ownedScope = undefined
        await Effect.runPromiseWith(Context.empty())(Scope.close(s, Exit.void).pipe(Effect.ignore))
      }
    }
  }

  uiEffectRunner.runFireAndForget(
    "tui.initialSnapshot",
    client.getSnapshot(serverSessionId).pipe(
      Effect.tap((snap) =>
        Effect.sync(() => {
          if (Array.isArray(snap.turnSnapshots) && snap.turnSnapshots.length > 0) {
            turnSnapshotsCache = snap.turnSnapshots as unknown as Array<TurnSnapshotSummary>
          }
        })
      ),
      Effect.ignore
    )
  )

  return controller
}
