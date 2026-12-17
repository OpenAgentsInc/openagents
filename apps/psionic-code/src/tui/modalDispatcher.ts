/**
 * Unified modal stack coordinator and Wave 3 modal dispatcher extracted from
 * `chatApp.ts`. Covers active modals only (`/config`, `/permissions`, `/tasks`,
 * `/agents`, `/hooks`, `/diff`, `/export`, `/plan`, `/keybindings`, `/output-style`,
 * `/color`, `/rewind` + `/undo`, `/memory`, `/team`, `/doctor`, `/context`,
 * `/resume`, `/help`, `/shortcuts`, `/btw`, `/mcp`, `/skills`, `/stats`,
 * `/terminal-setup`, `/copy`, `GlobalSearchModal`, `HistorySearchModal`,
 * `TrustDialog`, `PlanApprovalModal`, `QuestionModal`, and safety guards).
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import type { BoxRenderable, CliRenderer } from "@opentui/core"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { MailboxMessage } from "../agents/mailbox.ts"
import type { PromptHistoryRecord } from "../chat/history.ts"
import type { PermissionRule } from "../chat/permissions.ts"
import { resolvePlanFilePath } from "../chat/planStore.ts"
import { readStoredPreferences, type PreferenceTuiScreenMode, type ReasoningEffortProfile } from "../chat/preferences.ts"
import type { ChatSession } from "../chat/session.ts"
import { listSavedSessions, loadSavedSession, type LoadedSession, type SavedSessionSummary } from "../chat/transcript.ts"
import { HOOK_EVENT_NAMES, type HookConfigSource, type HookDefinition } from "../hooks/schema.ts"
import type { McpManager } from "../mcp/client.ts"
import { resolveUserSettingsPath, updateSettingsFileSync } from "../runtime/settingsCascade.ts"
import type { AskUserQuestionRequest, AskUserQuestionResponse } from "../tools/askUserQuestionTool.ts"
import { ALLOWED_SESSION_COLORS, type SessionAccentColor } from "../tools/configTool.ts"
import type { PlanApprovalDecision, PlanApprovalRequest } from "../tools/planTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import { createBtwModalDescriptor, createBtwStreamRunner, renderBtwModal, type BtwModalState } from "./btwModal.ts"
import { createContextModalDescriptor, renderContextModal, type ContextModalState } from "./contextModal.ts"
import { createCopyPickerModalDescriptor, extractCopyableEntries, renderCopyPickerModal } from "./copyPicker.ts"
import { createDiffModalDescriptor, parseGitDiffIntoFileEntries, renderDiffModal } from "./diffModal.ts"
import { createDoctorModalDescriptor, renderDoctorModal, type DoctorModalState } from "./doctorModal.ts"
import { renderElicitationModal, type ElicitationModalState } from "./elicitationModal.ts"
import { createGlobalSearchModal, renderGlobalSearchModal, type GlobalSearchModalState } from "./globalSearchModal.ts"
import {
  createHelpModalDescriptor, createShortcutOverlayDescriptor, renderHelpModal, renderShortcutOverlay,
  type HelpModalState, type ShortcutOverlayState
} from "./helpOverlay.ts"
import { createHistorySearchModal, renderHistorySearchModal, type HistorySearchModalState } from "./historySearchModal.ts"
import {
  TranscriptSearchController, computePickerVisibleCount, createConfigModalDescriptor,
  createConfigPickerState, createInteractivePickerState, createMcpPickerState,
  createModelPickerModalDescriptor, createModelPickerState, createThemePickerState,
  reduceInteractivePickerKey, renderConfigModal, renderInteractivePicker, renderTranscriptSearchOverlay,
  type ConfigItemPayload, type ConfigModalScope, type ConfigModalSettingId, type ConfigModalSettingValue,
  type ConfigModalTabId, type ConfigModalValues, type ConfigSettingKey, type InteractivePickerItem,
  type InteractivePickerState, type McpPickerPayload, type ThemePickerPayload
} from "./interactivePickers.ts"
import {
  computeResumeVisibleCount, createResumePickerState, reduceResumePickerKey, renderResumePicker,
  type ResumePickerState
} from "./resumePicker.ts"
import { getDefaultKeybindingsTemplate, resolveKeybindingsFilePath, type KeymapDispatcher } from "./keymap.ts"
import { createMcpManagerModalDescriptor, renderMcpManagerModal, type McpManagerModalState } from "./mcpManagerModal.ts"
import {
  createModalStackController, type ModalKeyInput, type ModalKeyResult,
  type ModalOverlayDescriptor, type ModalStackController
} from "./modalPrimitives.ts"
import { createAgentsModalDescriptor, renderAgentsModal, type AgentsModalState } from "./modals/agentsModal.ts"
import { createExportModalDescriptor, renderExportModal, type ExportModalState } from "./modals/exportModal.ts"
import { createHooksModalDescriptor, renderHooksModal, type HooksModalState } from "./modals/hooksModal.ts"
import { createMemoryModalDescriptor, renderMemoryModal, type MemoryModalState } from "./modals/memoryModal.ts"
import {
  createBypassPermissionsDialogDescriptor, createInvalidSettingsDialogDescriptor,
  createMCPServerMultiselectDialogDescriptor, createWorktreeExitDialogDescriptor,
  renderBypassPermissionsDialog, renderInvalidSettingsDialog, renderMCPServerMultiselectDialog,
  renderWorktreeExitDialog, type BypassPermissionsDialogState, type InvalidSettingsDialogState,
  type MCPServerMultiselectState, type WorktreeExitDialogState
} from "./modals/safetyGuards.ts"
import { createSkillsModalDescriptor, discoveredSkillToModalItem, renderSkillsModal, type SkillsModalState } from "./modals/skillsModal.ts"
import { createTeamModalDescriptor, renderTeamModal, type TeamModalState } from "./modals/teamModal.ts"
import { createPermissionsModalDescriptor, renderPermissionsModal } from "./permissionsModal.ts"
import { createPlanApprovalModalDescriptor, renderPlanApprovalModal, type PlanApprovalModalState } from "./planApprovalModal.ts"
import { createQuestionModalDescriptor, renderQuestionModal, type QuestionModalState } from "./questionModal.ts"
import { renderRewindModal, type RewindModalState } from "./rewindModal.ts"
import { StatsModalController, mountStatsModal } from "./statsModal.ts"
import { createTasksModalDescriptor, renderTasksModal, taskStateToModalEntry } from "./tasksModal.ts"
import { copyToClipboardUnified } from "./terminalProtocol.ts"
import { TerminalSetupModalController, mountTerminalSetupModal } from "./terminalSetupModal.ts"
import type { PsionicThemeTokens, ThemePreferenceName } from "./theme.ts"
import { createTrustDialogDescriptor, renderTrustDialog, type TrustDialogResult, type TrustDialogState } from "./trustDialog.ts"
import { createUiEffectRunner, type UiEffectRunner } from "./uiEffectRunner.ts"

interface ChatSessionRc09Seam {
  removePermissionRule?: ((rule: Pick<PermissionRule, "toolName" | "behavior" | "pattern">) => boolean) | undefined
  removeDirectory?: ((dirPath: string) => boolean) | undefined
  reloadCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
}

/** Canonical Wave 3 + P3 modal IDs supported by `chatApp.ts` modal dispatch. */
export const WAVE3_MODAL_IDS = [
  "config", "status", "usage", "model", "permissions", "tasks", "diff", "copy",
  "resume", "context", "doctor", "help", "shortcuts", "keybindings", "plan",
  "btw", "mcp", "hooks", "agents", "skills", "memory", "team", "export",
  "stats", "terminal-setup", "search", "history-search", "theme", "output-style",
  "color", "rewind", "bypass-permissions", "invalid-settings", "mcp-multiselect", "worktree-exit"
] as const

export type Wave3ModalId = (typeof WAVE3_MODAL_IDS)[number]

export type ModalCustomRenderer = (
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens
) => void

export interface ChatAppModalCoordinator {
  readonly stack: ModalStackController
  readonly isOpen: () => boolean
  readonly hasBlocking: () => boolean
  readonly pushDescriptor: <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>,
    customRender?: ModalCustomRenderer | undefined
  ) => void
  readonly dispatchKey: (key: ModalKeyInput) => ModalKeyResult
  readonly notifyResize: (cols: number, rows: number) => void
  readonly renderTop: (renderer: CliRenderer, container: BoxRenderable, theme: PsionicThemeTokens) => boolean
  readonly clear: () => void
}

const MODAL_KIND_RENDERERS: Readonly<
  Record<string, (r: CliRenderer, c: BoxRenderable, th: PsionicThemeTokens, st: unknown) => void>
