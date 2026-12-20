/**
 * Unified modal stack coordinator and Wave 3 modal dispatcher extracted from
 * `chatApp.ts`. Uses `RenderSlot` so modal/picker container swaps always call
 * `destroyRecursively()` on evicted OpenTUI nodes, and lazy-loads all 26 heavy
 * modal modules via `await import(...)` so `import("./tui/chatApp.ts")` does
 * not parse modal modules before Frame #1.
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import type { BoxRenderable, CliRenderer, Renderable } from "@opentui/core"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { MailboxMessage } from "../agents/mailbox.ts"
import type { PromptHistoryPasteRef, PromptHistoryRecord } from "../chat/history.ts"
import type { PermissionRule } from "../chat/permissions.ts"
import { ensureCloudPrimaryModelsInCatalog } from "../chat/primaryModelCycle.ts"
import { readStoredPreferences, type PreferenceTuiScreenMode, type ReasoningEffortProfile } from "../chat/preferences.ts"
import { withDownloadableLocalModelsForPicker } from "../chat/provider.ts"
import { listSavedSessions, loadSavedSession, type LoadedSession, type SavedSessionSummary } from "../chat/transcript.ts"
import type { TuiSessionController } from "../contracts/sessionView.ts"
import { ALL_HOOK_EVENT_NAMES, type HookConfigSource, type HookDefinition } from "../hooks/schema.ts"
import type { McpManager } from "../mcp/client.ts"
import {
  loadSettingsCascade,
  resolveUserSettingsPath,
  updateSettingsFileSync,
  writeSkillEnableRuleSync,
  type SettingsCascadeResult
} from "../runtime/settingsCascade.ts"
import type { AskUserQuestionRequest, AskUserQuestionResponse } from "../tools/askUserQuestionTool.ts"
import { ALLOWED_SESSION_COLORS, type SessionAccentColor } from "../tools/configTool.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import type { BtwModalState } from "./btwModal.ts"
import type { ContextModalState } from "./contextModal.ts"
import type { DoctorModalState } from "./doctorModal.ts"
import type { ElicitationModalState } from "./elicitationModal.ts"
import type { GlobalSearchModalState } from "./globalSearchModal.ts"
import type { HelpModalState, ShortcutOverlayState } from "./helpOverlay.ts"
import type { HistorySearchModalState } from "./historySearchModal.ts"
import {
  TranscriptSearchController, computePickerVisibleCount, createConfigModalDescriptor,
  createConfigPickerState, createInteractivePickerState, createMcpPickerState,
  createModelPickerModalDescriptor, createModelPickerState, createThemePickerState,
  reduceInteractivePickerKey, renderConfigModal, renderInteractivePicker, renderTranscriptSearchOverlay,
  type ConfigItemPayload, type ConfigModalScope, type ConfigModalSettingId, type ConfigModalSettingValue,
  type ConfigModalTabId, type ConfigModalValues, type ConfigSettingKey, type InteractivePickerItem,
  type InteractivePickerState, type McpPickerPayload, type ThemePickerPayload
} from "./interactivePickers.ts"
import { getDefaultKeybindingsTemplate, resolveKeybindingsFilePath, type KeymapDispatcher } from "./keymap.ts"
import type { McpManagerModalState } from "./mcpManagerModal.ts"
import {
  createModalStackController, type ModalKeyInput, type ModalKeyResult,
  type ModalOverlayDescriptor, type ModalStackController
} from "./modalPrimitives.ts"
import type { AgentsModalState } from "./modals/agentsModal.ts"
import type { ExportModalState } from "./modals/exportModal.ts"
import type { HooksModalState } from "./modals/hooksModal.ts"
import type { MemoryModalState } from "./modals/memoryModal.ts"
import type { ModelUpgradeModalState } from "./modals/modelUpgradeModal.ts"
import type { ModelsManagerModalState } from "./modals/modelsManagerModal.ts"
import type {
  BypassPermissionsDialogState, InvalidSettingsDialogState,
  MCPServerMultiselectState, WorktreeExitDialogState
} from "./modals/safetyGuards.ts"
import type { WalletModalState } from "./modals/walletModal.ts"
import { walletCapabilities } from "#capabilities/wallet"
import type { SkillsModalState } from "./modals/skillsModal.ts"
import type { TeamMemberView, TeamModalState } from "./modals/teamModal.ts"
import type { PluginsControlCenterState } from "./pluginsControlCenter.ts"
import type { QuestionModalState } from "./questionModal.ts"
import type { ResumePickerState } from "./resumePicker.ts"
import type { RewindModalState } from "./rewindModal.ts"
import { RenderSlot } from "./state/renderSlot.ts"
import { copyToClipboardUnified } from "./terminalProtocol.ts"
import type { PsionicThemeTokens, ThemePreferenceName } from "./theme.ts"
import type { TrustDialogResult, TrustDialogState, createTrustDialogDescriptor } from "./trustDialog.ts"
import { createUiEffectRunner, type UiEffectRunner } from "./uiEffectRunner.ts"

interface LazyModalModuleMap {
  btw: typeof import("./btwModal.ts")
  context: typeof import("./contextModal.ts")
  copy: typeof import("./copyPicker.ts")
  diff: typeof import("./diffModal.ts")
  doctor: typeof import("./doctorModal.ts")
  elicitation: typeof import("./elicitationModal.ts")
  globalSearch: typeof import("./globalSearchModal.ts")
  helpOverlay: typeof import("./helpOverlay.ts")
  historySearch: typeof import("./historySearchModal.ts")
  mcp: typeof import("./mcpManagerModal.ts")
  agents: typeof import("./modals/agentsModal.ts")
  export: typeof import("./modals/exportModal.ts")
  hooks: typeof import("./modals/hooksModal.ts")
  memory: typeof import("./modals/memoryModal.ts")
  modelUpgrade: typeof import("./modals/modelUpgradeModal.ts")
  modelsManager: typeof import("./modals/modelsManagerModal.ts")
  safetyGuards: typeof import("./modals/safetyGuards.ts")
  skills: typeof import("./modals/skillsModal.ts")
  wallet: typeof import("./modals/walletModal.ts") | undefined
  team: typeof import("./modals/teamModal.ts")
  permissions: typeof import("./permissionsModal.ts")
  plugins: typeof import("./pluginsControlCenter.ts")
  question: typeof import("./questionModal.ts")
  resumePicker: typeof import("./resumePicker.ts")
  rewind: typeof import("./rewindModal.ts")
  stats: typeof import("./statsModal.ts")
  tasks: typeof import("./tasksModal.ts")
  terminalSetup: typeof import("./terminalSetupModal.ts")
  trustDialog: typeof import("./trustDialog.ts")
}

type LazyModalKey = keyof LazyModalModuleMap

const resolvedModalCache: Partial<LazyModalModuleMap> = {}
const inflightModalPromises = new Map<LazyModalKey, Promise<unknown>>()

const LAZY_MODAL_ASYNC_LOADERS: { readonly [K in LazyModalKey]: () => Promise<LazyModalModuleMap[K]> } = {
  btw: () => import("./btwModal.ts"),
  context: () => import("./contextModal.ts"),
  copy: () => import("./copyPicker.ts"),
  diff: () => import("./diffModal.ts"),
  doctor: () => import("./doctorModal.ts"),
  elicitation: () => import("./elicitationModal.ts"),
  globalSearch: () => import("./globalSearchModal.ts"),
  helpOverlay: () => import("./helpOverlay.ts"),
  historySearch: () => import("./historySearchModal.ts"),
  mcp: () => import("./mcpManagerModal.ts"),
  agents: () => import("./modals/agentsModal.ts"),
  export: () => import("./modals/exportModal.ts"),
  hooks: () => import("./modals/hooksModal.ts"),
  memory: () => import("./modals/memoryModal.ts"),
  modelUpgrade: () => import("./modals/modelUpgradeModal.ts"),
  modelsManager: () => import("./modals/modelsManagerModal.ts"),
  safetyGuards: () => import("./modals/safetyGuards.ts"),
  skills: () => import("./modals/skillsModal.ts"),
  wallet: () =>
    typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
      ? (walletCapabilities.loadWalletModalModule() as Promise<
          typeof import("./modals/walletModal.ts") | undefined
        >)
      : Promise.resolve(undefined),
  team: () => import("./modals/teamModal.ts"),
  permissions: () => import("./permissionsModal.ts"),
  plugins: () => import("./pluginsControlCenter.ts"),
  question: () => import("./questionModal.ts"),
  resumePicker: () => import("./resumePicker.ts"),
  rewind: () => import("./rewindModal.ts"),
  stats: () => import("./statsModal.ts"),
  tasks: () => import("./tasksModal.ts"),
  terminalSetup: () => import("./terminalSetupModal.ts"),
  trustDialog: () => import("./trustDialog.ts")
}

async function loadModalModule<K extends LazyModalKey>(key: K): Promise<LazyModalModuleMap[K]> {
  const cached = resolvedModalCache[key]
  if (cached) return cached
  const existing = inflightModalPromises.get(key) as Promise<LazyModalModuleMap[K]> | undefined
  if (existing) return existing
  const promise = LAZY_MODAL_ASYNC_LOADERS[key]().then((mod) => {
    resolvedModalCache[key] = mod
    inflightModalPromises.delete(key)
    return mod
  })
  inflightModalPromises.set(key, promise)
  return promise
}

function loadModalModuleSync<K extends LazyModalKey>(key: K): LazyModalModuleMap[K] | undefined {
  return resolvedModalCache[key]
}

export async function preloadAllModalModules(): Promise<void> {
  const keys = Object.keys(LAZY_MODAL_ASYNC_LOADERS) as Array<LazyModalKey>
  await Promise.all(keys.map((k) => loadModalModule(k)))
}

export function resetModalModuleCacheForTests(): void {
  for (const k of Object.keys(resolvedModalCache) as Array<LazyModalKey>) {
    delete resolvedModalCache[k]
  }
  inflightModalPromises.clear()
}

if (process.env["VITEST"] === "true") {
  void preloadAllModalModules()
}

/** Diagnostic helper returning which lazy modal modules have been loaded so far. */
export function getLoadedModalModuleKeys(): ReadonlyArray<string> {
  return Object.keys(resolvedModalCache)
}

