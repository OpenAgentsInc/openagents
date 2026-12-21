/**
 * Lazy modal loader registry, unified `RenderSlot`-backed modal stack coordinator,
 * settings/hook persistence helpers, and Wave 3 modal dispatcher types.
 */
import * as fs from "node:fs"
import * as path from "node:path"
import type { BoxRenderable, CliRenderer, Renderable } from "@opentui/core"
import { earnCapabilities } from "#capabilities/earn"
import { walletCapabilities } from "#capabilities/wallet"
import type { CustomAgentProfile } from "../../agents/customProfiles.ts"
import type { PromptHistoryPasteRef, PromptHistoryRecord } from "../../chat/history.ts"
import type { PermissionRule } from "../../chat/permissions.ts"
import type { PreferenceTuiScreenMode, ReasoningEffortProfile } from "../../chat/preferences.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import { ALL_HOOK_EVENT_NAMES, type HookConfigSource, type HookDefinition } from "../../hooks/schema.ts"
import type { McpManager } from "../../mcp/client.ts"
import { resolveUserSettingsPath, updateSettingsFileSync } from "../../runtime/settingsCascade.ts"
import type { BtwModalState } from "../btwModal.ts"
import type { ContextModalState } from "../contextModal.ts"
import type { DoctorModalState } from "../doctorModal.ts"
import type { ElicitationModalState } from "../elicitationModal.ts"
import type { GlobalSearchModalState } from "../globalSearchModal.ts"
import type { HelpModalState, ShortcutOverlayState } from "../helpOverlay.ts"
import type { HistorySearchModalState } from "../historySearchModal.ts"
import {
  computePickerVisibleCount,
  createInteractivePickerState,
  reduceInteractivePickerKey,
  renderInteractivePicker,
  type ConfigModalScope,
  type ConfigModalSettingId,
  type ConfigModalSettingValue,
  type ConfigModalTabId,
  type InteractivePickerItem,
  type InteractivePickerState
} from "../interactivePickers.ts"
import type { KeymapDispatcher } from "../keymap.ts"
import type { McpManagerModalState } from "../mcpManagerModal.ts"
import {
  createModalStackController,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalStackController
} from "../modalPrimitives.ts"
import type { AgentsModalState } from "../modals/agentsModal.ts"
import type { ExportModalState } from "../modals/exportModal.ts"
import type { HooksModalState } from "../modals/hooksModal.ts"
import type { MemoryModalState } from "../modals/memoryModal.ts"
import type { ModelUpgradeModalState } from "../modals/modelUpgradeModal.ts"
import type { ModelsManagerModalState } from "../modals/modelsManagerModal.ts"
import type {
  BypassPermissionsDialogState,
  InvalidSettingsDialogState,
  MCPServerMultiselectState,
  WorktreeExitDialogState
} from "../modals/safetyGuards.ts"
import type { SkillsModalState } from "../modals/skillsModal.ts"
import type { TeamModalState } from "../modals/teamModal.ts"
import type { WalletModalState } from "../modals/walletModal.ts"
import type { EarnModalState } from "../modals/earnModal.ts"
import type { PluginsControlCenterState } from "../pluginsControlCenter.ts"
import type { QuestionModalState } from "../questionModal.ts"
import type { RewindModalState } from "../rewindModal.ts"
import { RenderSlot } from "../state/renderSlot.ts"
import type { PsionicThemeTokens, ThemePreferenceName } from "../theme.ts"
import type { TrustDialogState } from "../trustDialog.ts"
import type { UiEffectRunner } from "../uiEffectRunner.ts"

export interface LazyModalModuleMap {
  btw: typeof import("../btwModal.ts")
  context: typeof import("../contextModal.ts")
  copy: typeof import("../copyPicker.ts")
  diff: typeof import("../diffModal.ts")
  doctor: typeof import("../doctorModal.ts")
  elicitation: typeof import("../elicitationModal.ts")
  globalSearch: typeof import("../globalSearchModal.ts")
  helpOverlay: typeof import("../helpOverlay.ts")
  historySearch: typeof import("../historySearchModal.ts")
  mcp: typeof import("../mcpManagerModal.ts")
  agents: typeof import("../modals/agentsModal.ts")
  export: typeof import("../modals/exportModal.ts")
  hooks: typeof import("../modals/hooksModal.ts")
  memory: typeof import("../modals/memoryModal.ts")
  modelUpgrade: typeof import("../modals/modelUpgradeModal.ts")
  modelsManager: typeof import("../modals/modelsManagerModal.ts")
  safetyGuards: typeof import("../modals/safetyGuards.ts")
  skills: typeof import("../modals/skillsModal.ts")
  wallet: typeof import("../modals/walletModal.ts") | undefined
  earn: typeof import("../modals/earnModal.ts") | undefined
  team: typeof import("../modals/teamModal.ts")
  permissions: typeof import("../permissionsModal.ts")
  plugins: typeof import("../pluginsControlCenter.ts")
  question: typeof import("../questionModal.ts")
  resumePicker: typeof import("../resumePicker.ts")
  rewind: typeof import("../rewindModal.ts")
  stats: typeof import("../statsModal.ts")
  tasks: typeof import("../tasksModal.ts")
  terminalSetup: typeof import("../terminalSetupModal.ts")
  trustDialog: typeof import("../trustDialog.ts")
}