> = {
  "trust-dialog": (r, c, th, st) => renderTrustDialog(r, c, th, st as TrustDialogState),
  "rewind-modal": (r, c, th, st) => renderRewindModal(r, c, th, st as RewindModalState),
  "plan-approval-modal": (r, c, th, st) => renderPlanApprovalModal(r, c, th, st as PlanApprovalModalState),
  "question-modal": (r, c, th, st) => renderQuestionModal(r, c, th, st as QuestionModalState),
  context: (r, c, th, st) => renderContextModal(r, c, th, st as ContextModalState),
  doctor: (r, c, th, st) => renderDoctorModal(r, c, th, st as DoctorModalState),
  shortcuts: (r, c, th, st) => renderShortcutOverlay(r, c, th, st as ShortcutOverlayState),
  help: (r, c, th, st) => renderHelpModal(r, c, th, st as HelpModalState),
  btw: (r, c, th, st) => renderBtwModal(r, c, th, st as BtwModalState),
  mcp: (r, c, th, st) => renderMcpManagerModal(r, c, th, st as McpManagerModalState),
  "mcp-elicitation": (r, c, th, st) => renderElicitationModal(r, c, th, st as ElicitationModalState),
  "hooks-modal": (r, c, th, st) => renderHooksModal(r, c, th, st as HooksModalState),
  "agents-modal": (r, c, th, st) => renderAgentsModal(r, c, th, st as AgentsModalState),
  "skills-modal": (r, c, th, st) => renderSkillsModal(r, c, th, st as SkillsModalState),
  "memory-modal": (r, c, th, st) => renderMemoryModal(r, c, th, st as MemoryModalState),
  "team-modal": (r, c, th, st) => renderTeamModal(r, c, th, st as TeamModalState),
  "export-modal": (r, c, th, st) => renderExportModal(r, c, th, st as ExportModalState),
  "bypass-permissions-dialog": (r, c, th, st) => renderBypassPermissionsDialog(r, c, th, st as BypassPermissionsDialogState),
  "invalid-settings-dialog": (r, c, th, st) => renderInvalidSettingsDialog(r, c, th, st as InvalidSettingsDialogState),
  "mcp-server-multiselect-dialog": (r, c, th, st) => renderMCPServerMultiselectDialog(r, c, th, st as MCPServerMultiselectState),
  "worktree-exit-dialog": (r, c, th, st) => renderWorktreeExitDialog(r, c, th, st as WorktreeExitDialogState),
  "global-search": (r, c, th, st) => {
    for (const child of [...c.getChildren()]) c.remove(child)
    c.add(renderGlobalSearchModal(r, st as GlobalSearchModalState, th))
  },
  "history-search": (r, c, th, st) => {
    for (const child of [...c.getChildren()]) c.remove(child)
    c.add(renderHistorySearchModal(r, st as HistorySearchModalState, th))
  }
}

export function createChatAppModalCoordinator(options?: {
  readonly onChange?: (() => void) | undefined
}): ChatAppModalCoordinator {
  const stack = createModalStackController()
  const customRenderers = new Map<string, ModalCustomRenderer>()

  const pruneStaleRenderers = (): void => {
    const activeIds = new Set(stack.list().map((entry) => entry.descriptor.id))
    for (const id of [...customRenderers.keys()]) {
      if (!activeIds.has(id)) customRenderers.delete(id)
    }
  }

  return {
    stack,
    isOpen: () => stack.isOpen(),
    hasBlocking: () => stack.hasBlocking(),
    pushDescriptor<TState, TResult>(
      descriptor: ModalOverlayDescriptor<TState, TResult>,
      customRender?: ModalCustomRenderer | undefined
    ): void {
      if (customRender) customRenderers.set(descriptor.id, customRender)
      else customRenderers.delete(descriptor.id)
      stack.push(descriptor)
      options?.onChange?.()
    },
    dispatchKey(key: ModalKeyInput): ModalKeyResult {
      const outcome = stack.dispatchKey(key)
      pruneStaleRenderers()
      if (outcome.handled) options?.onChange?.()
      return outcome
    },
    notifyResize(cols: number, rows: number): void {
      stack.notifyResize(cols, rows)
      if (stack.isOpen()) options?.onChange?.()
    },
    renderTop(renderer: CliRenderer, container: BoxRenderable, theme: PsionicThemeTokens): boolean {
      const top = stack.top()
      if (!top) {
        for (const child of [...container.getChildren()]) container.remove(child)
        return false
      }
      const custom = customRenderers.get(top.descriptor.id)
      if (custom) { custom(renderer, container, theme); return true }
      const fn = MODAL_KIND_RENDERERS[top.descriptor.kind]
      if (!fn) return false
      fn(renderer, container, theme, top.descriptor.getState())
      return true
    },
    clear(): void {
      customRenderers.clear()
      stack.clear()
      options?.onChange?.()
    }
  }
}

export function resolveScopeSettingsFilePath(
  scope: Exclude<ConfigModalScope, "session">,
  options: { readonly cwd: string; readonly homeDir?: string | undefined }
): { readonly filePath: string; readonly layer: "user" | "project" | "local" } {
  if (scope === "userSettings") {
    return { filePath: resolveUserSettingsPath(options.homeDir), layer: "user" }
  }
  const fileName = scope === "projectSettings" ? "settings.json" : "settings.local.json"
  const layer = scope === "projectSettings" ? "project" : "local"
  const openAgentsCandidate = path.join(options.cwd, ".openagents", fileName)
  const psionicCandidate = path.join(options.cwd, ".psionic", fileName)
  const filePath =
    !fs.existsSync(psionicCandidate) && fs.existsSync(openAgentsCandidate)
      ? openAgentsCandidate
      : psionicCandidate
  return { filePath, layer }
}

export function persistSettingsPatchToScope(
  patch: Readonly<Record<string, unknown>>,
  scope: ConfigModalScope,
  options: { readonly cwd: string; readonly homeDir?: string | undefined }
): string | undefined {
  if (scope === "session" || Object.keys(patch).length === 0) return undefined
  const { filePath, layer } = resolveScopeSettingsFilePath(scope, options)
  updateSettingsFileSync(
    filePath,
    (current) => {
      const next: Record<string, unknown> = { ...current }
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete next[k]
        else next[k] = v
      }
      return next
    },
    { layer }
  )
  return filePath
}

function serializeHooksForScopeMap(
  hooks: ReadonlyArray<HookDefinition>
): Record<string, ReadonlyArray<Record<string, unknown>>> {
  const byEvent: Record<string, Array<Record<string, unknown>>> = {}
  for (const hook of hooks) {
    if (!HOOK_EVENT_NAMES.includes(hook.event)) continue
    const entry: Record<string, unknown> = { type: hook.type }
    for (const k of [
      "name", "matcher", "if", "command", "url", "headers", "envAllowlist",
      "prompt", "model", "timeoutMs", "onFailure", "async", "maxTurns", "tools"
    ] as const) {
      if (hook[k] !== undefined) entry[k] = hook[k]
    }
    const list = byEvent[hook.event] ?? (byEvent[hook.event] = [])
    list.push(entry)
  }
  return byEvent
}

export function persistHooksToSettingsByScope(
  allHooks: ReadonlyArray<HookDefinition>,
  options: {
    readonly cwd: string
    readonly homeDir?: string | undefined
    readonly touchedSource?: HookConfigSource | undefined
  }
): ReadonlyArray<string> {
  const normalizeEditableScope = (
    src: HookConfigSource | undefined
  ): Exclude<ConfigModalScope, "session"> | undefined => {
    if (src === "policy") return undefined
    if (src === "userSettings" || src === "projectSettings" || src === "localSettings") return src
    return "localSettings"
  }

  const targetScopes = new Set<Exclude<ConfigModalScope, "session">>()
  if (options.touchedSource) {
    const mapped = normalizeEditableScope(options.touchedSource)
    if (mapped) targetScopes.add(mapped)
  } else {
    targetScopes.add("localSettings")
    targetScopes.add("projectSettings")
    targetScopes.add("userSettings")
  }

  const written: Array<string> = []
  for (const scope of targetScopes) {
    const matching = allHooks.filter((h) => normalizeEditableScope(h.source) === scope)
    const serializedMap = serializeHooksForScopeMap(matching)
    const filePath =
      scope === "localSettings"
        ? path.join(options.cwd, ".psionic", "settings.local.json")
        : resolveScopeSettingsFilePath(scope, options).filePath
    const layer = scope === "userSettings" ? "user" : scope === "projectSettings" ? "project" : "local"
    if (matching.length === 0 && !fs.existsSync(filePath)) continue
    updateSettingsFileSync(
      filePath,
      (current) => {
        const next: Record<string, unknown> = { ...current }
        if (Object.keys(serializedMap).length === 0) delete next["hooks"]
        else next["hooks"] = serializedMap
        return next
      },
      { layer }
    )
    written.push(filePath)
  }
  return written
}

function isSafeCustomAgentMarkdownPath(filePath: string, cwd: string, homeDir?: string): boolean {
  const resolved = path.resolve(filePath)
  if (!resolved.endsWith(".md")) return false
  const allowedRoots = [
    path.resolve(cwd, ".agents", "agents"),
    path.resolve(cwd, ".openagents", "agents"),
    path.resolve(cwd, ".psionic", "agents"),
    ...(homeDir
      ? [
          path.resolve(homeDir, ".openagents", "psionic-code", "agents"),
          path.resolve(homeDir, ".openagents", "agents"),
          path.resolve(homeDir, ".agents", "agents")
        ]
      : [])
  ]
  return allowedRoots.some((root) => {
    const rel = path.relative(root, resolved)
    return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
  })
}