interface ChatSessionRc09Seam {
  removePermissionRule?: ((rule: Pick<PermissionRule, "toolName" | "behavior" | "pattern">) => boolean) | undefined
  removeDirectory?: ((dirPath: string) => boolean) | undefined
  reloadCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
  reloadSkills?: (() => ReadonlyArray<import("../skills/discovery.ts").DiscoveredSkillEntry>) | undefined
}

/** Canonical Wave 3 + P3 modal IDs supported by `chatApp.ts` modal dispatch. */
export const WAVE3_MODAL_IDS = [
  "config", "status", "usage", "model", "models", "model-upgrade", "permissions", "tasks", "diff", "copy",
  "resume", "context", "doctor", "help", "shortcuts", "keybindings",
  "btw", "mcp", "plugins", "hooks", "agents", "skills", "wallet", "memory", "team", "export",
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
  readonly dispatchPaste: (text: string) => ModalKeyResult
  readonly notifyResize: (cols: number, rows: number) => void
  readonly renderTop: (renderer: CliRenderer, container: BoxRenderable, theme: PsionicThemeTokens) => boolean
  readonly clear: () => void
  readonly getEvictedNodeCount: (container: BoxRenderable) => number
}

function renderModalByKind(
  kind: string,
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: unknown
): boolean {
  switch (kind) {
    case "trust-dialog": {
      const mod = loadModalModuleSync("trustDialog")
      if (!mod) { void loadModalModule("trustDialog"); return false }
      mod.renderTrustDialog(renderer, container, theme, state as TrustDialogState)
      return true
    }
    case "rewind-modal": {
      const mod = loadModalModuleSync("rewind")
      if (!mod) { void loadModalModule("rewind"); return false }
      mod.renderRewindModal(renderer, container, theme, state as RewindModalState)
      return true
    }
    case "question-modal": {
      const mod = loadModalModuleSync("question")
      if (!mod) { void loadModalModule("question"); return false }
      mod.renderQuestionModal(renderer, container, theme, state as QuestionModalState)
      return true
    }
    case "context": {
      const mod = loadModalModuleSync("context")
      if (!mod) { void loadModalModule("context"); return false }
      mod.renderContextModal(renderer, container, theme, state as ContextModalState)
      return true
    }
    case "doctor": {
      const mod = loadModalModuleSync("doctor")
      if (!mod) { void loadModalModule("doctor"); return false }
      mod.renderDoctorModal(renderer, container, theme, state as DoctorModalState)
      return true
    }
    case "models-manager": {
      const mod = loadModalModuleSync("modelsManager")
      if (!mod) { void loadModalModule("modelsManager"); return false }
      mod.renderModelsManagerModal(renderer, container, theme, state as ModelsManagerModalState)
      return true
    }
    case "model-upgrade": {
      const mod = loadModalModuleSync("modelUpgrade")
      if (!mod) { void loadModalModule("modelUpgrade"); return false }
      mod.renderModelUpgradeModal(renderer, container, theme, state as ModelUpgradeModalState)
      return true
    }
    case "shortcuts": {
      const mod = loadModalModuleSync("helpOverlay")
      if (!mod) { void loadModalModule("helpOverlay"); return false }
      mod.renderShortcutOverlay(renderer, container, theme, state as ShortcutOverlayState)
      return true
    }
    case "help": {
      const mod = loadModalModuleSync("helpOverlay")
      if (!mod) { void loadModalModule("helpOverlay"); return false }
      mod.renderHelpModal(renderer, container, theme, state as HelpModalState)
      return true
    }
    case "btw": {
      const mod = loadModalModuleSync("btw")
      if (!mod) { void loadModalModule("btw"); return false }
      mod.renderBtwModal(renderer, container, theme, state as BtwModalState)
      return true
    }
    case "mcp": {
      const mod = loadModalModuleSync("mcp")
      if (!mod) { void loadModalModule("mcp"); return false }
      mod.renderMcpManagerModal(renderer, container, theme, state as McpManagerModalState)
      return true
    }
    case "plugins": {
      const mod = loadModalModuleSync("plugins")
      if (!mod) { void loadModalModule("plugins"); return false }
      mod.renderPluginsControlCenterModal(renderer, container, theme, state as PluginsControlCenterState)
      return true
    }
    case "mcp-elicitation": {
      const mod = loadModalModuleSync("elicitation")
      if (!mod) { void loadModalModule("elicitation"); return false }
      mod.renderElicitationModal(renderer, container, theme, state as ElicitationModalState)
      return true
    }
    case "hooks-modal": {
      const mod = loadModalModuleSync("hooks")
      if (!mod) { void loadModalModule("hooks"); return false }
      mod.renderHooksModal(renderer, container, theme, state as HooksModalState)
      return true
    }
    case "agents-modal": {
      const mod = loadModalModuleSync("agents")
      if (!mod) { void loadModalModule("agents"); return false }
      mod.renderAgentsModal(renderer, container, theme, state as AgentsModalState)
      return true
    }
    case "skills-modal": {
      const mod = loadModalModuleSync("skills")
      if (!mod) { void loadModalModule("skills"); return false }
      mod.renderSkillsModal(renderer, container, theme, state as SkillsModalState)
      return true
    }
    case "wallet-modal": {
      const mod = loadModalModuleSync("wallet")
      if (!mod) { void loadModalModule("wallet"); return false }
      mod.renderWalletModal(renderer, container, theme, state as WalletModalState)
      return true
    }
    case "memory-modal": {
      const mod = loadModalModuleSync("memory")
      if (!mod) { void loadModalModule("memory"); return false }
      mod.renderMemoryModal(renderer, container, theme, state as MemoryModalState)
      return true
    }
    case "team-modal": {
      const mod = loadModalModuleSync("team")
      if (!mod) { void loadModalModule("team"); return false }
      mod.renderTeamModal(renderer, container, theme, state as TeamModalState)
      return true
    }
    case "export-modal": {
      const mod = loadModalModuleSync("export")
      if (!mod) { void loadModalModule("export"); return false }
      mod.renderExportModal(renderer, container, theme, state as ExportModalState)
      return true
    }
    case "bypass-permissions-dialog": {
      const mod = loadModalModuleSync("safetyGuards")
      if (!mod) { void loadModalModule("safetyGuards"); return false }
      mod.renderBypassPermissionsDialog(renderer, container, theme, state as BypassPermissionsDialogState)
      return true
    }
    case "invalid-settings-dialog": {
      const mod = loadModalModuleSync("safetyGuards")
      if (!mod) { void loadModalModule("safetyGuards"); return false }
      mod.renderInvalidSettingsDialog(renderer, container, theme, state as InvalidSettingsDialogState)
      return true
    }
    case "mcp-server-multiselect-dialog": {
      const mod = loadModalModuleSync("safetyGuards")
      if (!mod) { void loadModalModule("safetyGuards"); return false }
      mod.renderMCPServerMultiselectDialog(renderer, container, theme, state as MCPServerMultiselectState)
      return true
    }
    case "worktree-exit-dialog": {
      const mod = loadModalModuleSync("safetyGuards")
      if (!mod) { void loadModalModule("safetyGuards"); return false }
      mod.renderWorktreeExitDialog(renderer, container, theme, state as WorktreeExitDialogState)
      return true
    }
    case "global-search": {
      const mod = loadModalModuleSync("globalSearch")
      if (!mod) { void loadModalModule("globalSearch"); return false }
      container.add(mod.renderGlobalSearchModal(renderer, state as GlobalSearchModalState, theme))
      return true
    }
    case "history-search": {
      const mod = loadModalModuleSync("historySearch")
      if (!mod) { void loadModalModule("historySearch"); return false }
      container.add(mod.renderHistorySearchModal(renderer, state as HistorySearchModalState, theme))
      return true
    }
    default:
      return false
  }
}

