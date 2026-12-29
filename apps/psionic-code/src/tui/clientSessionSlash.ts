/**
 * Thin-client slash command router and task-summary projection helpers for `clientSession.ts`.
 */
import type { SessionTaskSummary } from "@openagentsinc/agent/protocol/index.ts"
import { earnCapabilities } from "#capabilities/earn"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import { GoalStore } from "../chat/goalMode.ts"
import { parseAgentPermissionMode, type AgentPermissionMode } from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import { ensureZeratulStackReady } from "@openagentsinc/agent/sidecars/zeratulZealotStack.ts"
import {
  formatDayToDayProfileStatusText,
  readLocalDayToDayState,
  writeLocalDayToDayState
} from "./daemonZeratulClient.ts"
import {
  EXPECTED_ZEALOT_CARTRIDGE_COUNT,
  countVerifiedDiskCartridges
} from "./zeratulDiagnostics.ts"
import {
  formatDayToDayProfileLabel,
  isValidDayToDayProfileInput,
  normalizeDayToDayProfileName
} from "./zeratulHud.ts"
import {
  PSIONIC_ZERATUL_MODEL_ID,
  isSupportedLocalZeratulModel,
  matchCatalogModel,
  optionToEndpoint,
  resolveCanonicalLocalPsionicEndpoint,
  type AvailableModelOption,
  type ChatEndpoint,
  type ExecutionMode
} from "../chat/provider.ts"
import { parseSlashCommand, type CommandDescriptor } from "../contracts/command.ts"
import { makeTaskId, type AgentId } from "../contracts/ids.ts"
import type {
  BackgroundTaskKind,
  TaskState,
  TuiSessionController
} from "../contracts/sessionView.ts"
import { getHostActiveCommandDescriptors } from "../plugins/coreCommandContributors.ts"
import { getSlashCommandOwnerPluginId } from "../plugins/corePluginContributors.ts"
import { TodoStore } from "../tools/extraTools.ts"
import { getOrCreateTuiJarvisExecutor } from "./uiJarvisTuiExecutor.ts"