export function createSearchablePickerModalDescriptor<T>(options: {
  readonly id: string
  readonly title: string
  readonly items: ReadonlyArray<InteractivePickerItem<T>>
  readonly initialSelectedId?: string | undefined
  readonly showPreview?: boolean | undefined
  readonly onSelect: (payload: T, item: InteractivePickerItem<T>) => void
  readonly onCancel?: (() => void) | undefined
  readonly onChange?: (() => void) | undefined
}): {
  readonly getState: () => InteractivePickerState<T>
  readonly descriptor: ModalOverlayDescriptor<InteractivePickerState<T>, T | undefined>
  readonly customRender: ModalCustomRenderer
} {
  let state = createInteractivePickerState<T>({
    kind: "config", title: options.title, items: options.items,
    initialSelectedId: options.initialSelectedId, showPreview: options.showPreview ?? true, allowMidStream: true
  })
  let visibleRows = 8

  const descriptor: ModalOverlayDescriptor<InteractivePickerState<T>, T | undefined> = {
    id: options.id, kind: options.id, title: options.title, priority: "modal", dismissible: true,
    getState: () => state,
    onResize: (_cols, rows) => {
      visibleRows = computePickerVisibleCount(Math.max(12, rows - 7), state.showPreview)
    },
    handleKey: (key) => {
      const reduced = reduceInteractivePickerKey(state, key, visibleRows)
      state = reduced.state
      if (reduced.action.type === "cancel") {
        options.onCancel?.()
        return { handled: true, close: true, result: undefined }
      }
      if (reduced.action.type === "select") {
        options.onSelect(reduced.action.item.payload, reduced.action.item)
        return { handled: true, close: true, result: reduced.action.item.payload }
      }
      options.onChange?.()
      return { handled: true, redraw: true }
    }
  }

  const customRender: ModalCustomRenderer = (renderer, container, theme) => {
    renderInteractivePicker(renderer, container, theme, {
      state: state as InteractivePickerState<unknown>,
      viewportWidth: Math.max(40, renderer.width - 6),
      viewportHeight: Math.max(10, renderer.height - 8),
      onFocusIndex: (idx) => { state = { ...state, selectedIndex: idx }; options.onChange?.() },
      onSelectItem: (chosen) => options.onSelect(chosen.payload as T, chosen as InteractivePickerItem<T>)
    })
  }

  return { getState: () => state, descriptor, customRender }
}

function extractStatusLineCommandFromSetting(raw: unknown): string {
  if (typeof raw === "string") return raw
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const cmd = (raw as Record<string, unknown>)["command"]
    if (typeof cmd === "string") return cmd
  }
  return ""
}

export interface Wave3ModalDispatcherDeps {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly effectRunner?: UiEffectRunner | undefined
  readonly getSession: () => ChatSession | undefined
  readonly getMcpManager: () => McpManager
  readonly getKeymapDispatcher: () => KeymapDispatcher
  readonly getCwd: () => string
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getThemeName: () => ThemePreferenceName
  readonly getScreenMode: () => PreferenceTuiScreenMode
  readonly getEffort: () => ReasoningEffortProfile
  readonly getReducedMotion: () => boolean
  readonly getVerboseTranscript?: (() => boolean) | undefined
  readonly getShowThinking?: (() => boolean) | undefined
  readonly getCopyOnSelect?: (() => boolean) | undefined
  readonly getCollapsedReadGroups?: (() => boolean) | undefined
  readonly getDiffContextLines?: (() => number) | undefined
  readonly getShowTokenSpeed?: (() => boolean) | undefined
  readonly getPromptHistoryRecords?: (() => ReadonlyArray<PromptHistoryRecord>) | undefined
  readonly getWorkspaceFiles?: (() => ReadonlyArray<string>) | undefined
  readonly onOpenResumePicker?: (() => void) | undefined
  readonly onOpenThemePicker?: (() => void) | undefined
  readonly onOpenOutputStylePicker?: (() => void) | undefined
  readonly onOpenColorPicker?: (() => void) | undefined
  readonly onOpenRewindModal?: (() => void) | undefined
  readonly onOpenFileInEditor?: ((filePath: string) => Promise<boolean | void> | void) | undefined
  readonly onApplyModelSelection?: ((modelId: string, effort?: ReasoningEffortProfile) => void) | undefined
  readonly onApplyConfigChanges?:
    | ((changes: Partial<Record<ConfigModalSettingId | string, ConfigModalSettingValue | unknown>>, scope?: ConfigModalScope) => void)
    | undefined
  readonly onUpdateChrome?: (() => void) | undefined
  readonly onNotice?: ((text: string) => void) | undefined
  readonly onInsertPrompt?: ((text: string, submit?: boolean) => void) | undefined
  readonly onRedraw?: (() => void) | undefined
}

export interface Wave3ModalDispatcher {
  readonly openModal: (
    modalId: string,
    options?: {
      readonly args?: string | undefined; readonly payload?: unknown | undefined
      readonly initialTab?: ConfigModalTabId | undefined; readonly scope?: ConfigModalScope | undefined
    }
  ) => boolean
  readonly openSafetyGuard: (
    guard: "bypass-permissions" | "invalid-settings" | "mcp-multiselect" | "worktree-exit",
    payload?: unknown
  ) => boolean
}