export function createChatAppModalCoordinator(options?: {
  readonly onChange?: (() => void) | undefined
}): ChatAppModalCoordinator {
  const stack = createModalStackController()
  const customRenderers = new Map<string, ModalCustomRenderer>()
  const containerSlots = new WeakMap<BoxRenderable, RenderSlot<Renderable, BoxRenderable>>()
  const activeContainers = new Set<BoxRenderable>()

  const getSlot = (container: BoxRenderable): RenderSlot<Renderable, BoxRenderable> => {
    let slot = containerSlots.get(container)
    if (!slot) {
      slot = new RenderSlot<Renderable, BoxRenderable>(container)
      containerSlots.set(container, slot)
    }
    activeContainers.add(container)
    return slot
  }

  const clearTrackedSlots = (): void => {
    for (const container of [...activeContainers]) {
      if (container.isDestroyed) {
        activeContainers.delete(container)
        continue
      }
      containerSlots.get(container)?.clear()
    }
  }

  const pruneStaleRenderers = (): void => {
    const activeIds = new Set(stack.list().map((entry) => entry.descriptor.id))
    for (const id of [...customRenderers.keys()]) {
      if (!activeIds.has(id)) customRenderers.delete(id)
    }
    if (!stack.isOpen()) clearTrackedSlots()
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
    dispatchPaste(text: string): ModalKeyResult {
      const top = stack.top()
      if (!top) return { handled: false }
      const pasteable = top.descriptor as ModalOverlayDescriptor<unknown, unknown> & {
        readonly handlePaste?: ((rawText: string) => ModalKeyResult) | undefined
      }
      if (typeof pasteable.handlePaste !== "function") {
        return { handled: false }
      }
      const outcome = pasteable.handlePaste(text)
      if (outcome.handled && outcome.close) {
        stack.pop(outcome.result)
        pruneStaleRenderers()
      }
      if (outcome.handled) options?.onChange?.()
      return outcome
    },
    notifyResize(cols: number, rows: number): void {
      stack.notifyResize(cols, rows)
      if (stack.isOpen()) options?.onChange?.()
    },
    renderTop(renderer: CliRenderer, container: BoxRenderable, theme: PsionicThemeTokens): boolean {
      const slot = getSlot(container)
      const top = stack.top()
      if (!top) {
        slot.clear()
        return false
      }
      const custom = customRenderers.get(top.descriptor.id)
      if (custom) {
        slot.renderInto((c) => {
          custom(renderer, c, theme)
        })
        return true
      }
      let rendered = false
      slot.renderInto((c) => {
        rendered = renderModalByKind(top.descriptor.kind, renderer, c, theme, top.descriptor.getState())
      })
      return rendered
    },
    clear(): void {
      customRenderers.clear()
      stack.clear()
      clearTrackedSlots()
      options?.onChange?.()
    },
    getEvictedNodeCount: (container: BoxRenderable) => containerSlots.get(container)?.getEvictedCount() ?? 0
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
    if (!(ALL_HOOK_EVENT_NAMES as ReadonlyArray<string>).includes(hook.event)) continue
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
  readonly getSession: () => TuiSessionController | undefined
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
  readonly onApplyLoadedEndpoint?: ((endpoint: import("../chat/provider.ts").ChatEndpoint) => void) | undefined
  readonly isTurnActive?: (() => boolean) | undefined
  readonly onApplyConfigChanges?:
    | ((changes: Partial<Record<ConfigModalSettingId | string, ConfigModalSettingValue | unknown>>, scope?: ConfigModalScope) => void)
    | undefined
  readonly onUpdateChrome?: (() => void) | undefined
  readonly onNotice?: ((text: string) => void) | undefined
  readonly onInsertPrompt?: ((text: string, submit?: boolean, pastedContents?: ReadonlyArray<PromptHistoryPasteRef>) => void) | undefined
  readonly onRedraw?: (() => void) | undefined
}

export interface OpenModalOptions {
  readonly args?: string | undefined
  readonly payload?: unknown | undefined
  readonly initialTab?: ConfigModalTabId | undefined
  readonly scope?: ConfigModalScope | undefined
}

export type SafetyGuardId =
  | "bypass-permissions"
  | "invalid-settings"
  | "mcp-multiselect"
  | "worktree-exit"

export interface Wave3ModalDispatcher {
  readonly openModal: (modalId: string, options?: OpenModalOptions) => boolean
  readonly openModalAsync: (modalId: string, options?: OpenModalOptions) => Promise<boolean>
  readonly openSafetyGuard: (guard: SafetyGuardId, payload?: unknown) => boolean
  readonly openSafetyGuardAsync: (guard: SafetyGuardId, payload?: unknown) => Promise<boolean>
}

function modalIdToLazyKey(id: string): LazyModalKey | undefined {
  switch (id) {
    case "permissions": return "permissions"
    case "tasks": return "tasks"
    case "diff": return "diff"
    case "copy": return "copy"
    case "context": return "context"
    case "doctor": return "doctor"
    case "shortcuts":
    case "keybindings":
    case "help": return "helpOverlay"
    case "btw": return "btw"
    case "mcp": return "mcp"
    case "plugins": return "plugins"
    case "hooks": return "hooks"
    case "agents": return "agents"
    case "skills": return "skills"
    case "wallet": return "wallet"
    case "memory": return "memory"
    case "models": return "modelsManager"
    case "model-upgrade": return "modelUpgrade"
    case "team": return "team"
    case "export": return "export"
    case "stats": return "stats"
    case "terminal-setup": return "terminalSetup"
    case "search": return "globalSearch"
    case "history-search": return "historySearch"
    case "bypass-permissions":
    case "invalid-settings":
    case "mcp-multiselect":
    case "worktree-exit": return "safetyGuards"
    default: return undefined
  }
}

/** Pure, testable Wave 3 modal dispatcher with lazy `await import(...)` modal loading. */
export function createWave3ModalDispatcher(deps: Wave3ModalDispatcherDeps): Wave3ModalDispatcher {
  const effectRunner = deps.effectRunner ?? createUiEffectRunner()
  const redraw = (): void => { deps.onRedraw?.() }
  const vp = (r: CliRenderer) => ({ viewportWidth: Math.max(40, r.width - 4), viewportHeight: Math.max(8, r.height - 6) })

  const pushWithRedraw = <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>,
    customRender?: ModalCustomRenderer | undefined
  ): void => {
    deps.modalCoordinator.pushDescriptor(descriptor, customRender)
    redraw()
  }

  const mountSafetyGuardWithMod = (
    mod: LazyModalModuleMap["safetyGuards"],
    guard: SafetyGuardId,
    payload?: unknown
  ): boolean => {
    const session = deps.getSession()
    if (guard === "bypass-permissions") {
      const { descriptor } = mod.createBypassPermissionsDialogDescriptor({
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
      pushWithRedraw(descriptor, (r, c, th) => mod.renderBypassPermissionsDialog(r, c, th, descriptor.getState()))
      return true
    }
    if (guard === "invalid-settings") {
      const warnings = (Array.isArray(payload) ? payload : session?.getSettingsWarnings()) ?? []
      const { descriptor } = mod.createInvalidSettingsDialogDescriptor({
        warnings: warnings as ReadonlyArray<import("../runtime/settingsCascade.ts").SettingsWarning>,
        onResolve: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderInvalidSettingsDialog(r, c, th, descriptor.getState()))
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
      const { descriptor } = mod.createMCPServerMultiselectDialogDescriptor({
        servers, configPath: path.join(deps.getCwd(), ".mcp.json"), onResolve: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderMCPServerMultiselectDialog(r, c, th, descriptor.getState()))
      return true
    }
    if (guard === "worktree-exit") {
      const meta =
        typeof payload === "object" && payload !== null
          ? (payload as { readonly branchName?: string; readonly worktreePath?: string; readonly statusLines?: ReadonlyArray<string> })
          : {}
      const { descriptor } = mod.createWorktreeExitDialogDescriptor({
        branchLabel: meta.branchName ?? "worktree",
        worktreePath: meta.worktreePath ?? deps.getCwd(),
        statusLines: meta.statusLines ?? [],
        onResolve: redraw
      })
      pushWithRedraw(descriptor, (r, c, th) => mod.renderWorktreeExitDialog(r, c, th, descriptor.getState()))
      return true
    }
    return false
  }

  const openSafetyGuardAsync: Wave3ModalDispatcher["openSafetyGuardAsync"] = async (guard, payload) => {
    const mod = await loadModalModule("safetyGuards")
    return mountSafetyGuardWithMod(mod, guard, payload)
  }

  let pendingProxySeq = 0
  const pushPendingLazyModal = (
    id: string,
    priority: "modal" | "blocking",
    loadAndMount: () => Promise<boolean>
  ): void => {
    const pendingId = `lazy-pending-${id}-${++pendingProxySeq}`
    const bufferedKeys: Array<ModalKeyInput> = []
    let cancelled = false
    const placeholder: ModalOverlayDescriptor<{ readonly loading: true }, undefined> = {
      id: pendingId,
      kind: id,
      title: id,
      priority,
      dismissible: priority !== "blocking",
      getState: () => ({ loading: true }),
      handleKey: (key) => {
        if (key.name === "escape" && priority !== "blocking") {
          cancelled = true
          return { handled: true, close: true, result: undefined }
        }
        bufferedKeys.push(key)
        return { handled: true }
      }
    }
    pushWithRedraw(placeholder)
    void loadAndMount().then(() => {
      if (cancelled) {
        deps.modalCoordinator.stack.closeById(pendingId)
        return
      }
      deps.modalCoordinator.stack.closeById(pendingId)
      for (const buffered of bufferedKeys) {
        deps.modalCoordinator.dispatchKey(buffered)
      }
      redraw()
    })
  }

  const openSafetyGuard: Wave3ModalDispatcher["openSafetyGuard"] = (guard, payload) => {
    const mod = loadModalModuleSync("safetyGuards")
    if (mod) return mountSafetyGuardWithMod(mod, guard, payload)
    pushPendingLazyModal(guard, "blocking", () => openSafetyGuardAsync(guard, payload))
    return true
  }

  const mountLoadedModal = (id: string, modalOpts: OpenModalOptions): boolean => {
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
            permissionMode: session?.getPermissionMode() ?? cs?.permissionMode ?? "bypassPermissions",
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
        const pickerModels = withDownloadableLocalModelsForPicker(
          ensureCloudPrimaryModelsInCatalog(session?.getCatalog() ?? [], session?.getCloudAuth()),
          { homeDir, cloudAuth: session?.getCloudAuth() }
        )
        const { controller, descriptor } = createModelPickerModalDescriptor({
          models: pickerModels,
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

      case "models": {
        const mod = loadModalModuleSync("modelsManager")
        if (!mod) return false
        const initialCatalog = modalOpts.payload as import("../chat/modelManager.ts").LocalModelsCatalogSnapshot | undefined
        if (!initialCatalog) {
          void (async () => {
            const mgr = await import("../chat/modelManager.ts")
            const snap = await mgr.inspectLocalModelsCatalog({
              homeDir,
              activeModelId: session?.getEndpoint().model
            })
            mountLoadedModal("models", { ...modalOpts, payload: snap })
          })()
          return true
        }
        const argTarget = (modalOpts.args ?? "").trim().toLowerCase()
        const initialModelId: import("../chat/modelManager.ts").ManagedModelId | undefined =
          argTarget.includes("mistral") || argTarget.includes("nemochonk")
            ? "local/mistral-5-nano"
            : argTarget.includes("glimmer") || argTarget.includes("muse")
              ? "local/muse-glimmer-1.5"
              : argTarget.includes("pq4a")
                ? "local/pq4a"
                : undefined

        let unsubscribeUpdates: (() => void) | undefined
        const refreshCatalogInto = async (
          ctrl: import("./modals/modelsManagerModal.ts").ModelsManagerModalController,
          statusMessage?: string,
          statusTone?: import("./modals/modelsManagerModal.ts").ModelsManagerModalState["statusTone"]
        ): Promise<void> => {
          const mgr = await import("../chat/modelManager.ts")
          const snap = await mgr.inspectLocalModelsCatalog({
            homeDir,
            activeModelId: deps.getSession()?.getEndpoint().model
          })
          ctrl.updateCatalog(snap, {
            busyMessage: undefined,
            ...(statusMessage !== undefined ? { statusMessage } : {}),
            ...(statusTone !== undefined ? { statusTone } : {})
          })
          redraw()
        }

        const { controller, descriptor } = mod.createModelsManagerModalDescriptor({
          catalog: initialCatalog,
          initialModelId,
          onCommand: async (cmd, ctrl) => {
            if (cmd.type === "close") {
              unsubscribeUpdates?.()
              unsubscribeUpdates = undefined
              redraw()
              return
            }
            const mgr = await import("../chat/modelManager.ts")
            try {
              if (cmd.type === "refresh") {
                await refreshCatalogInto(ctrl, "Refreshed model status.", "info")
                return
              }
              if (cmd.type === "load-and-switch") {
                ctrl.setStatus(undefined, "info", `Loading ${cmd.modelId} into memory…`)
                redraw()
                const nextEp = await mgr.loadManagedLocalModel(cmd.modelId, {
                  homeDir,
                  onProgress: (msg) => {
                    ctrl.setStatus(undefined, "info", msg)
                    redraw()
                  }
                })
                deps.onApplyLoadedEndpoint?.(nextEp)
                await refreshCatalogInto(ctrl, `Loaded & switched to ${cmd.modelId} (${nextEp.baseUrl}).`, "success")
                return
              }
              if (cmd.type === "unload") {
                ctrl.setStatus(undefined, "info", `Unloading ${cmd.modelId} from memory…`)
                redraw()
                await mgr.unloadManagedLocalModel(cmd.modelId, { homeDir })
                await refreshCatalogInto(ctrl, `Unloaded ${cmd.modelId} from RAM/Metal.`, "success")
                return
              }
              if (cmd.type === "download-or-resume") {
                mgr.startBackgroundModelPackDownload(cmd.modelId, {
                  homeDir,
                  onCompleted: async () => {
                    deps.onNotice?.(`${cmd.modelId} download verified and ready in /models.`)
                    await refreshCatalogInto(ctrl, `${cmd.modelId} verified and ready to load.`, "success")
                  }
                })
                await refreshCatalogInto(
                  ctrl,
                  `Downloading ${cmd.modelId} in background (Esc closes while transfer continues).`,
                  "info"
                )
                return
              }
              if (cmd.type === "pause-download") {
                mgr.pauseBackgroundModelDownload(cmd.modelId)
                await refreshCatalogInto(
                  ctrl,
                  `Paused ${cmd.modelId} download (.part saved for HTTP Range resume).`,
                  "warning"
                )
                return
              }
              if (cmd.type === "upgrade-checkpoint") {
                mgr.startBackgroundPq4aLoraUpgrade({
                  homeDir,
                  onCompleted: async () => {
                    if (!deps.isTurnActive?.()) {
                      try {
                        const reloaded = await mgr.loadManagedLocalModel("local/pq4a", {
                          homeDir,
                          forceRestart: true
                        })
                        deps.onApplyLoadedEndpoint?.(reloaded)
                        deps.onNotice?.("Upgraded & reloaded PQ4A 1217 (v35_L11_24) on 127.0.0.1:8093.")
                      } catch {
                        deps.onNotice?.("PQ4A 1217 (v35_L11_24) verified on disk; activates on next reload.")
                      }
                    } else {
                      deps.onNotice?.("PQ4A 1217 (v35_L11_24) verified on disk; reload anytime in /models.")
                    }
                    await refreshCatalogInto(ctrl, "Upgraded to PQ4A 1217 (v35_L11_24).", "success")
                  }
                })
                await refreshCatalogInto(
                  ctrl,
                  "Downloading PQ4A 1217 (86.3 MB) in background…",
                  "info"
                )
                return
              }
              if (cmd.type === "toggle-ignore-upgrade") {
                const cur = ctrl.getSelectedModel()
                const nextIgnore = cur?.checkpoint?.ignored ? undefined : "pq4a-1217-v35"
                mgr.setIgnoredModelUpgrade(nextIgnore, homeDir)
                await refreshCatalogInto(
                  ctrl,
                  nextIgnore
                    ? "Ignored startup prompts for PQ4A 1217."
                    : "Re-enabled startup prompts for PQ4A 1217.",
                  "info"
                )
                return
              }
              if (cmd.type === "redownload-verify" || cmd.type === "redownload-clean") {
                await mgr.redownloadManagedLocalModel(cmd.modelId, {
                  homeDir,
                  cleanAll: cmd.type === "redownload-clean",
                  onCompleted: async () => {
                    await refreshCatalogInto(ctrl, `${cmd.modelId} re-verified and ready.`, "success")
                  }
                })
                await refreshCatalogInto(
                  ctrl,
                  `Started ${cmd.type === "redownload-clean" ? "clean re-download" : "re-verification"} for ${cmd.modelId}…`,
                  "info"
                )
                return
              }
              if (cmd.type === "delete-model") {
                ctrl.setStatus(undefined, "warning", `Deleting ${cmd.modelId} from disk…`)
                redraw()
                await mgr.deleteManagedLocalModel(cmd.modelId, { homeDir })
                await refreshCatalogInto(ctrl, `Deleted ${cmd.modelId} weights & partial files.`, "warning")
                return
              }
            } catch (err) {
              ctrl.setStatus(err instanceof Error ? err.message : String(err), "error")
              redraw()
            }
          }
        })

        void import("../chat/modelManager.ts").then((mgr) => {
          let lastTick = 0
          unsubscribeUpdates = mgr.subscribeModelDownloadUpdates(() => {
            const now = Date.now()
            if (now - lastTick < 120) return
            lastTick = now
            void refreshCatalogInto(controller)
          })
        })

        const wrappedDescriptor: typeof descriptor = {
          ...descriptor,
          onClose: (res) => {
            unsubscribeUpdates?.()
            unsubscribeUpdates = undefined
            descriptor.onClose?.(res)
          }
        }
        pushWithRedraw(wrappedDescriptor, (r, c, th) =>
          mod.renderModelsManagerModal(r, c, th, controller.getState())
        )
        return true
      }

      case "model-upgrade": {
        const mod = loadModalModuleSync("modelUpgrade")
        if (!mod) return false
        const initialSnap = modalOpts.payload as import("../chat/modelManager.ts").LocalModelsCatalogSnapshot | undefined
        if (!initialSnap) {
          void (async () => {
            const mgr = await import("../chat/modelManager.ts")
            const snap = await mgr.inspectLocalModelsCatalog({
              homeDir,
              activeModelId: session?.getEndpoint().model
            })
            mountLoadedModal("model-upgrade", { ...modalOpts, payload: snap })
          })()
          return true
        }
        const pq4a = initialSnap.models.find((m) => m.id === "local/pq4a")
        const ck = pq4a?.checkpoint
        if (!pq4a || !ck) return false
        let unsubscribe: (() => void) | undefined
        const { controller, descriptor } = mod.createModelUpgradeModalDescriptor({
          state: {
            phase:
              pq4a.state === "downloading"
                ? "downloading"
                : ck.upgradeAvailable
                  ? "upgrade-available"
                  : pq4a.state === "not-installed"
                    ? "not-installed"
                    : "up-to-date",
            installedReleaseLabel: ck.installedLabel,
            installedCheckpointTag: ck.installedTag,
            installedSha256Prefix: ck.installedShaPrefix,
            installedSupportNote: ck.supportNote,
            latestReleaseId: ck.latestReleaseId,
            latestReleaseLabel: ck.latestLabel,
            latestCheckpointTag: ck.latestTag,
            latestSha256Prefix: ck.latestShaPrefix,
            downloadSizeLabel: "86.3 MB",
            baseModelSummary: pq4a.disk.shardSummary,
            companionSummary: pq4a.disk.companionSummary,
            ignored: ck.ignored
          },
          onAction: async (res, ctrl) => {
            const mgr = await import("../chat/modelManager.ts")
            if (res.action === "ignore-release") {
              mgr.setIgnoredModelUpgrade("pq4a-1217-v35", homeDir)
              deps.onNotice?.("Ignored PQ4A 1217 update prompt. Open /models anytime to upgrade.")
            } else if (res.action === "unignore-release") {
              mgr.setIgnoredModelUpgrade(undefined, homeDir)
              ctrl.updateState({ ignored: false })
              redraw()
            } else if (res.action === "cancel-download") {
              mgr.pauseBackgroundModelDownload("local/pq4a")
              deps.onNotice?.("Paused background download (.part saved for resume in /models).")
            } else if (res.action === "reload-now") {
              try {
                const nextEp = await mgr.loadManagedLocalModel("local/pq4a", {
                  homeDir,
                  forceRestart: true
                })
                deps.onApplyLoadedEndpoint?.(nextEp)
                deps.onNotice?.("Activated PQ4A 1217 (v35_L11_24) on 127.0.0.1:8093.")
              } catch (err) {
                deps.onNotice?.(`Reload failed: ${err instanceof Error ? err.message : String(err)}`)
              }
            } else if (res.action === "start-background-upgrade") {
              ctrl.updateState({
                phase: "downloading",
                progress: { downloadedBytes: 0, totalBytes: ck.upgradeBytes, sourceLabel: "Hugging Face CDN" }
              })
              redraw()
              unsubscribe?.()
              unsubscribe = mgr.subscribeModelDownloadUpdates((ev) => {
                if (ev.targetId !== "local/pq4a") return
                if (ev.phase === "downloading" || ev.phase === "verifying") {
                  ctrl.updateState({
                    phase: ev.phase,
                    progress: {
                      downloadedBytes: ev.downloadedBytes,
                      totalBytes: ev.totalBytes,
                      bytesPerSecond: ev.bytesPerSec,
                      sourceLabel: ev.source ?? "Hugging Face CDN"
                    }
                  })
                  redraw()
                } else if (ev.phase === "error") {
                  ctrl.updateState({ phase: "error", errorMessage: ev.errorMessage })
                  redraw()
                }
              })
              mgr.startBackgroundPq4aLoraUpgrade({
                homeDir,
                onCompleted: async () => {
                  unsubscribe?.()
                  unsubscribe = undefined
                  if (!deps.isTurnActive?.()) {
                    try {
                      const nextEp = await mgr.loadManagedLocalModel("local/pq4a", {
                        homeDir,
                        forceRestart: true
                      })
                      deps.onApplyLoadedEndpoint?.(nextEp)
                      ctrl.updateState({
                        phase: "up-to-date",
                        installedReleaseLabel: "PQ4A 1217",
                        installedCheckpointTag: "v35_L11_24",
                        installedSha256Prefix: ck.latestShaPrefix,
                        installedSupportNote: "Latest default model"
                      })
                      deps.onNotice?.("Upgraded & reloaded PQ4A 1217 (v35_L11_24) on 127.0.0.1:8093.")
                      redraw()
                      return
                    } catch {
                      // fall through to ready-to-reload
                    }
                  }
                  ctrl.updateState({ phase: "ready-to-reload" })
                  deps.onNotice?.("PQ4A 1217 verified on disk — activate anytime in /models.")
                  redraw()
                }
              })
            }
          }
        })
        const wrapped: typeof descriptor = {
          ...descriptor,
          onClose: (r) => {
            unsubscribe?.()
            unsubscribe = undefined
            descriptor.onClose?.(r)
          }
        }
        pushWithRedraw(wrapped, (r, c, th) =>
          mod.renderModelUpgradeModal(r, c, th, controller.getState())
        )
        return true
      }

      case "permissions": {
        const mod = loadModalModuleSync("permissions")
        if (!mod) return false
        const { controller, descriptor } = mod.createPermissionsModalDescriptor({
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
        pushWithRedraw(descriptor, (r, c, th) => mod.renderPermissionsModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "tasks": {
        const mod = loadModalModuleSync("tasks")
        if (!mod) return false
        const runtime = session?.getTaskRuntime()
        const listEntries = () => (runtime?.listTasks() ?? []).map((task) => mod.taskStateToModalEntry(task))
        const { controller, descriptor } = mod.createTasksModalDescriptor({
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
        pushWithRedraw(descriptor, (r, c, th) => mod.renderTasksModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "diff": {
        const mod = loadModalModuleSync("diff")
        if (!mod) return false
        const runGitDiff = (gitArgs: ReadonlyArray<string>): string => {
          try {
            return execFileSync("git", gitArgs, { cwd, encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "pipe"] })
          } catch { return "" }
        }
        const { controller, descriptor } = mod.createDiffModalDescriptor({
          sources: [
            { id: "uncommitted", label: "Uncommitted", kind: "uncommitted", files: mod.parseGitDiffIntoFileEntries(runGitDiff(["diff"])) },
            { id: "staged", label: "Staged", kind: "staged", files: mod.parseGitDiffIntoFileEntries(runGitDiff(["diff", "--cached"])) }
          ],
          initialSourceId: modalOpts.args?.toLowerCase().includes("staged") ? "staged" : "uncommitted",
          onChange: redraw, onResolve: redraw
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderDiffModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "copy": {
        const mod = loadModalModuleSync("copy")
        if (!mod) return false
        const { controller, descriptor } = mod.createCopyPickerModalDescriptor({
          entries: mod.extractCopyableEntries(session?.getExportHistory() ?? []),
          onChange: redraw,
          onResolve: (result) => {
            if (result.copied && result.entry) deps.onNotice?.(`Copied ${result.entry.content.length} chars to clipboard.`)
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderCopyPickerModal(r, c, th, { controller, ...vp(r) }))
        return true
      }

      case "resume":
        if (deps.onOpenResumePicker) { deps.onOpenResumePicker(); return true }
        return false

      case "context": {
        const mod = loadModalModuleSync("context")
        if (!mod) return false
        const report = session?.getContextBreakdown()
        const fallback = {
          contextWindowTokens: 128_000, usedTokens: 0, usedPercent: 0, freeTokens: 128_000,
          autocompactThresholdTokens: 102_400, untilAutocompactTokens: 102_400,
          gridCols: 10, gridRows: 10, grid: [], categories: [], advisories: []
        }
        const { descriptor } = mod.createContextModalDescriptor({
          report, onRefresh: () => session?.getContextBreakdown() ?? report ?? fallback, onChange: redraw,
          onClose: (res) => {
            if (res.action === "compact") deps.onInsertPrompt?.("/compact", true)
            else if (res.action === "open-mcp") { openModal("mcp"); return }
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderContextModal(r, c, th, descriptor.getState()))
        return true
      }

      case "doctor": {
        const mod = loadModalModuleSync("doctor")
        if (!mod) return false
        const cached = session?.getLastDoctorReport() ?? {
          ok: true, version: PSIONIC_CODE_VERSION, cwd, generatedAt: new Date().toISOString(),
          durationMs: 0, counts: { pass: 0, warn: 0, fail: 0, total: 0 }, checks: []
        }
        const { controller, descriptor } = mod.createDoctorModalDescriptor({
          initialReport: cached,
          runChecks: async () => {
            if (session) return (await session.runDoctorDiagnostics()).report
            const { runDoctorChecks } = await import("../modes/doctorCli.ts")
            return runDoctorChecks({ cwd })
          },
          onChange: redraw, onClose: redraw
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderDoctorModal(r, c, th, descriptor.getState()))
        if (cached.checks.length === 0) void controller.rerun().catch(() => {})
        return true
      }

      case "shortcuts": {
        const mod = loadModalModuleSync("helpOverlay")
        if (!mod) return false
        const { descriptor } = mod.createShortcutOverlayDescriptor({
          dispatcher: deps.getKeymapDispatcher(), onChange: redraw,
          onClose: (res) => { if (res.action === "open-help") { openModal("help"); return } redraw() }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderShortcutOverlay(r, c, th, descriptor.getState()))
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
        const mod = loadModalModuleSync("helpOverlay")
        if (!mod) return false
        const { descriptor } = mod.createHelpModalDescriptor({
          initialTab: "general", dispatcher: deps.getKeymapDispatcher(), keybindingsPath: kbPath,
          commands: session ? session.getCommandRegistry().listDescriptors() : [],
          skills: session?.getSkills() ?? [], onChange: redraw,
          onClose: (res) => {
            if (res.action === "run-command" && res.commandName) deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderHelpModal(r, c, th, descriptor.getState()))
        return true
      }

      case "help": {
        const mod = loadModalModuleSync("helpOverlay")
        if (!mod) return false
        const { descriptor } = mod.createHelpModalDescriptor({
          dispatcher: deps.getKeymapDispatcher(),
          commands: session ? session.getCommandRegistry().listDescriptors() : [],
          skills: session?.getSkills() ?? [], onChange: redraw,
          onClose: (res) => {
            if (res.action === "run-command" && res.commandName) deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderHelpModal(r, c, th, descriptor.getState()))
        return true
      }

      case "btw": {
        const mod = loadModalModuleSync("btw")
        if (!mod) return false
        const runner = session
          ? mod.createBtwStreamRunner((q, opts) => session.runEphemeralSideQuery(q, { signal: opts?.signal }), effectRunner)
          : async () => "No active session connected for /btw side query."
        const { descriptor } = mod.createBtwModalDescriptor({
          initialQuestion: modalOpts.args?.trim() || undefined, runQuery: runner, onChange: redraw, onClose: redraw
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderBtwModal(r, c, th, descriptor.getState()))
        return true
      }

      case "mcp": {
        const mod = loadModalModuleSync("mcp")
        if (!mod) return false
        const { descriptor } = mod.createMcpManagerModalDescriptor({
          manager: mcpManager, cwd, homeDir, onChange: redraw,
          onClose: () => { deps.onUpdateChrome?.(); redraw() }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderMcpManagerModal(r, c, th, descriptor.getState()))
        return true
      }

      case "plugins": {
        const mod = loadModalModuleSync("plugins")
        if (!mod) return false
        const initialPluginId = modalOpts.args?.trim() || undefined
        const { descriptor } = mod.createPluginsControlCenterModalDescriptor({
          cwd,
          homeDir,
          ...(initialPluginId ? { initialPluginId } : {}),
          onChange: redraw,
          onClose: (res) => {
            if (res.mutated) {
              session?.reloadSettingsCascade?.()
              deps.onUpdateChrome?.()
            }
            redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          mod.renderPluginsControlCenterModal(r, c, th, descriptor.getState())
        )
        return true
      }

      case "hooks": {
        const mod = loadModalModuleSync("hooks")
        if (!mod) return false
        const persistAndReload = (hooks: ReadonlyArray<HookDefinition>, touchedSource?: HookConfigSource): void => {
          persistHooksToSettingsByScope(hooks, { cwd, homeDir, ...(touchedSource ? { touchedSource } : {}) })
          session?.reloadHooks()
          session?.reloadSettingsCascade()
          redraw()
        }
        const { controller, descriptor } = mod.createHooksModalDescriptor({
          hooks: session?.getHookRunner?.()?.getSnapshot() ?? [], cwd, sessionId: session?.getSessionId(),
          onAddHook: (added) => persistAndReload(controller.getState().hooks, added.source),
          onUpdateHook: (_idx, updated) => persistAndReload(controller.getState().hooks, updated.source),
          onDeleteHook: (_idx, removed) => persistAndReload(controller.getState().hooks, removed.source),
          onClose: (result) => {
            if (result?.changed) persistAndReload(result.hooks)
            else redraw()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderHooksModal(r, c, th, descriptor.getState()))
        return true
      }

      case "agents": {
        const mod = loadModalModuleSync("agents")
        if (!mod) return false
        const seam = session as unknown as ChatSessionRc09Seam | undefined
        const { descriptor } = mod.createAgentsModalDescriptor({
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
        pushWithRedraw(descriptor, (r, c, th) => mod.renderAgentsModal(r, c, th, descriptor.getState()))
        return true
      }

      case "skills": {
        const mod = loadModalModuleSync("skills")
        if (!mod) return false
        const seam = session as unknown as ChatSessionRc09Seam | undefined

        const collectAllDiscoveredSkills = (
          cascade: SettingsCascadeResult
        ): ReadonlyArray<import("../skills/discovery.ts").DiscoveredSkillEntry> => {
          const effectiveSettings =
            cascade.skillsLayers.length > 0 ? cascade.skillsLayers : cascade.settings.skills
          const discovered = mod.discoverSkillsForModal(cwd, {
            homeDir,
            extraDirs: cascade.settings.skills?.extraDirs,
            settings: effectiveSettings
          })
          const seenNames = new Set(discovered.map((s) => s.name.toLowerCase()))
          const extraSessionSkills: Array<import("../skills/discovery.ts").DiscoveredSkillEntry> = []
          for (const entry of session?.getSkills?.() ?? []) {
            const key = entry.name.toLowerCase()
            if (seenNames.has(key)) continue
            seenNames.add(key)
            const enabled = mod.resolveSkillEnabled(entry, effectiveSettings, { homeDir })
            extraSessionSkills.push({ ...entry, enabled })
          }
          return extraSessionSkills.length > 0 ? [...discovered, ...extraSessionSkills] : discovered
        }

        const initialCascade =
          session?.getSettingsCascade?.() ?? loadSettingsCascade({ cwd, homeDir })
        const initialAllSkills = collectAllDiscoveredSkills(initialCascade)
        session?.getCommandRegistry?.().setSkills(initialAllSkills)

        const { descriptor } = mod.createSkillsModalDescriptor({
          skills: initialAllSkills.map((entry) => mod.discoveredSkillToModalItem(entry)),
          onChange: redraw,
          onToggleSkill: (toggledItem, nextEnabled, scope) => {
            const writeRes = writeSkillEnableRuleSync(
              { name: toggledItem.name, enabled: nextEnabled },
              { scope, cwd, homeDir }
            )
            const refreshedCascade =
              session?.reloadSettingsCascade?.() ?? loadSettingsCascade({ cwd, homeDir })
            seam?.reloadSkills?.()
            const nextAllSkills = collectAllDiscoveredSkills(refreshedCascade)
            session?.getCommandRegistry?.().setSkills(nextAllSkills)
            const nextModalItems = nextAllSkills.map((entry) =>
              mod.discoveredSkillToModalItem(entry)
            )
            const resolved = nextModalItems.find(
              (s) => s.name.toLowerCase() === toggledItem.name.toLowerCase()
            )
            const effectiveEnabled = resolved ? resolved.enabled !== false : nextEnabled
            const notice =
              effectiveEnabled !== nextEnabled
                ? `Saved to ${scope} (${writeRes.filePath}), but /${toggledItem.name} remains [${effectiveEnabled ? "on" : "off"}] due to a higher-precedence settings layer.`
                : `/${toggledItem.name} ${nextEnabled ? "enabled [on]" : "disabled [off]"} in ${scope} (${writeRes.filePath}).`
            deps.onUpdateChrome?.()
            deps.onNotice?.(notice)
            redraw()
            return {
              ok: true,
              filePath: writeRes.filePath,
              skills: nextModalItems,
              notice
            }
          },
          onInvoke: (skill, args) => {
            if (skill.enabled === false) return
            const suffix = args.trim().length > 0 ? ` ${args.trim()}` : " "
            deps.onInsertPrompt?.(`/${skill.name.replace(/^\/+/, "")}${suffix}`, false)
          },
          onClose: redraw
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderSkillsModal(r, c, th, descriptor.getState()))
        return true
      }

      case "wallet": {
        if (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || !__PSIONIC_FEATURE_WALLET__) {
          return false
        }
        const mod = loadModalModuleSync("wallet")
        if (!mod) return false
        const payloadTab =
          modalOpts.payload &&
          typeof modalOpts.payload === "object" &&
          "initialTab" in modalOpts.payload &&
          typeof (modalOpts.payload as { readonly initialTab?: unknown }).initialTab === "string"
            ? (modalOpts.payload as { readonly initialTab: string }).initialTab
            : undefined
        const rawTab = (payloadTab ?? modalOpts.args ?? "").trim().toLowerCase()
        const initialTab =
          rawTab === "receive" || rawTab === "send" || rawTab === "history" || rawTab === "policy"
            ? rawTab
            : "overview"
        let runtimeRef: import("../wallet/walletRuntime.ts").PsionicWalletRuntime | undefined
        let unsubscribe: (() => void) | undefined
        const initialState = mod.createWalletModalState(
          mod.createInitialWalletModalSnapshot(),
          initialTab
        )
        const ensureRuntime = async () => {
          if (!runtimeRef) {
            const rt = (await walletCapabilities.getRuntime()) as
              | import("../wallet/walletRuntime.ts").PsionicWalletRuntime
              | undefined
            if (!rt) throw new Error("Wallet feature is disabled in this build.")
            runtimeRef = rt
          }
          return runtimeRef
        }
        const { descriptor, updateState } = mod.createWalletModalDescriptor({
          initialState,
          onChange: redraw,
          onClose: () => {
            unsubscribe?.()
            unsubscribe = undefined
            redraw()
          },
          onAction: (action, setState) => {
            void (async () => {
              try {
                const rt = await ensureRuntime()
                if (action.type === "refresh") {
                  const snapshot = await rt.refresh()
                  const unclaimedDeposits = snapshot.initialized
                    ? await rt.listUnclaimedDeposits().catch(() => [])
                    : []
                  setState((prev) => ({
                    ...prev,
                    snapshot,
                    unclaimedDeposits,
                    busyMessage: undefined,
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "init_create") {
                  const created = await rt.createWallet()
                  setState((prev) => ({
                    ...prev,
                    snapshot: created.snapshot,
                    unclaimedDeposits: [],
                    pendingOverwrite: undefined,
                    revealedMnemonic: created.mnemonic,
                    busyMessage: undefined,
                    statusMessage: "Wallet created! Back up the 12-word recovery phrase above.",
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "init_import") {
                  const snapshot = await rt.importWallet(action.mnemonic, action.force)
                  const unclaimedDeposits = await rt.listUnclaimedDeposits().catch(() => [])
                  setState((prev) => ({
                    ...prev,
                    snapshot,
                    unclaimedDeposits,
                    pendingOverwrite: undefined,
                    busyMessage: undefined,
                    statusMessage: "Wallet imported and connected.",
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "reveal_mnemonic") {
                  const mnemonic = await rt.revealMnemonic()
                  setState((prev) => ({
                    ...prev,
                    revealedMnemonic: mnemonic,
                    busyMessage: undefined,
                    statusMessage: "Recovery phrase revealed. Press [b] again to hide.",
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "claim_deposits") {
                  const res = await rt.claimDeposits()
                  const remainingDeposits = await rt.listUnclaimedDeposits().catch(() => [])
                  setState((prev) => ({
                    ...prev,
                    snapshot: rt.getSnapshot(),
                    unclaimedDeposits: remainingDeposits,
                    busyMessage: undefined,
                    statusMessage: `Claimed ${res.claimed.length} deposit(s) (+${res.claimedSats.toLocaleString("en-US")} sats).`,
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "receive") {
                  const res = await rt.receive({
                    method: action.method,
                    amountSats: action.amountSats,
                    description: action.description
                  })
                  setState((prev) => ({
                    ...prev,
                    lastReceive: res,
                    busyMessage: undefined,
                    statusMessage: `Ready to receive via ${action.method}. Press [y] to copy.`,
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "copy") {
                  copyToClipboardUnified(action.text)
                  setState((prev) => ({
                    ...prev,
                    statusMessage: `Copied ${action.label} to clipboard.`,
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "prepare_send") {
                  const quote = await rt.prepareSend({
                    destination: action.destination,
                    amountSats: action.amountSats,
                    confirmationSpeed: action.confirmationSpeed
                  })
                  setState((prev) => ({
                    ...prev,
                    pendingQuote: quote,
                    busyMessage: undefined,
                    statusMessage: `Quote ready (total ${quote.totalSats.toLocaleString("en-US")} sats · fee ${quote.feeSats.toLocaleString("en-US")} sats). Press [Enter] to confirm send.`,
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "execute_send") {
                  const receipt = await rt.send({
                    destination: action.destination,
                    amountSats: action.amountSats,
                    comment: action.memo,
                    confirmationSpeed: action.confirmationSpeed,
                    maxApprovedTotalSats: action.maxApprovedTotalSats,
                    maxApprovedFeeSats: action.maxApprovedFeeSats
                  })
                  setState((prev) => ({
                    ...prev,
                    snapshot: rt.getSnapshot(),
                    pendingQuote: undefined,
                    lastSend: receipt,
                    sendDestinationDraft: "",
                    sendAmountDraft: "",
                    sendMemoDraft: "",
                    busyMessage: undefined,
                    statusMessage: `Sent ₿ ${receipt.amountSats.toLocaleString("en-US")} sats (fee ${receipt.feeSats.toLocaleString("en-US")} sats).`,
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "load_history") {
                  const payments = await rt.listPayments(25)
                  setState((prev) => ({
                    ...prev,
                    payments,
                    busyMessage: undefined,
                    errorMessage: undefined
                  }))
                  return
                }
                if (action.type === "update_policy") {
                  const nextPolicy = rt.updatePolicy(action.patch)
                  setState((prev) => ({
                    ...prev,
                    snapshot: { ...prev.snapshot, policy: nextPolicy },
                    busyMessage: undefined,
                    statusMessage: "Agent spend policy updated.",
                    errorMessage: undefined
                  }))
                  return
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                const errCode =
                  err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
                    ? (err as { code: string }).code
                    : undefined
                if (
                  (errCode === "wallet_already_exists" || msg.includes("wallet_already_exists")) &&
                  (action.type === "init_create" || action.type === "init_import") &&
                  !action.force
                ) {
                  setState((prev) => ({
                    ...prev,
                    pendingOverwrite:
                      action.type === "init_create"
                        ? { kind: "create" }
                        : { kind: "import", mnemonic: action.mnemonic },
                    busyMessage: undefined,
                    errorMessage: undefined
                  }))
                  return
                }
                if (
                  (errCode === "quote_exceeded" || msg.includes("quote_exceeded")) &&
                  action.type === "execute_send"
                ) {
                  setState((prev) => ({
                    ...prev,
                    pendingQuote: undefined,
                    busyMessage: undefined,
                    errorMessage: "Fee rose above approved quote — press [Enter] to requote."
                  }))
                  return
                }
                setState((prev) => ({ ...prev, busyMessage: undefined, errorMessage: msg }))
              }
            })()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) => mod.renderWalletModal(r, c, th, descriptor.getState()))
        void (async () => {
          try {
            const rt = await ensureRuntime()
            unsubscribe = rt.subscribe((snapshot) => {
              updateState((prev) => ({ ...prev, snapshot }))
            })
            const snapshot = await rt.refresh()
            const [payments, unclaimedDeposits] = snapshot.initialized
              ? await Promise.all([
                  initialTab === "history" ? rt.listPayments(25).catch(() => []) : Promise.resolve([]),
                  rt.listUnclaimedDeposits().catch(() => [])
                ])
              : [[], []]
            updateState((prev) => ({
              ...prev,
              snapshot,
              unclaimedDeposits,
              payments: payments.length > 0 ? payments : prev.payments,
              busyMessage: undefined
            }))
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            updateState((prev) => ({ ...prev, busyMessage: undefined, errorMessage: msg }))
          }
        })()
        return true
      }

      case "memory": {
        const mod = loadModalModuleSync("memory")
        if (!mod) return false
        const { descriptor } = mod.createMemoryModalDescriptor({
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
        pushWithRedraw(descriptor, (r, c, th) => mod.renderMemoryModal(r, c, th, descriptor.getState()))
        return true
      }

      case "team": {
        const mod = loadModalModuleSync("team")
        if (!mod) return false
        const teamMgr = session?.getTeamManager?.()
        const dagTasks = session?.getTaskDagStore().list() ?? []
        const ep = session?.getEndpoint()
        const stats = session?.getStats()
        const countUnreadSafe = (agentId: string): number => {
          if (!teamMgr) return 0
          try { return teamMgr.mailbox.readInboxSync(agentId, { teamId: teamMgr.teamId, unreadOnly: true }).length } catch { return 0 }
        }
        const members: Array<TeamMemberView> = []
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
        const { descriptor } = mod.createTeamModalDescriptor({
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
        pushWithRedraw(descriptor, (r, c, th) => mod.renderTeamModal(r, c, th, descriptor.getState()))
        return true
      }

      case "export": {
        const mod = loadModalModuleSync("export")
        if (!mod) return false
        const ep = session?.getEndpoint()
        const stats = session?.getExportStats()
        const { descriptor } = mod.createExportModalDescriptor({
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
        pushWithRedraw(descriptor, (r, c, th) => mod.renderExportModal(r, c, th, descriptor.getState()))
        return true
      }

      case "stats": {
        const mod = loadModalModuleSync("stats")
        if (!mod) return false
        const controller = new mod.StatsModalController({ aggregateOptions: { homeDir }, onChange: redraw, onClose: redraw })
        pushWithRedraw(controller.toOverlayDescriptor(), (r, c, th) => {
          c.add(mod.mountStatsModal(r, controller, th).root)
        })
        return true
      }

      case "terminal-setup": {
        const mod = loadModalModuleSync("terminalSetup")
        if (!mod) return false
        const controller = new mod.TerminalSetupModalController({ onChange: redraw, onClose: redraw })
        pushWithRedraw(controller.toOverlayDescriptor(), (r, c, th) => {
          c.add(mod.mountTerminalSetupModal(r, controller, th).root)
        })
        return true
      }

      case "search": {
        const mod = loadModalModuleSync("globalSearch")
        if (!mod) return false
        const savedSessions = listSavedSessions({ cwd, homeDir, limit: 50 }).map((s) => ({
          id: s.sessionId, title: s.firstPrompt || s.sessionId,
          summary: `${s.turns} turn${s.turns === 1 ? "" : "s"} · ${s.model}`,
          updatedAt: s.updatedAt, turnCount: s.turns
        }))
        const mcpPrompts = mcpManager.listServers()
          .filter((s) => s.status === "connected" && s.prompts && s.prompts.length > 0)
          .flatMap((s) => (s.prompts ?? []).map((p) => ({ server: s.spec.name, name: p.name, description: p.description, arguments: p.arguments })))
        const controller = mod.createGlobalSearchModal({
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
        const descriptor = controller.toOverlayDescriptor()
        pushWithRedraw(descriptor, (r, c, th) => {
          c.add(mod.renderGlobalSearchModal(r, descriptor.getState(), th))
        })
        return true
      }

      case "history-search": {
        const mod = loadModalModuleSync("historySearch")
        if (!mod) return false
        const controller = mod.createHistorySearchModal({
          records: deps.getPromptHistoryRecords?.() ?? [], initialQuery: modalOpts.args ?? "",
          onAccept: (res) => deps.onInsertPrompt?.(res.text, res.acceptMode === "submit", res.entry.pastedContents),
          onChange: redraw, onClose: redraw
        })
        const descriptor = controller.toOverlayDescriptor()
        pushWithRedraw(descriptor, (r, c, th) => {
          c.add(mod.renderHistorySearchModal(r, descriptor.getState(), th))
        })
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

  const openModalAsync: Wave3ModalDispatcher["openModalAsync"] = async (rawModalId, modalOpts = {}) => {
    const id = rawModalId.trim().toLowerCase()
    if (
      id === "bypass-permissions" ||
      id === "invalid-settings" ||
      id === "mcp-multiselect" ||
      id === "worktree-exit"
    ) {
      return openSafetyGuardAsync(id, modalOpts.payload)
    }
    if (id === "models" || id === "model-upgrade") {
      await loadModalModule(id === "models" ? "modelsManager" : "modelUpgrade")
      const mgr = await import("../chat/modelManager.ts")
      const snap =
        (modalOpts.payload as import("../chat/modelManager.ts").LocalModelsCatalogSnapshot | undefined) ??
        (await mgr.inspectLocalModelsCatalog({
          homeDir: deps.getHomeDir?.(),
          activeModelId: deps.getSession()?.getEndpoint().model
        }))
      return mountLoadedModal(id, { ...modalOpts, payload: snap })
    }
    const lazyKey = modalIdToLazyKey(id)
    if (lazyKey) {
      await loadModalModule(lazyKey)
    }
    return mountLoadedModal(id, modalOpts)
  }

  const openModal: Wave3ModalDispatcher["openModal"] = (rawModalId, modalOpts = {}) => {
    const id = rawModalId.trim().toLowerCase()
    const mounted = mountLoadedModal(id, modalOpts)
    if (mounted) return true
    const lazyKey = modalIdToLazyKey(id)
    if (lazyKey) {
      const priority = lazyKey === "safetyGuards" ? "blocking" : "modal"
      pushPendingLazyModal(id, priority, () => openModalAsync(id, modalOpts))
      return true
    }
    return false
  }

  return { openModal, openModalAsync, openSafetyGuard, openSafetyGuardAsync }
}

export async function promptTrustDialog(options: {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly cwd: string
  readonly canonicalPath: string
  readonly artifacts: Parameters<typeof createTrustDialogDescriptor>[0]["artifacts"]
}): Promise<TrustDialogResult | undefined> {
  const mod = await loadModalModule("trustDialog")
  return new Promise<TrustDialogResult | undefined>((resolve) => {
    let settled = false
    const { descriptor } = mod.createTrustDialogDescriptor({
      cwd: options.cwd, canonicalPath: options.canonicalPath, artifacts: options.artifacts, allowSafeMode: true,
      onResolve: (result) => { if (!settled) { settled = true; resolve(result) } }
    })
    options.modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
      mod.renderTrustDialog(r, c, th, descriptor.getState())
    )
  })
}

export async function promptQuestionModal(options: {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly request: AskUserQuestionRequest
  readonly previewViewportLines: number
  readonly onOpenInEditor: (currentText: string) => Promise<string | undefined>
  readonly onChange: () => void
  readonly onFocusInput: () => void
}): Promise<AskUserQuestionResponse> {
  const mod = await loadModalModule("question")
  return new Promise<AskUserQuestionResponse>((resolve) => {
    let settled = false
    const { descriptor } = mod.createQuestionModalDescriptor({
      request: options.request, previewViewportLines: options.previewViewportLines,
      onOpenInEditor: options.onOpenInEditor, onChange: options.onChange,
      onResolve: (response) => {
        if (settled) return
        settled = true
        options.onFocusInput()
        resolve(response)
      }
    })
    options.modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
      mod.renderQuestionModal(r, c, th, descriptor.getState())
    )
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
  readonly getSession: () => TuiSessionController | undefined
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

/** Manages fullscreen non-stack pickers (model, theme, config, MCP, resume) and transcript search overlay via `RenderSlot`. */
export function createOverlayPickerController(deps: OverlayPickerControllerDeps): OverlayPickerController {
  const { renderer, resumePickerBox, overlayPickerBox, transcriptSearch, mcpManager } = deps
  const resumeSlot = new RenderSlot<Renderable, BoxRenderable>(resumePickerBox)
  const overlaySlot = new RenderSlot<Renderable, BoxRenderable>(overlayPickerBox)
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
    overlaySlot.clear()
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
      overlaySlot.renderInto((box) => {
        renderTranscriptSearchOverlay(renderer, box, deps.getTheme(), transcriptSearch, size.width)
      })
      renderer.requestRender()
      return
    }
    const pickerState = activePickerState
    if (!pickerState) {
      overlaySlot.clear()
      return
    }
    overlaySlot.renderInto((box) => {
      renderInteractivePicker(renderer, box, deps.getTheme(), {
        state: pickerState, viewportWidth: size.width, viewportHeight: size.height,
        onFocusIndex: (idx) => { if (activePickerState) activePickerState = { ...activePickerState, selectedIndex: idx } },
        onSelectItem: handleInteractivePickerSelect
      })
    })
    renderer.requestRender()
  }

  const openInteractivePicker = (state: InteractivePickerState<unknown>): void => {
    deps.onCloseAutocomplete()
    resumePickerState = undefined
    resumeSlot.clear()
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
    resumeSlot.clear()
    deps.onSyncViewport()
    deps.onFocusInput()
    if (opts.cancelled) deps.onStopSpinner("Resume cancelled", deps.getTheme().text.muted)
    renderer.requestRender()
  }

  const selectResumeSession = (chosen: SavedSessionSummary): void => {
    const showAll = resumePickerState?.showAllProjects ?? false
    resumePickerState = undefined
    resumeSlot.clear()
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
    const current = resumePickerState
    if (!current) {
      resumeSlot.clear()
      return
    }
    const mod = loadModalModuleSync("resumePicker")
    if (!mod) {
      void loadModalModule("resumePicker").then(() => {
        if (resumePickerState) refreshResumePicker()
      })
      return
    }
    const size = getViewportSize()
    resumeSlot.renderInto((box) => {
      mod.renderResumePicker(renderer, box, deps.getTheme(), {
        state: current, cwd: process.cwd(), viewportWidth: size.width, viewportHeight: size.height,
        onFocusIndex: (index) => { if (resumePickerState) resumePickerState = { ...resumePickerState, selectedIndex: index } },
        onSelectSession: selectResumeSession
      })
    })
    renderer.requestRender()
  }

  return {
    getResumePickerState: () => resumePickerState,
    getActivePickerState: () => activePickerState,
    clearResumePickerState: () => { resumePickerState = undefined; resumeSlot.clear() },
    refreshInteractiveOverlay,
    refreshResumePicker,
    closeInteractiveOverlay,
    closeResumePicker,
    openModelPicker: () => {
      const s = deps.getSession()
      const models = withDownloadableLocalModelsForPicker(
        ensureCloudPrimaryModelsInCatalog(s?.getCatalog() ?? [], s?.getCloudAuth()),
        { cloudAuth: s?.getCloudAuth() }
      )
      if (models.length === 0) { deps.onAppendNotice("No models available in catalog yet.", deps.getTheme().feedback.warning); return }
      const ep = s?.getEndpoint()
      openInteractivePicker(createModelPickerState({ models, activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined }))
    },
    openThemePicker: () => openInteractivePicker(createThemePickerState({ activeTheme: deps.getThemePreference() })),
    openConfigPicker: () => openInteractivePicker(createConfigPickerState(deps.buildConfigSnapshot())),
    openMcpPicker: () => openInteractivePicker(createMcpPickerState(mcpManager.listServers())),
    openTranscriptSearch: (initialQuery = "") => {
      deps.onCloseAutocomplete(); resumePickerState = undefined; resumeSlot.clear(); activePickerState = undefined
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
      void loadModalModule("resumePicker").then((mod) => {
        resumePickerState = mod.createResumePickerState({
          sessions,
          currentSessionId: deps.getSession()?.getTranscriptSessionId(),
          showAllProjects: effectiveShowAll
        })
        deps.onBlurInput(); deps.onSyncViewport(); renderer.requestRender()
      })
    },
    dispatchResumePickerKey: (keyInput) => {
      if (!resumePickerState) return
      const mod = loadModalModuleSync("resumePicker")
      if (!mod) return
      const reduced = mod.reduceResumePickerKey(resumePickerState, keyInput, mod.computeResumeVisibleCount(getViewportSize().height))
      resumePickerState = reduced.state
      if (reduced.action.type === "cancel") { closeResumePicker({ cancelled: true }); return }
      if (reduced.action.type === "select") { selectResumeSession(reduced.action.session); return }
      if (reduced.action.type === "toggle-all-projects") {
        const nextShowAll = !resumePickerState.showAllProjects
        resumePickerState = mod.createResumePickerState({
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