export function normalizeTaskKind(raw: string): BackgroundTaskKind {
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

export function mapSummaryTaskToState(t: SessionTaskSummary, ownerAgentId: AgentId): TaskState {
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
    readonly addDirectory?:
      | ((dirPath: string) => {
          readonly ok: boolean
          readonly path?: string | undefined
          readonly alreadyAdded?: boolean | undefined
          readonly error?: string | undefined
        })
      | undefined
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
  if (cmd === "status")
    return { kind: "output", text: "", openModal: "config", modalArgs: "status" }
  if (cmd === "usage" || cmd === "cost") return { kind: "output", text: "", openModal: "stats" }
  if (cmd === "tasks" || cmd === "bashes")
    return { kind: "output", text: "", openModal: "tasks", modalArgs: arg }
  if (cmd === "todos" || cmd === "todo") {
    const store = state.todoStore
    const sub = arg
      .split(/\s+/)
      .filter((p) => p.length > 0)[0]
      ?.toLowerCase()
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
        text:
          count > 0
            ? `Cleared ${count} session ${count === 1 ? "todo" : "todos"}.`
            : "No active todos to clear."
      }
    }
    if (sub === "show" || sub === "auto" || sub === "expand" || sub === "on") {
      return { kind: "todos-overlay", action: "show", text: "Todo overlay mode set to auto." }
    }
    if (sub === "compact" || sub === "collapse" || sub === "mini") {
      return { kind: "todos-overlay", action: "compact", text: "Todo overlay mode set to compact." }
    }
    if (sub === "hide" || sub === "off") {
      return {
        kind: "todos-overlay",
        action: "hide",
        text: "Todo overlay hidden (run /todos show to re-enable)."
      }
    }
    return { kind: "output", text: "Usage: /todos [clear | show | hide | compact]" }
  }
  if (cmd === "context") return { kind: "output", text: "", openModal: "context" }
  if (cmd === "doctor") return { kind: "output", text: "", openModal: "doctor" }
  if (cmd === "hooks") return { kind: "output", text: "", openModal: "hooks" }
  if (cmd === "plugins" || cmd === "plugin")
    return { kind: "output", text: "", openModal: "plugins", modalArgs: arg }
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
  if (
    typeof __PSIONIC_FEATURE_EARN__ !== "undefined" &&
    __PSIONIC_FEATURE_EARN__ &&
    cmd === "earn"
  ) {
    return (
      earnCapabilities.handleSlashCommand(arg) ?? {
        kind: "output",
        text: "",
        openModal: "earn",
        modalArgs: arg
      }
    )
  }
  if (cmd === "memory") return { kind: "output", text: "", openModal: "memory" }
  if (cmd === "team") return { kind: "output", text: "", openModal: "team" }
  if (cmd === "permissions") return { kind: "output", text: "", openModal: "permissions" }
  if (cmd === "keybindings" || cmd === "keys")
    return { kind: "output", text: "", openModal: "keybindings" }
  if (cmd === "help" || cmd === "?") return { kind: "output", text: "", openModal: "help" }
  if (cmd === "shortcuts") return { kind: "output", text: "", openModal: "shortcuts" }
  if (cmd === "copy") return { kind: "output", text: "", openModal: "copy" }
  if (cmd === "btw") return { kind: "output", text: "", openModal: "btw", modalArgs: arg }
  if (cmd === "output-style")
    return { kind: "output", text: "", openModal: "output-style", modalArgs: arg }
  if (cmd === "color") return { kind: "output", text: "", openModal: "color", modalArgs: arg }
  if (cmd === "search") return { kind: "output", text: "", openModal: "search", modalArgs: arg }
  if (cmd === "find") return { kind: "output", text: "", openPicker: "find", searchQuery: arg }
  if (cmd === "resume" || cmd === "continue") {
    return { kind: "resume", ...(arg.length > 0 ? { selector: arg } : {}) }
  }
  if (cmd === "fork") return { kind: "fork" }
  if (cmd === "export") {
    if (!arg) {
      return {
        kind: "export",
        redact: false,
        allSubagents: false,
        force: false,
        openModal: "export"
      }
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
      return {
        kind: "rewind",
        mode: "both",
        ok: true,
        rewoundTurns: n,
        text: `Rewound ${n} turn(s).`
      }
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
  if (cmd === "agent") {
    const lower = arg.trim().toLowerCase()
    if (lower === "jarvis" || lower.startsWith("jarvis ")) {
      const subArgs = arg.trim().slice("jarvis".length).trim()
      const exec = getOrCreateTuiJarvisExecutor(state.cwd ?? process.cwd(), {
        persistDocsToDisk: true
      })
      return {
        kind: "output",
        text: exec.handleSlashSubcommandSync(subArgs)
      }
    }
    if (lower.length === 0 || lower === "status") {
      const ep = state.getEndpoint()
      const diskInfo = countVerifiedDiskCartridges()
      const strategy =
        ep.executionStrategy ?? (isSupportedLocalZeratulModel(ep.model) ? "zeratul-crafted" : "kv-append")
      const dayToDay = readLocalDayToDayState()
      return {
        kind: "output",
        text: [
          `Active primary target: ${ep.model} (${ep.provider} · strategy=${strategy})`,
          `Zealot System One:     ${diskInfo.count > 0 ? `verified (${diskInfo.count}/${EXPECTED_ZEALOT_CARTRIDGE_COUNT} ZCT1 cartridges on disk)` : `missing [${diskInfo.missingItems.join(", ")}]`}`,
          `Day-to-Day Profile:    ${formatDayToDayProfileLabel(dayToDay.profile)} (cap $${dayToDay.budgetUsd.toFixed(2)} GA)`,
          "Usage: /agent zeratul | /agent pq4a | /agent status  (or press Shift+Tab to cycle)"
        ].join("\n")
      }
    }
    const target =
      lower === "zeratul" || lower === "psionic/zeratul" || lower === "agent/zeratul"
        ? PSIONIC_ZERATUL_MODEL_ID
        : lower === "pq4a" || lower === "local/pq4a" || lower === "raw"
          ? "local/pq4a"
          : arg.trim()
    const match = matchCatalogModel(state.getCatalog(), target)
    if (match?.localPsionic && match.status === "local-installed") {
      return { kind: "boot-local-psionic", option: match, spec: match.localPsionic }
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
      : (resolveCanonicalLocalPsionicEndpoint(target) ?? { ...state.getEndpoint(), model: target })
    if (isSupportedLocalZeratulModel(nextEp.model)) {
      void ensureZeratulStackReady({ autoDownload: true }).catch(() => undefined)
    }
    state.setEndpoint(nextEp)
    return {
      kind: "output",
      text: `Switched model to ${nextEp.model} (${nextEp.provider}).`,
      switchedEndpoint: nextEp
    }
  }
  if (cmd === "profile") {
    const low = arg.trim().toLowerCase()
    if (low.length === 0 || low === "status") {
      const cur = readLocalDayToDayState()
      return { kind: "output", text: formatDayToDayProfileStatusText(cur) }
    }
    if (!isValidDayToDayProfileInput(low)) {
      return {
        kind: "output",
        text: "Usage: /profile <frugal|balanced|max-speed|status>"
      }
    }
    const nextProfile = normalizeDayToDayProfileName(low)
    const updated = writeLocalDayToDayState({ profile: nextProfile })
    return {
      kind: "output",
      text: `Day-to-Day profile switched to ${formatDayToDayProfileLabel(updated.profile)} (cap $${updated.budgetUsd.toFixed(2)} GA).`
    }
  }
  if (cmd === "analysis") {
    return {
      kind: "output",
      text: "",
      openModal: "analysis",
      ...(arg.length > 0 ? { modalArgs: arg } : {})
    }
  }
  if (cmd === "model") {
    if (!arg) return { kind: "output", text: "", openModal: "model" }
    const match = matchCatalogModel(state.getCatalog(), arg)
    if (match?.localPsionic && match.status === "local-installed") {
      return { kind: "boot-local-psionic", option: match, spec: match.localPsionic }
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
    if (
      low === "off" ||
      low === "low" ||
      low === "medium" ||
      low === "high" ||
      low === "xhigh" ||
      low === "auto"
    ) {
      state.setReasoningEffort(low)
      return { kind: "output", text: `Reasoning effort set to ${low}.`, switchedEffort: low }
    }
    return {
      kind: "output",
      text: `Current reasoning effort: ${state.getReasoningEffort()}. Usage: /effort <off|low|medium|high|xhigh|auto>`
    }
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
    const next = arg
      ? arg.toLowerCase() !== "off" && arg.toLowerCase() !== "false"
      : !state.isPersistentMode()
    state.setPersistentMode(next)
    return {
      kind: "persistent-changed",
      enabled: next,
      text: `Persistent mode ${next ? "enabled" : "disabled"}.`
    }
  }
  if (cmd === "coordinator") {
    const next = arg
      ? arg.toLowerCase() !== "off" && arg.toLowerCase() !== "false"
      : !state.isCoordinatorMode()
    state.setCoordinatorMode(next)
    return {
      kind: "coordinator-changed",
      enabled: next,
      text: `Coordinator mode ${next ? "enabled" : "disabled"}.`
    }
  }
  if (cmd === "login") {
    if (arg.startsWith("oa_") || arg.startsWith("sk-"))
      return { kind: "login-api-key", apiKey: arg }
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
      return {
        kind: "output",
        text: g ? `Active goal (${g.status}): ${g.objective}` : "No active goal."
      }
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
      return {
        kind: "output",
        text: "Adding secondary workspace directories is not available in this session."
      }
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
        setEndpoint: (ep) => {
          endpoint = ep
        },
        getCatalog: () => [],
        getPermissionMode: () => perm,
        setPermissionMode: (m) => {
          perm = m
        },
        getReasoningEffort: () => effort,
        setReasoningEffort: (e) => {
          effort = e
        },
        isPersistentMode: () => persistent,
        setPersistentMode: (v) => {
          persistent = v
        },
        isCoordinatorMode: () => coordinator,
        setCoordinatorMode: (v) => {
          coordinator = v
        },
        goalStore,
        todoStore,
        cwd: options.cwd,
        commands: getHostActiveCommandDescriptors()
      })
  }
}