export type LazyModalKey = keyof LazyModalModuleMap

const resolvedModalCache: Partial<LazyModalModuleMap> = {}
const inflightModalPromises = new Map<LazyModalKey, Promise<unknown>>()

const LAZY_MODAL_ASYNC_LOADERS: { readonly [K in LazyModalKey]: () => Promise<LazyModalModuleMap[K]> } = {
  btw: () => import("../btwModal.ts"),
  context: () => import("../contextModal.ts"),
  copy: () => import("../copyPicker.ts"),
  diff: () => import("../diffModal.ts"),
  doctor: () => import("../doctorModal.ts"),
  elicitation: () => import("../elicitationModal.ts"),
  globalSearch: () => import("../globalSearchModal.ts"),
  helpOverlay: () => import("../helpOverlay.ts"),
  historySearch: () => import("../historySearchModal.ts"),
  mcp: () => import("../mcpManagerModal.ts"),
  agents: () => import("../modals/agentsModal.ts"),
  export: () => import("../modals/exportModal.ts"),
  hooks: () => import("../modals/hooksModal.ts"),
  memory: () => import("../modals/memoryModal.ts"),
  modelUpgrade: () => import("../modals/modelUpgradeModal.ts"),
  modelsManager: () => import("../modals/modelsManagerModal.ts"),
  safetyGuards: () => import("../modals/safetyGuards.ts"),
  skills: () => import("../modals/skillsModal.ts"),
  wallet: () =>
    typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
      ? (walletCapabilities.loadWalletModalModule() as Promise<
          typeof import("../modals/walletModal.ts") | undefined
        >)
      : Promise.resolve(undefined),
  earn: () =>
    typeof __PSIONIC_FEATURE_EARN__ !== "undefined" && __PSIONIC_FEATURE_EARN__
      ? (earnCapabilities.loadEarnModalModule() as Promise<
          typeof import("../modals/earnModal.ts") | undefined
        >)
      : Promise.resolve(undefined),
  team: () => import("../modals/teamModal.ts"),
  permissions: () => import("../permissionsModal.ts"),
  plugins: () => import("../pluginsControlCenter.ts"),
  question: () => import("../questionModal.ts"),
  resumePicker: () => import("../resumePicker.ts"),
  rewind: () => import("../rewindModal.ts"),
  stats: () => import("../statsModal.ts"),
  tasks: () => import("../tasksModal.ts"),
  terminalSetup: () => import("../terminalSetupModal.ts"),
  trustDialog: () => import("../trustDialog.ts")
}

export async function loadModalModule<K extends LazyModalKey>(key: K): Promise<LazyModalModuleMap[K]> {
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

export function loadModalModuleSync<K extends LazyModalKey>(key: K): LazyModalModuleMap[K] | undefined {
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

export interface ChatSessionRc09Seam {
  removePermissionRule?: ((rule: Pick<PermissionRule, "toolName" | "behavior" | "pattern">) => boolean) | undefined
  removeDirectory?: ((dirPath: string) => boolean) | undefined
  reloadCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
  reloadSkills?: (() => ReadonlyArray<import("../../skills/discovery.ts").DiscoveredSkillEntry>) | undefined
}

/** Canonical Wave 3 + P3 modal IDs supported by `chatApp.ts` modal dispatch. */
export const WAVE3_MODAL_IDS = [
  "config", "status", "usage", "model", "models", "model-upgrade", "permissions", "tasks", "diff", "copy",
  "resume", "context", "doctor", "help", "shortcuts", "keybindings",
  "btw", "mcp", "plugins", "hooks", "agents", "skills", "wallet", "earn", "memory", "team", "export",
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
    case "earn-modal": {
      const mod = loadModalModuleSync("earn")
      if (!mod) { void loadModalModule("earn"); return false }
      mod.renderEarnModal(renderer, container, theme, state as EarnModalState)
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

export function isSafeCustomAgentMarkdownPath(filePath: string, cwd: string, homeDir?: string): boolean {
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

export function extractStatusLineCommandFromSetting(raw: unknown): string {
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
  readonly onApplyLoadedEndpoint?: ((endpoint: import("../../chat/provider.ts").ChatEndpoint) => void) | undefined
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

export interface Wave3MountHelpers {
  readonly deps: Wave3ModalDispatcherDeps
  readonly effectRunner: UiEffectRunner
  readonly redraw: () => void
  readonly vp: (r: CliRenderer) => { readonly viewportWidth: number; readonly viewportHeight: number }
  readonly pushWithRedraw: <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>,
    customRender?: ModalCustomRenderer | undefined
  ) => void
  readonly openModal: (modalId: string, options?: OpenModalOptions) => boolean
  readonly openSafetyGuard: (guard: SafetyGuardId, payload?: unknown) => boolean
  readonly remountLoadedModal: (id: string, modalOpts: OpenModalOptions) => boolean
}

export function modalIdToLazyKey(id: string): LazyModalKey | undefined {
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
    case "earn": return "earn"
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