/** Pure, testable Wave 3 modal dispatcher mapping active modal IDs & safety guards. */
export function createWave3ModalDispatcher(deps: Wave3ModalDispatcherDeps): Wave3ModalDispatcher {
  const effectRunner = deps.effectRunner ?? createUiEffectRunner()
  const redraw = (): void => { deps.onRedraw?.() }
  const vp = (r: CliRenderer) => ({ viewportWidth: Math.max(40, r.width - 6), viewportHeight: Math.max(10, r.height - 8) })

  const pushWithRedraw = <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>,
    customRender?: ModalCustomRenderer | undefined
  ): void => {
    deps.modalCoordinator.pushDescriptor(descriptor, customRender)
    redraw()
  }

  const openSafetyGuard: Wave3ModalDispatcher["openSafetyGuard"] = (guard, payload) => {
    const session = deps.getSession()
    if (guard === "bypass-permissions") {
      const { descriptor } = createBypassPermissionsDialogDescriptor({
        currentMode: session?.getPermissionMode() ?? "ask", cwd: deps.getCwd(),
        onResolve: (res) => {
          if (res.confirmed) {
            session?.setPermissionMode("bypassPermissions")
            deps.onUpdateChrome?.()
            deps.onNotice?.("Permission mode set to bypassPermissions.")
          }
          redraw()
        }
      })
      pushWithRedraw(descriptor)
      return true
    }
    if (guard === "invalid-settings") {
      const warnings = (Array.isArray(payload) ? payload : session?.getSettingsWarnings()) ?? []
      const { descriptor } = createInvalidSettingsDialogDescriptor({
        warnings: warnings as ReadonlyArray<import("../runtime/settingsCascade.ts").SettingsWarning>,
        onResolve: redraw
      })
      pushWithRedraw(descriptor)
      return true
    }
    if (guard === "mcp-multiselect") {
      const servers = deps.getMcpManager().listServers().map((s) => ({
        name: s.spec.name,
        transport: (s.spec.transport === "http" ? "http" : "stdio") as "stdio" | "http" | "sse",
        target: s.spec.command ?? s.spec.url ?? s.spec.name,
        sourcePath: s.spec.sources[0]?.filePath ?? deps.getCwd(),
        preselected: s.status === "connected"
      }))
      const { descriptor } = createMCPServerMultiselectDialogDescriptor({
        servers, configPath: path.join(deps.getCwd(), ".mcp.json"), onResolve: redraw
      })
      pushWithRedraw(descriptor)
      return true
    }
    if (guard === "worktree-exit") {
      const meta =
        typeof payload === "object" && payload !== null
          ? (payload as { readonly branchName?: string; readonly worktreePath?: string; readonly statusLines?: ReadonlyArray<string> })
          : {}
      const { descriptor } = createWorktreeExitDialogDescriptor({
        branchLabel: meta.branchName ?? "worktree",
        worktreePath: meta.worktreePath ?? deps.getCwd(),
        statusLines: meta.statusLines ?? [],
        onResolve: redraw
      })
      pushWithRedraw(descriptor)
      return true
    }
    return false
  }

  const openModal: Wave3ModalDispatcher["openModal"] = (rawModalId, modalOpts = {}) => {
    const id = rawModalId.trim().toLowerCase()
    const session = deps.getSession()
    const mcpManager = deps.getMcpManager()
    const cwd = deps.getCwd()
    const homeDir = deps.getHomeDir?.()

    switch (id) {
      case "status":
      case "usage":
      case "config": {
        const ep = session?.getEndpoint()
        const stats = session?.getStats()
        const cachedInput = session?.getCachedInputTokens() ?? 0
        const cs = session?.getSettingsCascade().settings
        const storedPrefs = readStoredPreferences(homeDir)
        const argLower = modalOpts.args?.trim().toLowerCase()
        const initialTab: ConfigModalTabId =
          modalOpts.initialTab ?? (id === "status" || argLower === "status" ? "status" : id === "usage" || argLower === "usage" ? "usage" : "config")
        const rawNotif = cs?.["notificationChannel"]
        const notificationChannel: ConfigModalValues["notificationChannel"] =
          rawNotif === "iterm2" || rawNotif === "kitty" || rawNotif === "ghostty" || rawNotif === "terminal_bell" || rawNotif === "disabled"
            ? rawNotif
            : "auto"
        const boolSetting = (k: string, fallback: boolean): boolean =>
          typeof cs?.[k] === "boolean" ? (cs[k] as boolean) : fallback

        const { controller, descriptor } = createConfigModalDescriptor({
          initialTab, ...(modalOpts.scope ? { scope: modalOpts.scope } : {}),
          values: {
            theme: deps.getThemeName(),
            tuiScreenMode: deps.getScreenMode(),
            permissionMode: session?.getPermissionMode() ?? cs?.permissionMode ?? "auto",
            reasoningEffort: session?.getReasoningEffort() ?? deps.getEffort(),
            verboseTranscript: deps.getVerboseTranscript?.() ?? Boolean(cs?.verboseTranscript ?? cs?.verbose ?? false),
            showThinking: deps.getShowThinking?.() ?? boolSetting("showThinking", true),
            autoCompact: typeof cs?.autoCompact === "boolean" ? cs.autoCompact : true,
            autoCompactThresholdPct: typeof cs?.autoCompactThresholdPct === "number" ? cs.autoCompactThresholdPct : 80,
            copyOnSelect: deps.getCopyOnSelect?.() ?? boolSetting("copyOnSelect", true),
            mouseCapture: boolSetting("mouseCapture", true),
            osc8Hyperlinks: boolSetting("osc8Hyperlinks", true),
            desktopNotifications: boolSetting("desktopNotifications", true),
            notificationChannel,
            tabProgressBar: boolSetting("tabProgressBar", true),
            dynamicWindowTitle: boolSetting("dynamicWindowTitle", true),
            reduceMotion: session?.getPrefersReducedMotion() ?? deps.getReducedMotion(),
            showTokenSpeed: deps.getShowTokenSpeed?.() ?? boolSetting("showTokenSpeed", true),
            collapsedReadGroups: deps.getCollapsedReadGroups?.() ?? boolSetting("collapsedReadGroups", true),
            swarmSeeding: typeof storedPrefs?.swarmSeeding === "boolean" ? storedPrefs.swarmSeeding : boolSetting("swarmSeeding", false),
            diffContextLines: deps.getDiffContextLines?.() ?? (typeof cs?.["diffContextLines"] === "number" ? (cs["diffContextLines"] as number) : 3),
            defaultSubagentModel: session?.getSubagentModel() || cs?.subagentModel || storedPrefs?.subagentModel || "inherit",
            statusLineCommand: extractStatusLineCommandFromSetting(cs?.statusLine)
          },
          statusInfo: {
            version: PSIONIC_CODE_VERSION, sessionId: session?.getSessionId() ?? "session",
            model: ep?.model ?? "local/pq4a", provider: ep?.provider ?? "psionic-pq4a",
            endpoint: ep?.baseUrl ?? "http://127.0.0.1:8093/v1", cwd,
            permissionMode: session?.getPermissionMode() ?? "ask",
            mcpConnectedCount: mcpManager.listServers().filter((s) => s.status === "connected").length,
            mcpTotalCount: mcpManager.listServers().length,
            activeSkillsCount: session?.getSkills().length ?? 0,
            workspaceTrusted: session?.isWorkspaceTrusted()
          },
          usageInfo: {
            turns: stats?.turns ?? 0, toolCalls: 0,
            inputTokens: stats?.totalInputTokens ?? 0, outputTokens: stats?.totalOutputTokens ?? 0,
            cachedInputTokens: cachedInput, contextUsedTokens: session?.getEstimatedContextTokens(),
            contextWindowTokens: session?.getEffectiveContextWindowTokens(),
            sessionDurationMs: session?.getSessionDurationMs() ?? 0,
            models: ep ? [{ model: ep.model, provider: ep.provider, inputTokens: stats?.totalInputTokens ?? 0, outputTokens: stats?.totalOutputTokens ?? 0, cachedInputTokens: cachedInput, turns: stats?.turns ?? 0 }] : []
          },
          onChange: redraw,
          onResolve: (result) => {
            if (result.applied && Object.keys(result.changes).length > 0) {
              deps.onApplyConfigChanges?.(result.changes, result.scope)
            }
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => renderConfigModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "model": {
        const ep = session?.getEndpoint()
        const { controller, descriptor } = createModelPickerModalDescriptor({
          models: session?.getCatalog() ?? [],
          activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined,
          reasoningEffort: deps.getEffort(),
          onChange: redraw,
          onResolve: (result) => {
            if (!result.cancelled && result.selectedModel) {
              deps.onApplyModelSelection?.(result.selectedModel.id, result.reasoningEffort)
            }
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          renderInteractivePicker(r, c, th, {
            state: controller.getState(), ...vp(r),
            onSelectItem: (item) => {
              const opt = item.payload as { readonly id?: string } | undefined
              if (opt?.id) deps.onApplyModelSelection?.(opt.id)
            }
          })
        )
        return true
      }

      case "permissions": {
        const { controller, descriptor } = createPermissionsModalDescriptor({
          cwd, homeDir, currentMode: session?.getPermissionMode() ?? "ask",
          rules: session?.getPermissionRules() ?? [], additionalDirectories: session?.getAdditionalDirs() ?? [],
          onMutation: (mutation) => {
            const seam = session as unknown as ChatSessionRc09Seam | undefined
            if (mutation.kind === "set-mode" && mutation.mode) session?.setPermissionMode(mutation.mode)
            else if (mutation.kind === "add-rule" && mutation.rule) session?.addPermissionRule(mutation.rule)
            else if (mutation.kind === "edit-rule") {
              if (mutation.previousRule) seam?.removePermissionRule?.(mutation.previousRule)
              if (mutation.rule) session?.addPermissionRule(mutation.rule)
              if (!seam?.removePermissionRule && mutation.scope && mutation.scope !== "session") session?.reloadSettingsCascade()
            } else if (mutation.kind === "delete-rule" && mutation.rule) {
              if (seam?.removePermissionRule) seam.removePermissionRule(mutation.rule)
              else if (mutation.scope && mutation.scope !== "session") session?.reloadSettingsCascade()
            } else if (mutation.kind === "add-dir" && mutation.directory) session?.addDirectory(mutation.directory)
            else if (mutation.kind === "remove-dir" && mutation.directory) seam?.removeDirectory?.(mutation.directory)
            deps.onUpdateChrome?.()
            redraw()
          },
          onChange: redraw,
          onResolve: () => { deps.onUpdateChrome?.(); redraw() }
        })
        pushWithRedraw(descriptor, (r, c, th) => renderPermissionsModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "tasks": {
        const runtime = session?.getTaskRuntime()
        const listEntries = () => (runtime?.listTasks() ?? []).map((task) => taskStateToModalEntry(task))
        const { controller, descriptor } = createTasksModalDescriptor({
          entries: listEntries(),
          onKillTask: (entry) => {
            if (!runtime) return
            void effectRunner.run(`tasksModal.stopTask:${entry.id}`, runtime.stopTask(entry.id)).then(() => {
              controller.refresh(); deps.onUpdateChrome?.(); redraw()
            }).catch(() => {})
          },
          onRefreshEntries: listEntries,
          onChange: redraw,
          onResolve: () => { deps.onUpdateChrome?.(); redraw() }
        })
        pushWithRedraw(descriptor, (r, c, th) => renderTasksModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "diff": {
        const runGitDiff = (gitArgs: ReadonlyArray<string>): string => {
          try {
            return execFileSync("git", gitArgs, { cwd, encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "pipe"] })
          } catch { return "" }
        }
        const { controller, descriptor } = createDiffModalDescriptor({
          sources: [
            { id: "uncommitted", label: "Uncommitted", kind: "uncommitted", files: parseGitDiffIntoFileEntries(runGitDiff(["diff"])) },
            { id: "staged", label: "Staged", kind: "staged", files: parseGitDiffIntoFileEntries(runGitDiff(["diff", "--cached"])) }
          ],
          initialSourceId: modalOpts.args?.toLowerCase().includes("staged") ? "staged" : "uncommitted",
          onChange: redraw, onResolve: redraw
        })
        pushWithRedraw(descriptor, (r, c, th) => renderDiffModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "copy": {
        const { controller, descriptor } = createCopyPickerModalDescriptor({
          entries: extractCopyableEntries(session?.getExportHistory() ?? []),
          onChange: redraw,
          onResolve: (result) => {
            if (result.copied && result.entry) deps.onNotice?.(`Copied ${result.entry.content.length} chars to clipboard.`)
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => renderCopyPickerModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "resume":
        if (deps.onOpenResumePicker) { deps.onOpenResumePicker(); return true }
        return false

      case "context": {
        const report = session?.getContextBreakdown()
        const fallback = {
          contextWindowTokens: 128_000, usedTokens: 0, usedPercent: 0, freeTokens: 128_000,
          autocompactThresholdTokens: 102_400, untilAutocompactTokens: 102_400,
          gridCols: 10, gridRows: 10, grid: [], categories: [], advisories: []
        }
        const { descriptor } = createContextModalDescriptor({
          report, onRefresh: () => session?.getContextBreakdown() ?? report ?? fallback, onChange: redraw,
          onClose: (res) => {
            if (res.action === "compact") deps.onInsertPrompt?.("/compact", true)
            else if (res.action === "open-mcp") { openModal("mcp"); return }
            redraw()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "doctor": {
        const cached = session?.getLastDoctorReport() ?? {
          ok: true, version: PSIONIC_CODE_VERSION, cwd, generatedAt: new Date().toISOString(),
          durationMs: 0, counts: { pass: 0, warn: 0, fail: 0, total: 0 }, checks: []
        }
        const { controller, descriptor } = createDoctorModalDescriptor({
          initialReport: cached,
          runChecks: async () => {
            if (session) return (await session.runDoctorDiagnostics()).report
            const { runDoctorChecks } = await import("../modes/doctorCli.ts")
            return runDoctorChecks({ cwd })
          },
          onChange: redraw, onClose: redraw
        })
        pushWithRedraw(descriptor)
        if (cached.checks.length === 0) void controller.rerun().catch(() => {})
        return true
      }

      case "shortcuts": {
        const { descriptor } = createShortcutOverlayDescriptor({
          dispatcher: deps.getKeymapDispatcher(), onChange: redraw,
          onClose: (res) => { if (res.action === "open-help") { openModal("help"); return } redraw() }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "keybindings": {
        const kbPath = resolveKeybindingsFilePath(homeDir)
        if (modalOpts.args?.trim().toLowerCase() === "edit" && deps.onOpenFileInEditor) {
          try {
            if (!fs.existsSync(kbPath)) {
              fs.mkdirSync(path.dirname(kbPath), { recursive: true, mode: 0o700 })
              fs.writeFileSync(kbPath, getDefaultKeybindingsTemplate(), { encoding: "utf8", mode: 0o600 })
            }
          } catch { /* ignore */ }
          void Promise.resolve(deps.onOpenFileInEditor(kbPath))
            .then(() => { deps.getKeymapDispatcher().reloadKeybindings(); redraw() })
            .catch(() => {})
          return true
        }
        const { descriptor } = createHelpModalDescriptor({
          initialTab: "general", dispatcher: deps.getKeymapDispatcher(), keybindingsPath: kbPath,
          commands: session ? session.getCommandRegistry().listDescriptors() : [],
          skills: session?.getSkills() ?? [], onChange: redraw,
          onClose: (res) => {
            if (res.action === "run-command" && res.commandName) deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
            redraw()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "plan": {
        const planStore = session?.getPlanStore()
        const planState = planStore?.reloadFromDisk()
        const planPath = planState?.planPath ?? resolvePlanFilePath({ sessionId: session?.getSessionId() ?? "session", homeDir })
        if (modalOpts.args?.trim().toLowerCase() === "open" && deps.onOpenFileInEditor) {
          try {
            fs.mkdirSync(path.dirname(planPath), { recursive: true })
            if (!fs.existsSync(planPath)) fs.writeFileSync(planPath, planState?.content ?? "# Plan\n\n", "utf8")
          } catch { /* ignore */ }
          void Promise.resolve(deps.onOpenFileInEditor(planPath))
            .then(() => { planStore?.reloadFromDisk(); deps.onUpdateChrome?.(); redraw() })
            .catch(() => {})
          return true
        }
        const planContent =
          planState && planState.content.trim().length > 0
            ? planState.content
            : "# Plan\n\n(No active plan drafted yet. Run `/plan <task>` to draft a plan.)"
        const { descriptor } = createPlanApprovalModalDescriptor({
          request: {
            sessionId: session?.getSessionId() ?? "session", planPath, planContent,
            allowedPrompts: planState?.allowedPrompts ?? [], revisionCount: planState?.revisionCount ?? 0
          },
          onOpenInEditor: deps.onOpenFileInEditor
            ? async (targetPath, currentContent) => {
                try {
                  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
                  if (!fs.existsSync(targetPath)) fs.writeFileSync(targetPath, currentContent, "utf8")
                } catch { /* ignore */ }
                await deps.onOpenFileInEditor?.(targetPath)
                try { return planStore?.reloadFromDisk().content ?? fs.readFileSync(targetPath, "utf8") } catch { return undefined }
              }
            : undefined,
          onChange: redraw,
          onResolve: (decision) => {
            if (decision.approved && session) {
              if (decision.nextPermissionMode) session.setPermissionMode(decision.nextPermissionMode)
              deps.onUpdateChrome?.()
            }
            redraw()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "help": {
        const { descriptor } = createHelpModalDescriptor({
          dispatcher: deps.getKeymapDispatcher(),
          commands: session ? session.getCommandRegistry().listDescriptors() : [],
          skills: session?.getSkills() ?? [], onChange: redraw,
          onClose: (res) => {
            if (res.action === "run-command" && res.commandName) deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
            redraw()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "btw": {
        const runner = session
          ? createBtwStreamRunner((q, opts) => session.runEphemeralSideQuery(q, { signal: opts?.signal }))
          : async () => "No active session connected for /btw side query."
        const { descriptor } = createBtwModalDescriptor({
          initialQuestion: modalOpts.args?.trim() || undefined, runQuery: runner, onChange: redraw, onClose: redraw
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "mcp": {
        const { descriptor } = createMcpManagerModalDescriptor({
          manager: mcpManager, cwd, homeDir, onChange: redraw,
          onClose: () => { deps.onUpdateChrome?.(); redraw() }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "hooks": {
        const persistAndReload = (hooks: ReadonlyArray<HookDefinition>, touchedSource?: HookConfigSource): void => {
          persistHooksToSettingsByScope(hooks, { cwd, homeDir, ...(touchedSource ? { touchedSource } : {}) })
          session?.reloadHooks()
          session?.reloadSettingsCascade()
          redraw()
        }
        const { controller, descriptor } = createHooksModalDescriptor({
          hooks: session?.getHookRunner?.().getSnapshot() ?? [], cwd, sessionId: session?.getSessionId(),
          onAddHook: (added) => persistAndReload(controller.getState().hooks, added.source),
          onUpdateHook: (_idx, updated) => persistAndReload(controller.getState().hooks, updated.source),
          onDeleteHook: (_idx, removed) => persistAndReload(controller.getState().hooks, removed.source),
          onClose: (result) => {
            if (result?.changed) persistAndReload(result.hooks)
            else redraw()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "agents": {
        const seam = session as unknown as ChatSessionRc09Seam | undefined
        const { descriptor } = createAgentsModalDescriptor({
          customProfiles: session?.getCustomAgentProfiles?.() ?? [], cwd, homeDir,
          onCreateAgent: (payload) => {
            const targetPath = isSafeCustomAgentMarkdownPath(payload.filePath, cwd, homeDir)
              ? path.resolve(payload.filePath)
              : payload.scope === "user" && homeDir
                ? path.join(homeDir, ".openagents", "psionic-code", "agents", `${payload.name}.md`)
                : path.join(cwd, ".psionic", "agents", `${payload.name}.md`)
            try {
              fs.mkdirSync(path.dirname(targetPath), { recursive: true })
              fs.writeFileSync(targetPath, payload.markdown, { encoding: "utf8", mode: 0o600 })
              seam?.reloadCustomAgentProfiles?.()
              deps.onNotice?.(`Created custom agent '${payload.name}' (${targetPath}).`)
            } catch (err) {
              deps.onNotice?.(`Failed to write agent '${payload.name}': ${err instanceof Error ? err.message : String(err)}`)
            }
            redraw()
          },
          onDeleteAgent: (profile) => {
            if (profile.tier !== "managed" && isSafeCustomAgentMarkdownPath(profile.filePath, cwd, homeDir)) {
              try { if (fs.existsSync(profile.filePath)) fs.unlinkSync(profile.filePath) } catch { /* ignore */ }
            }
            seam?.reloadCustomAgentProfiles?.()
            redraw()
          },
          onClose: redraw
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "skills": {
        const { descriptor } = createSkillsModalDescriptor({
          skills: (session?.getSkills() ?? []).map((entry) => discoveredSkillToModalItem(entry)),
          onInvoke: (skill, args) => {
            const suffix = args.trim().length > 0 ? ` ${args.trim()}` : " "
            deps.onInsertPrompt?.(`/${skill.name.replace(/^\/+/, "")}${suffix}`, false)
          },
          onClose: redraw
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "memory": {
        const { descriptor } = createMemoryModalDescriptor({
          cwd, homeDir, instructionFiles: session?.getWorkspaceInstructionFiles(),
          autoMemoryEnabled: session?.getSettingsCascade().settings.autoMemory !== false,
          onOpenInEditor: (entry) => { if (deps.onOpenFileInEditor) void deps.onOpenFileInEditor(entry.filePath) },
          onToggleAutoMemory: (enabled) => {
            persistSettingsPatchToScope({ autoMemory: enabled }, "userSettings", { cwd, homeDir })
            session?.reloadSettingsCascade(); redraw()
          },
          onReload: () => { session?.reloadSettingsCascade(); redraw() },
          onClose: redraw
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "team": {
        const teamMgr = session?.getTeamManager?.()
        const dagTasks = session?.getTaskDagStore().list() ?? []
        const ep = session?.getEndpoint()
        const stats = session?.getStats()
        const countUnreadSafe = (agentId: string): number => {
          if (!teamMgr) return 0
          try { return teamMgr.mailbox.readInboxSync(agentId, { teamId: teamMgr.teamId, unreadOnly: true }).length } catch { return 0 }
        }
        const members: Array<import("./modals/teamModal.ts").TeamMemberView> = []
        const seen = new Set<string>()
        if (session) {
          const leaderId = teamMgr?.leaderId ?? session.getAgentId()
          seen.add(leaderId)
          members.push({
            id: leaderId, name: "leader", role: session.isCoordinatorMode() ? "coordinator" : "leader",
            kind: "leader", status: session.hasActiveTurn() ? "running" : "idle",
            model: ep?.model ?? "local/pq4a", turnCount: stats?.turns ?? 0, toolCount: 0,
            tokenCount: (stats?.totalInputTokens ?? 0) + (stats?.totalOutputTokens ?? 0),
            unreadMessages: countUnreadSafe(leaderId)
          })
        }
        for (const tm of teamMgr?.listTeammates() ?? []) {
          seen.add(tm.id)
          members.push({
            id: tm.id, name: tm.name, role: tm.role, kind: "teammate", status: tm.status, model: tm.model,
            turnCount: tm.turnCount, toolCount: 0, tokenCount: 0, unreadMessages: countUnreadSafe(tm.id), worktreePath: tm.worktreePath
          })
        }
        for (const sub of session?.getSubagentRegistry().listAll() ?? []) {
          if (seen.has(sub.id)) continue
          seen.add(sub.id)
          members.push({
            id: sub.id, name: sub.description || sub.id, role: sub.subagentType, kind: "subagent",
            status: sub.status === "running" ? "running" : sub.status === "failed" ? "failed" : sub.status === "stopped" ? "stopped" : "completed",
            model: sub.model, turnCount: 1, toolCount: sub.toolCount, tokenCount: sub.tokenCount,
            unreadMessages: countUnreadSafe(sub.id), worktreePath: sub.worktreePath
          })
        }
        const mailboxMessages: Array<MailboxMessage> = []
        const seenMsgIds = new Set<string>()
        if (teamMgr) {
          for (const member of members) {
            try {
              for (const m of teamMgr.mailbox.readInboxSync(member.id, { teamId: teamMgr.teamId })) {
                if (!seenMsgIds.has(m.id)) { seenMsgIds.add(m.id); mailboxMessages.push(m) }
              }
            } catch { /* ignore */ }
          }
        }
        const { descriptor } = createTeamModalDescriptor({
          teamName: teamMgr?.teamId ?? session?.getSessionId() ?? "default",
          members, mailboxMessages,
          tasks: dagTasks.map((t) => ({
            id: t.id, title: t.subject,
            status: t.status === "completed" ? "completed" : t.status === "in_progress" ? "in_progress" : "pending",
            owner: t.owner
          })),
          onStopMember: (memberId) => { session?.getSubagentRegistry().stopOrDismiss(memberId); deps.onUpdateChrome?.(); redraw() },
          onStopTask: (taskId) => {
            if (session) void session.getTaskDagStore().update({ taskId, status: "deleted" }).then(redraw).catch(() => {})
            redraw()
          },
          onClose: redraw
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "export": {
        const ep = session?.getEndpoint()
        const stats = session?.getExportStats()
        const { descriptor } = createExportModalDescriptor({
          sessionId: session?.getSessionId() ?? "session", cwd, homeDir,
          model: ep?.model ?? "local/pq4a", provider: ep?.provider,
          history: session?.getExportHistory() ?? [], startedAt: session?.getStartedAt(),
          totalInputTokens: stats?.totalInputTokens, totalOutputTokens: stats?.totalOutputTokens,
          subagents: session?.getSubagentRegistry().listAll(),
          onExport: (res) => {
            if (res.destination === "clipboard" && res.content) {
              copyToClipboardUnified(res.content)
              deps.onNotice?.("Copied exported session to clipboard.")
            } else if (res.destination === "file" && res.content && res.filePath) {
              try {
                const resolvedPath = path.resolve(cwd, res.filePath)
                fs.mkdirSync(path.dirname(resolvedPath), { recursive: true })
                fs.writeFileSync(resolvedPath, res.content, "utf8")
                deps.onNotice?.(`Exported session to ${resolvedPath}.`)
              } catch (err) {
                deps.onNotice?.(`Export failed: ${err instanceof Error ? err.message : String(err)}`)
              }
            }
          },
          onClose: redraw
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "stats": {
        const controller = new StatsModalController({ aggregateOptions: { homeDir }, onChange: redraw, onClose: redraw })
        pushWithRedraw(controller.toOverlayDescriptor(), (r, c, th) => {
          for (const child of [...c.getChildren()]) c.remove(child)
          c.add(mountStatsModal(r, controller, th).root)
        })
        return true
      }

      case "terminal-setup": {
        const controller = new TerminalSetupModalController({ onChange: redraw, onClose: redraw })
        pushWithRedraw(controller.toOverlayDescriptor(), (r, c, th) => {
          for (const child of [...c.getChildren()]) c.remove(child)
          c.add(mountTerminalSetupModal(r, controller, th).root)
        })
        return true
      }

      case "search": {
        const savedSessions = listSavedSessions({ cwd, homeDir, limit: 50 }).map((s) => ({
          id: s.sessionId, title: s.firstPrompt || s.sessionId,
          summary: `${s.turns} turn${s.turns === 1 ? "" : "s"} · ${s.model}`,
          updatedAt: s.updatedAt, turnCount: s.turns
        }))
        const mcpPrompts = mcpManager.listServers()
          .filter((s) => s.status === "connected" && s.prompts && s.prompts.length > 0)
          .flatMap((s) => (s.prompts ?? []).map((p) => ({ server: s.spec.name, name: p.name, description: p.description, arguments: p.arguments })))
        const controller = createGlobalSearchModal({
          commands: session ? session.getCommandRegistry().listDescriptors().map((d) => ({ name: d.name, description: d.description, argsHint: d.argumentHint })) : [],
          files: deps.getWorkspaceFiles?.() ?? [], sessions: savedSessions,
          skills: session?.getSkills() ?? [], mcpPrompts, initialQuery: modalOpts.args ?? "",
          onSelect: (item) => {
            if (item.category === "commands") deps.onInsertPrompt?.(`/${item.title.replace(/^\/+/, "")}`, false)
            else if (item.category === "files") deps.onInsertPrompt?.(`@${item.title.replace(/^@+/, "")} `, false)
            else if (item.category === "skills" || item.category === "mcp") deps.onInsertPrompt?.(`/${item.title.replace(/^\/+/, "")} `, false)
            else if (item.category === "sessions") deps.onInsertPrompt?.(`/resume ${item.id}`, true)
          },
          onChange: redraw, onClose: redraw
        })
        pushWithRedraw(controller.toOverlayDescriptor())
        return true
      }

      case "history-search": {
        const controller = createHistorySearchModal({
          records: deps.getPromptHistoryRecords?.() ?? [], initialQuery: modalOpts.args ?? "",
          onAccept: (res) => deps.onInsertPrompt?.(res.text, res.acceptMode === "submit"),
          onChange: redraw, onClose: redraw
        })
        pushWithRedraw(controller.toOverlayDescriptor())
        return true
      }

      case "theme":
        deps.onOpenThemePicker?.()
        return Boolean(deps.onOpenThemePicker)

      case "output-style": {
        if (deps.onOpenOutputStylePicker) { deps.onOpenOutputStylePicker(); return true }
        const styles = session?.getOutputStyles() ?? []
        const activeStyle = session?.getActiveOutputStyle() ?? "default"
        const { descriptor, customRender } = createSearchablePickerModalDescriptor<string>({
          id: "output-style-picker", title: "Output Style", initialSelectedId: activeStyle,
          items: styles.map((s) => ({
            id: s.name, title: s.name, subtitle: s.description || "Output style", badge: s.source,
            active: s.name.toLowerCase() === activeStyle.toLowerCase(),
            previewLines: [s.description || `Output style '${s.name}'`, ...(s.instructions ? s.instructions.split(/\r?\n/).slice(0, 5) : [])],
            searchText: `${s.name} ${s.description} ${s.source}`, payload: s.name
          })),
          onSelect: (chosenName) => {
            if (session) { deps.onNotice?.(session.setOutputStyle(chosenName).message); deps.onUpdateChrome?.() }
            redraw()
          },
          onCancel: redraw, onChange: redraw
        })
        pushWithRedraw(descriptor, customRender)
        return true
      }

      case "color": {
        if (deps.onOpenColorPicker) { deps.onOpenColorPicker(); return true }
        const currentColor = session?.getSessionColor() ?? "default"
        const { descriptor, customRender } = createSearchablePickerModalDescriptor<SessionAccentColor>({
          id: "session-color-picker", title: "Session Accent Color", initialSelectedId: currentColor,
          items: ALLOWED_SESSION_COLORS.map((colorName) => ({
            id: colorName, title: colorName,
            subtitle: colorName === "default" ? "Default Psionic composer border" : `Tint composer border with ${colorName} accent`,
            active: colorName === currentColor,
            previewLines: [
              `Session accent color: ${colorName}`,
              colorName === "default" ? "Uses standard Psionic theme prompt border." : "Highlights the composer border to distinguish parallel terminal sessions."
            ],
            searchText: `color ${colorName} accent border`, payload: colorName
          })),
          onSelect: (chosenColor) => {
            session?.setSessionColor(chosenColor)
            deps.onNotice?.(`Session accent color switched to '${chosenColor}'.`)
            deps.onUpdateChrome?.()
            redraw()
          },
          onCancel: redraw, onChange: redraw
        })
        pushWithRedraw(descriptor, customRender)
        return true
      }

      case "rewind":
        deps.onOpenRewindModal?.()
        return Boolean(deps.onOpenRewindModal)

      case "bypass-permissions":
      case "invalid-settings":
      case "mcp-multiselect":
      case "worktree-exit":
        return openSafetyGuard(id, modalOpts.payload)

      default:
        return false
    }
  }

  return { openModal, openSafetyGuard }
}

export function promptTrustDialog(options: {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly cwd: string
  readonly canonicalPath: string
  readonly artifacts: Parameters<typeof createTrustDialogDescriptor>[0]["artifacts"]
}): Promise<TrustDialogResult | undefined> {
  return new Promise<TrustDialogResult | undefined>((resolve) => {
    let settled = false
    const { descriptor } = createTrustDialogDescriptor({
      cwd: options.cwd, canonicalPath: options.canonicalPath, artifacts: options.artifacts, allowSafeMode: true,
      onResolve: (result) => { if (!settled) { settled = true; resolve(result) } }
    })
    options.modalCoordinator.pushDescriptor(descriptor)
  })
}

export function promptPlanApprovalModal(options: {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly request: PlanApprovalRequest
  readonly viewportLines: number
  readonly onOpenInEditor: (currentContent: string) => Promise<string | undefined>
  readonly onChange: () => void
  readonly onApproved: (decision: PlanApprovalDecision) => void
  readonly onFocusInput: () => void
}): Promise<PlanApprovalDecision> {
  return new Promise<PlanApprovalDecision>((resolve) => {
    let settled = false
    const { descriptor } = createPlanApprovalModalDescriptor({
      request: options.request, viewportLines: options.viewportLines,
      onOpenInEditor: async (_planPath, currentContent) => {
        const edited = await options.onOpenInEditor(currentContent)
        if (edited !== undefined) {
          try { fs.writeFileSync(options.request.planPath, edited, "utf8") } catch { /* ignore */ }
          return edited
        }
        return undefined
      },
      onChange: options.onChange,
      onResolve: (decision) => {
        if (settled) return
        settled = true
        if (decision.approved) options.onApproved(decision)
        options.onFocusInput()
        resolve(decision)
      }
    })
    options.modalCoordinator.pushDescriptor(descriptor)
  })
}

export function promptQuestionModal(options: {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly request: AskUserQuestionRequest
  readonly previewViewportLines: number
  readonly onOpenInEditor: (currentText: string) => Promise<string | undefined>
  readonly onChange: () => void
  readonly onFocusInput: () => void
}): Promise<AskUserQuestionResponse> {
  return new Promise<AskUserQuestionResponse>((resolve) => {
    let settled = false
    const { descriptor } = createQuestionModalDescriptor({
      request: options.request, previewViewportLines: options.previewViewportLines,
      onOpenInEditor: options.onOpenInEditor, onChange: options.onChange,
      onResolve: (response) => {
        if (settled) return
        settled = true
        options.onFocusInput()
        resolve(response)
      }
    })
    options.modalCoordinator.pushDescriptor(descriptor)
  })
}

export interface OverlayPickerControllerDeps {
  readonly renderer: CliRenderer
  readonly resumePickerBox: BoxRenderable
  readonly overlayPickerBox: BoxRenderable
  readonly transcriptSearch: TranscriptSearchController
  readonly mcpManager: McpManager
  readonly getTheme: () => PsionicThemeTokens
  readonly getThemePreference: () => ThemePreferenceName
  readonly getThemeName: () => string
  readonly getSession: () => ChatSession | undefined
  readonly isTurnActive: () => boolean
  readonly buildConfigSnapshot: () => Parameters<typeof createConfigPickerState>[0]
  readonly onApplyThemeLive: (name: ThemePreferenceName) => void
  readonly onSaveThemePreference: (name: ThemePreferenceName) => void
  readonly onApplyConfigToggle: (payload: ConfigItemPayload) => void
  readonly onApplyLoadedSession: (loaded: LoadedSession, isAtif: boolean) => void
  readonly onAppendNotice: (text: string, color: string) => void
  readonly onStopSpinner: (notice?: string, color?: string) => void
  readonly onCloseAutocomplete: () => void
  readonly onClearPanelAndSubagent: (opts?: { readonly clearSubagent?: boolean }) => void
  readonly onSyncViewport: () => void
  readonly onFocusInput: () => void
  readonly onBlurInput: () => void
  readonly onRunPrompt: (raw: string) => Promise<void>
}

export interface OverlayPickerController {
  readonly getResumePickerState: () => ResumePickerState | undefined
  readonly getActivePickerState: () => InteractivePickerState<unknown> | undefined
  readonly clearResumePickerState: () => void
  readonly refreshInteractiveOverlay: () => void
  readonly refreshResumePicker: () => void
  readonly closeInteractiveOverlay: (opts?: { readonly cancelled?: boolean }) => void
  readonly closeResumePicker: (opts?: { readonly cancelled?: boolean }) => void
  readonly openModelPicker: () => void
  readonly openThemePicker: () => void
  readonly openConfigPicker: () => void
  readonly openMcpPicker: () => void
  readonly openTranscriptSearch: (initialQuery?: string) => void
  readonly openResumePicker: (showAllProjects?: boolean) => void
  readonly dispatchResumePickerKey: (keyInput: { readonly name?: string | undefined; readonly sequence?: string | undefined; readonly ctrl?: boolean | undefined; readonly meta?: boolean | undefined; readonly shift?: boolean | undefined }) => void
  readonly dispatchActivePickerKey: (keyInput: { readonly name?: string | undefined; readonly sequence?: string | undefined; readonly ctrl?: boolean | undefined; readonly meta?: boolean | undefined; readonly shift?: boolean | undefined }) => void
  readonly refreshConfigPickerIfOpen: (selectedKey: ConfigSettingKey) => void
}

/** Manages fullscreen non-stack pickers (model, theme, config, MCP, resume) and transcript search overlay. */
export function createOverlayPickerController(deps: OverlayPickerControllerDeps): OverlayPickerController {
  const { renderer, resumePickerBox, overlayPickerBox, transcriptSearch, mcpManager } = deps
  let resumePickerState: ResumePickerState | undefined
  let activePickerState: InteractivePickerState<unknown> | undefined
  let themeBeforePicker: ThemePreferenceName | undefined

  const getViewportSize = (): { readonly width: number; readonly height: number } => ({
    width: typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100,
    height: Math.max(12, (typeof renderer.height === "number" && renderer.height > 12 ? renderer.height : 30) - 7)
  })

  const closeInteractiveOverlay = (opts: { readonly cancelled?: boolean } = {}): void => {
    const hadPicker = activePickerState !== undefined
    const hadSearch = transcriptSearch.isActive()
    if (!hadPicker && !hadSearch) return
    if (opts.cancelled && hadPicker && activePickerState?.kind === "theme" && themeBeforePicker) {
      deps.onApplyThemeLive(themeBeforePicker)
    }
    themeBeforePicker = undefined
    activePickerState = undefined
    if (hadSearch) transcriptSearch.close()
    deps.onSyncViewport()
    deps.onFocusInput()
    if (opts.cancelled && !deps.isTurnActive()) deps.onStopSpinner("Cancelled", deps.getTheme().text.muted)
    renderer.requestRender()
  }

  const handleInteractivePickerSelect = (item: InteractivePickerItem<unknown>): void => {
    const kind = activePickerState?.kind
    if (!kind) return
    if (kind === "model") {
      closeInteractiveOverlay()
      void deps.onRunPrompt(`/model ${(item.payload as { readonly id: string }).id}`)
    } else if (kind === "theme") {
      const payload = item.payload as ThemePickerPayload
      themeBeforePicker = undefined
      closeInteractiveOverlay()
      deps.onSaveThemePreference(payload.name)
      deps.onApplyThemeLive(payload.name)
      deps.onAppendNotice(`Switched theme to '${payload.name}' (${deps.getThemeName()}).`, deps.getTheme().feedback.success)
    } else if (kind === "config") {
      deps.onApplyConfigToggle(item.payload as ConfigItemPayload)
    } else if (kind === "mcp") {
      const payload = item.payload as McpPickerPayload
      closeInteractiveOverlay()
      void deps.onRunPrompt(`/mcp ${payload.status === "connected" ? "disconnect" : "connect"} ${payload.serverName}`)
    }
  }

  const refreshInteractiveOverlay = (): void => {
    const size = getViewportSize()
    if (transcriptSearch.isActive()) {
      renderTranscriptSearchOverlay(renderer, overlayPickerBox, deps.getTheme(), transcriptSearch, size.width)
      renderer.requestRender()
      return
    }
    if (!activePickerState) return
    renderInteractivePicker(renderer, overlayPickerBox, deps.getTheme(), {
      state: activePickerState, viewportWidth: size.width, viewportHeight: size.height,
      onFocusIndex: (idx) => { if (activePickerState) activePickerState = { ...activePickerState, selectedIndex: idx } },
      onSelectItem: handleInteractivePickerSelect
    })
    renderer.requestRender()
  }

  const openInteractivePicker = (state: InteractivePickerState<unknown>): void => {
    deps.onCloseAutocomplete()
    resumePickerState = undefined
    transcriptSearch.close()
    deps.onClearPanelAndSubagent()
    activePickerState = state
    if (state.kind === "theme") themeBeforePicker = deps.getThemePreference()
    deps.onBlurInput()
    deps.onSyncViewport()
    renderer.requestRender()
  }

  const closeResumePicker = (opts: { readonly cancelled?: boolean } = {}): void => {
    if (!resumePickerState) return
    resumePickerState = undefined
    deps.onSyncViewport()
    deps.onFocusInput()
    if (opts.cancelled) deps.onStopSpinner("Resume cancelled", deps.getTheme().text.muted)
    renderer.requestRender()
  }

  const selectResumeSession = (chosen: SavedSessionSummary): void => {
    const showAll = resumePickerState?.showAllProjects ?? false
    resumePickerState = undefined
    deps.onClearPanelAndSubagent({ clearSubagent: true })
    deps.onSyncViewport()
    const loaded = loadSavedSession(chosen.sessionId, { cwd: showAll ? undefined : process.cwd() })
    if (!loaded) {
      deps.onAppendNotice(`Could not load session '${chosen.sessionId.slice(-8)}'.`, deps.getTheme().feedback.warning)
      deps.onFocusInput(); renderer.requestRender(); return
    }
    deps.onApplyLoadedSession(loaded, false)
    deps.onFocusInput(); renderer.requestRender()
  }

  const refreshResumePicker = (): void => {
    if (!resumePickerState) return
    const size = getViewportSize()
    renderResumePicker(renderer, resumePickerBox, deps.getTheme(), {
      state: resumePickerState, cwd: process.cwd(), viewportWidth: size.width, viewportHeight: size.height,
      onFocusIndex: (index) => { if (resumePickerState) resumePickerState = { ...resumePickerState, selectedIndex: index } },
      onSelectSession: selectResumeSession
    })
    renderer.requestRender()
  }

  return {
    getResumePickerState: () => resumePickerState,
    getActivePickerState: () => activePickerState,
    clearResumePickerState: () => { resumePickerState = undefined },
    refreshInteractiveOverlay,
    refreshResumePicker,
    closeInteractiveOverlay,
    closeResumePicker,
    openModelPicker: () => {
      const models = deps.getSession()?.getCatalog() ?? []
      if (models.length === 0) { deps.onAppendNotice("No models available in catalog yet.", deps.getTheme().feedback.warning); return }
      const ep = deps.getSession()?.getEndpoint()
      openInteractivePicker(createModelPickerState({ models, activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined }))
    },
    openThemePicker: () => openInteractivePicker(createThemePickerState({ activeTheme: deps.getThemePreference() })),
    openConfigPicker: () => openInteractivePicker(createConfigPickerState(deps.buildConfigSnapshot())),
    openMcpPicker: () => openInteractivePicker(createMcpPickerState(mcpManager.listServers())),
    openTranscriptSearch: (initialQuery = "") => {
      deps.onCloseAutocomplete(); resumePickerState = undefined; activePickerState = undefined
      deps.onClearPanelAndSubagent()
      transcriptSearch.open(deps.getSession()?.getExportHistory() ?? [], initialQuery)
      deps.onBlurInput(); deps.onSyncViewport(); renderer.requestRender()
    },
    openResumePicker: (showAllProjects = false) => {
      deps.onCloseAutocomplete(); deps.onClearPanelAndSubagent()
      let effectiveShowAll = showAllProjects
      let sessions = listSavedSessions({ cwd: showAllProjects ? undefined : process.cwd(), limit: 100 })
      if (!showAllProjects && sessions.length === 0) {
        const all = listSavedSessions({ limit: 100 })
        if (all.length > 0) { effectiveShowAll = true; sessions = all }
      }
      if (sessions.length === 0) {
        deps.onAppendNotice(`No saved sessions found to resume for ${process.cwd()}.`, deps.getTheme().feedback.warning); return
      }
      resumePickerState = createResumePickerState({ sessions, currentSessionId: deps.getSession()?.getTranscriptSessionId(), showAllProjects: effectiveShowAll })
      deps.onBlurInput(); deps.onSyncViewport(); renderer.requestRender()
    },
    dispatchResumePickerKey: (keyInput) => {
      if (!resumePickerState) return
      const reduced = reduceResumePickerKey(resumePickerState, keyInput, computeResumeVisibleCount(getViewportSize().height))
      resumePickerState = reduced.state
      if (reduced.action.type === "cancel") { closeResumePicker({ cancelled: true }); return }
      if (reduced.action.type === "select") { selectResumeSession(reduced.action.session); return }
      if (reduced.action.type === "toggle-all-projects") {
        const nextShowAll = !resumePickerState.showAllProjects
        resumePickerState = createResumePickerState({
          sessions: listSavedSessions({ cwd: nextShowAll ? undefined : process.cwd(), limit: 100 }),
          currentSessionId: deps.getSession()?.getTranscriptSessionId(), showAllProjects: nextShowAll, searchQuery: resumePickerState.searchQuery
        })
      } else if (reduced.action.type === "open-preview") {
        resumePickerState = {
          ...resumePickerState, mode: "preview",
          previewSession: loadSavedSession(reduced.action.session.sessionId, { cwd: resumePickerState.showAllProjects ? undefined : process.cwd() })
        }
      }
      refreshResumePicker()
    },
    dispatchActivePickerKey: (keyInput) => {
      if (!activePickerState) return
      const reduced = reduceInteractivePickerKey(activePickerState, keyInput, computePickerVisibleCount(getViewportSize().height, activePickerState.showPreview))
      activePickerState = reduced.state
      if (reduced.action.type === "cancel") { closeInteractiveOverlay({ cancelled: true }); return }
      if (reduced.action.type === "select") { handleInteractivePickerSelect(reduced.action.item); return }
      if (reduced.action.type === "focus-changed" && activePickerState.kind === "theme") {
        deps.onApplyThemeLive((reduced.action.item.payload as ThemePickerPayload).name)
      }
      if (reduced.action.type === "custom" && activePickerState.kind === "mcp") {
        const { verb, item } = reduced.action
        if (verb === "refresh") {
          mcpManager.refreshDiscovery(); activePickerState = createMcpPickerState(mcpManager.listServers())
          refreshInteractiveOverlay(); deps.onStopSpinner("Refreshed MCP server discovery.", deps.getTheme().text.muted); return
        }
        if (item) { closeInteractiveOverlay(); void deps.onRunPrompt(`/mcp ${verb} ${(item.payload as McpPickerPayload).serverName}`); return }
      }
      refreshInteractiveOverlay()
    },
    refreshConfigPickerIfOpen: (selectedKey) => {
      if (activePickerState?.kind === "config") {
        activePickerState = createConfigPickerState(deps.buildConfigSnapshot(), selectedKey)
        refreshInteractiveOverlay()
      }
    }
  }
}
