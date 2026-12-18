/**
 * Layer 7 — Reusable interactive keyboard-navigable overlays (`/model`, `/theme`,
 * `/config`, `/mcp`), interactive transcript search (`Ctrl+Shift+F` / `/find`),
 * and footer cache-hit-rate + estimated USD spend formatters.
 *
 * Reuses the Psionic Dark pure-reducer + OpenTUI render pattern established in
 * `src/tui/resumePicker.ts`.
 */
import {
  BoxRenderable,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer,
  type KeyEvent
} from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type { AvailableModelOption, ChatMessage, ExecutionMode } from "../chat/provider.ts"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import type {
  ReasoningEffortProfile,
  ScreenModePreference
} from "../chat/preferences.ts"
import type { McpServerState } from "../mcp/client.ts"
import { PSIONIC_GLYPHS, formatModelDisplayName } from "./layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "./modalPrimitives.ts"
import { computeResumeWindow } from "./resumePicker.ts"
import {
  detectOsColorScheme,
  type PsionicThemeTokens,
  type ThemePreferenceName
} from "./theme.ts"

export { detectOsColorScheme }

export type InteractivePickerKind = "model" | "theme" | "config" | "mcp"

export const MODEL_EFFORT_LEVELS = ["low", "medium", "high", "max"] as const
export type ModelEffortLevel = (typeof MODEL_EFFORT_LEVELS)[number]

export function stepModelEffortLevel(
  current: ModelEffortLevel,
  delta: -1 | 1
): ModelEffortLevel {
  const idx = MODEL_EFFORT_LEVELS.indexOf(current)
  const safeIdx = idx >= 0 ? idx : 1
  const nextIdx = Math.max(0, Math.min(MODEL_EFFORT_LEVELS.length - 1, safeIdx + delta))
  return MODEL_EFFORT_LEVELS[nextIdx]!
}

export function mapEffortLevelToReasoningProfile(
  level: ModelEffortLevel
): ReasoningEffortProfile {
  switch (level) {
    case "low":
      return "low"
    case "medium":
      return "medium"
    case "high":
      return "high"
    case "max":
      return "xhigh"
  }
}

export function mapReasoningProfileToEffortLevel(
  profile: ReasoningEffortProfile | undefined
): ModelEffortLevel {
  switch (profile) {
    case "off":
    case "low":
      return "low"
    case "high":
      return "high"
    case "xhigh":
      return "max"
    case "medium":
    case "auto":
    default:
      return "medium"
  }
}

export function formatEffortSliderBar(current: ModelEffortLevel): string {
  const segments = MODEL_EFFORT_LEVELS.map((level) =>
    level === current ? `● ${level}` : `○ ${level}`
  )
  return `Effort: [ ${segments.join(" ── ")} ]  ←/→ adjust`
}

export interface InteractivePickerItem<T = unknown> {
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly category?: string | undefined
  readonly badge?: string | undefined
  readonly active?: boolean | undefined
  readonly previewLines: ReadonlyArray<string>
  readonly searchText: string
  readonly payload: T
}

export interface InteractivePickerState<T = unknown> {
  readonly kind: InteractivePickerKind
  readonly title: string
  readonly items: ReadonlyArray<InteractivePickerItem<T>>
  readonly searchQuery: string
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly showPreview: boolean
  readonly footerHint: string
  /** Optional inline effort slider level for `/model` picker (`←`/`→`). */
  readonly effortLevel?: ModelEffortLevel | undefined
  /** Indicates this overlay can safely open and apply changes mid-stream without blocking active turns. */
  readonly allowMidStream?: boolean | undefined
}

export interface PickerKeyInput {
  readonly name?: string | undefined
  readonly sequence?: string | undefined
  readonly ctrl?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly shift?: boolean | undefined
}

export type InteractivePickerAction<T = unknown> =
  | { readonly type: "none" }
  | { readonly type: "cancel" }
  | { readonly type: "select"; readonly item: InteractivePickerItem<T> }
  | { readonly type: "focus-changed"; readonly item: InteractivePickerItem<T> }
  | { readonly type: "effort-changed"; readonly effort: ModelEffortLevel }
  | {
      readonly type: "custom"
      readonly verb: "connect" | "disconnect" | "refresh"
      readonly item?: InteractivePickerItem<T> | undefined
    }

export function createInteractivePickerState<T>(options: {
  readonly kind: InteractivePickerKind
  readonly title: string
  readonly items: ReadonlyArray<InteractivePickerItem<T>>
  readonly searchQuery?: string | undefined
  readonly initialSelectedId?: string | undefined
  readonly showPreview?: boolean | undefined
  readonly footerHint?: string | undefined
  readonly effortLevel?: ModelEffortLevel | undefined
  readonly allowMidStream?: boolean | undefined
}): InteractivePickerState<T> {
  const initialIndex = options.initialSelectedId
    ? Math.max(
        0,
        options.items.findIndex((item) => item.id === options.initialSelectedId)
      )
    : Math.max(
        0,
        options.items.findIndex((item) => item.active === true)
      )
  return {
    kind: options.kind,
    title: options.title,
    items: options.items,
    searchQuery: options.searchQuery ?? "",
    selectedIndex: initialIndex >= 0 ? initialIndex : 0,
    scrollOffset: 0,
    showPreview: options.showPreview ?? true,
    footerHint:
      options.footerHint ?? "↑/↓ move · Enter select · Type to filter · Esc cancel",
    ...(options.effortLevel !== undefined ? { effortLevel: options.effortLevel } : {}),
    ...(options.allowMidStream !== undefined ? { allowMidStream: options.allowMidStream } : {})
  }
}

export function filterInteractivePickerItems<T>(
  items: ReadonlyArray<InteractivePickerItem<T>>,
  searchQuery: string
): ReadonlyArray<InteractivePickerItem<T>> {
  const trimmed = searchQuery.trim().toLowerCase()
  if (trimmed.length === 0) return items
  const tokens = trimmed.split(/\s+/).filter((tok) => tok.length > 0)
  if (tokens.length === 0) return items
  return items.filter((item) => {
    const haystack = `${item.title} ${item.subtitle} ${item.badge ?? ""} ${item.searchText}`.toLowerCase()
    return tokens.every((tok) => haystack.includes(tok))
  })
}

export function computePickerVisibleCount(
  viewportHeight: number,
  hasPreview: boolean,
  singleLine: boolean = false
): number {
  const safeH = Math.max(8, Math.trunc(viewportHeight))
  if (singleLine) {
    // OpenCode-style compact single-line rows: 1 top border + 1 header/search + 1 effort + 1 footer = 4 chrome rows
    return Math.max(3, safeH - 5)
  }
  const effectivePreview = hasPreview && safeH >= 18
  const chromeRows = effectivePreview ? 12 : 6
  return Math.max(2, Math.floor(Math.max(4, safeH - chromeRows) / 2))
}

function extractPickerPrintableChar(key: PickerKeyInput): string | undefined {
  if (key.ctrl || key.meta) return undefined
  if (key.name === "space") return " "
  if (typeof key.sequence === "string" && key.sequence.length === 1) {
    const code = key.sequence.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) return key.sequence
  }
  if (typeof key.name === "string" && key.name.length === 1) {
    const code = key.name.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) {
      return key.shift ? key.name.toUpperCase() : key.name
    }
  }
  return undefined
}

export function reduceInteractivePickerKey<T>(
  state: InteractivePickerState<T>,
  key: PickerKeyInput,
  visibleCount: number = 8
): { readonly state: InteractivePickerState<T>; readonly action: InteractivePickerAction<T> } {
  const filtered = filterInteractivePickerItems(state.items, state.searchQuery)
  const win = computeResumeWindow(
    filtered.length,
    state.selectedIndex,
    state.scrollOffset,
    visibleCount
  )
  const focused = filtered[win.selectedIndex]

  if (key.ctrl && key.name === "c") {
    return { state, action: { type: "cancel" } }
  }

  if (key.name === "escape") {
    if (state.searchQuery.length > 0) {
      return {
        state: { ...state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 },
        action: { type: "none" }
      }
    }
    return { state, action: { type: "cancel" } }
  }

  if (key.name === "return" || key.name === "kpenter") {
    if (!focused) return { state, action: { type: "none" } }
    return { state, action: { type: "select", item: focused } }
  }

  // MCP overlay shortcut actions (`Ctrl+R` refresh, `Ctrl+D` disconnect, `Ctrl+K` connect)
  if (state.kind === "mcp" && key.ctrl) {
    if (key.name === "r") {
      return { state, action: { type: "custom", verb: "refresh", item: focused } }
    }
    if (key.name === "d" && focused) {
      return { state, action: { type: "custom", verb: "disconnect", item: focused } }
    }
    if (key.name === "k" && focused) {
      return { state, action: { type: "custom", verb: "connect", item: focused } }
    }
  }

  // Model overlay: inline `←`/`→` effort slider (`low` / `medium` / `high` / `max`)
  if (state.kind === "model" && !key.ctrl && !key.meta && (key.name === "left" || key.name === "right")) {
    const current = state.effortLevel ?? "medium"
    const next = stepModelEffortLevel(current, key.name === "right" ? 1 : -1)
    if (next === current) {
      return { state: state.effortLevel === undefined ? { ...state, effortLevel: current } : state, action: { type: "none" } }
    }
    return {
      state: { ...state, effortLevel: next },
      action: { type: "effort-changed", effort: next }
    }
  }

  // Config overlay: Space toggles immediately when searchQuery is empty
  if (state.kind === "config" && state.searchQuery.length === 0 && key.name === "space" && focused) {
    return { state, action: { type: "select", item: focused } }
  }

  const moveSelection = (
    targetIndex: number
  ): { readonly state: InteractivePickerState<T>; readonly action: InteractivePickerAction<T> } => {
    const nextWin = computeResumeWindow(
      filtered.length,
      targetIndex,
      win.scrollOffset,
      visibleCount
    )
    const nextState: InteractivePickerState<T> = {
      ...state,
      selectedIndex: nextWin.selectedIndex,
      scrollOffset: nextWin.scrollOffset
    }
    const nextFocused = filtered[nextWin.selectedIndex]
    return {
      state: nextState,
      action:
        nextFocused && nextWin.selectedIndex !== win.selectedIndex
          ? { type: "focus-changed", item: nextFocused }
          : { type: "none" }
    }
  }

  if (key.name === "down" || (key.ctrl && key.name === "n")) {
    return moveSelection(win.selectedIndex + 1)
  }
  if (key.name === "up" || (key.ctrl && key.name === "p")) {
    return moveSelection(win.selectedIndex - 1)
  }
  if (key.name === "pagedown") {
    return moveSelection(win.selectedIndex + Math.max(1, visibleCount))
  }
  if (key.name === "pageup") {
    return moveSelection(win.selectedIndex - Math.max(1, visibleCount))
  }
  if (key.name === "home") {
    return moveSelection(0)
  }
  if (key.name === "end") {
    return moveSelection(Math.max(0, filtered.length - 1))
  }

  if (key.name === "backspace" || key.name === "delete") {
    if (state.searchQuery.length === 0) return { state, action: { type: "none" } }
    return {
      state: {
        ...state,
        searchQuery: state.searchQuery.slice(0, -1),
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "none" }
    }
  }

  if (key.ctrl && key.name === "u") {
    if (state.searchQuery.length === 0) return { state, action: { type: "none" } }
    return {
      state: { ...state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 },
      action: { type: "none" }
    }
  }

  const ch = extractPickerPrintableChar(key)
  if (ch !== undefined) {
    return {
      state: {
        ...state,
        searchQuery: state.searchQuery + ch,
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "none" }
    }
  }

  return { state, action: { type: "none" } }
}

export function keyEventToPickerInput(key: KeyEvent): PickerKeyInput {
  return {
    name: key.name,
    sequence: key.sequence,
    ctrl: key.ctrl,
    meta: key.meta,
    shift: key.shift
  }
}

// ============================================================================
// Concrete Overlay Builders: /model, /theme, /config, /mcp
// ============================================================================

export function createModelPickerState(options: {
  readonly models: ReadonlyArray<AvailableModelOption>
  readonly activeModel?: { readonly id: string; readonly baseUrl: string } | undefined
  readonly searchQuery?: string | undefined
  readonly effortLevel?: ModelEffortLevel | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
}): InteractivePickerState<AvailableModelOption> {
  const visibleModels = cloudCapabilities.cloudEnabled
    ? options.models
    : options.models.filter(
        (m) =>
          m.status !== "cloud" &&
          m.status !== "login-required" &&
          (m.provider === "psionic" ||
            m.provider === "local" ||
            m.provider.startsWith("psionic-")) &&
          isStrictLoopbackUrl(m.baseUrl)
      )
  const categoryOf = (m: AvailableModelOption): string => {
    if (
      m.status !== "cloud" &&
      m.status !== "login-required" &&
      (m.provider === "psionic" ||
        m.provider === "local" ||
        m.provider.startsWith("psionic-")) &&
      isStrictLoopbackUrl(m.baseUrl)
    ) {
      return "Local"
    }
    if (m.provider === "openagents" || m.status === "cloud" || m.status === "login-required") {
      return "OpenAgents Cloud"
    }
    return m.provider || "Custom"
  }
  const items: Array<InteractivePickerItem<AvailableModelOption>> = visibleModels.map((m) => {
    const isActive =
      options.activeModel !== undefined &&
      options.activeModel.id === m.id &&
      options.activeModel.baseUrl === m.baseUrl
    const statusLabel =
      m.status === "local-installed"
        ? "auto-boot"
        : m.status === "not-installed"
          ? "download"
          : m.status === "login-required"
            ? "login required"
            : m.status === "live"
              ? "live"
              : m.status === "cloud"
                ? "cloud"
                : m.provider
    const displayName = formatModelDisplayName({ model: m.id, provider: m.provider })
    const category = categoryOf(m)
    const previewLines = [
      `Model ID:  ${m.id}`,
      `Provider:  ${m.provider} (${m.protocol})`,
      `Endpoint:  ${m.baseUrl}`,
      `Status:    ${statusLabel}`,
      ...(m.aliases && m.aliases.length > 0 ? [`Aliases:   ${m.aliases.join(", ")}`] : [])
    ]
    return {
      id: `${m.provider}::${m.baseUrl}::${m.id}`,
      title: displayName,
      subtitle: m.id !== displayName ? m.id : m.provider,
      category,
      badge: isActive
        ? "active"
        : m.status === "local-installed"
          ? "auto-boot"
          : m.status === "not-installed"
            ? "download"
            : m.status === "login-required"
              ? "login required"
              : m.status === "live"
                ? "live"
                : m.provider,
      active: isActive,
      previewLines,
      searchText: `${m.id} ${m.label} ${displayName} ${m.provider} ${category} ${m.status} ${(m.aliases ?? []).join(" ")}`,
      payload: m
    }
  })
  const initialEffort =
    options.effortLevel ?? mapReasoningProfileToEffortLevel(options.reasoningEffort)
  return createInteractivePickerState({
    kind: "model",
    title: "Select model",
    items,
    searchQuery: options.searchQuery,
    showPreview: false,
    effortLevel: initialEffort,
    allowMidStream: true,
    footerHint: "↑/↓ select · ←/→ effort · enter confirm · type to filter · esc"
  })
}

export interface ModelPickerModalResult {
  readonly cancelled: boolean
  readonly selectedModel?: AvailableModelOption | undefined
  readonly effortLevel: ModelEffortLevel
  readonly reasoningEffort: ReasoningEffortProfile
  readonly effortChanged: boolean
}

export interface CreateModelPickerModalOptions {
  readonly models: ReadonlyArray<AvailableModelOption>
  readonly activeModel?: { readonly id: string; readonly baseUrl: string } | undefined
  readonly effortLevel?: ModelEffortLevel | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly searchQuery?: string | undefined
  readonly visibleCount?: number | undefined
  readonly isStreaming?: boolean | undefined
  readonly onEffortChange?: ((effort: ModelEffortLevel, profile: ReasoningEffortProfile) => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: ModelPickerModalResult) => void) | undefined
}

/**
 * Mid-stream-safe `/model` modal controller supporting live inline `←`/`→` effort
 * slider adjustments without blocking or aborting an active streaming turn.
 */
export class ModelPickerModalController {
  private state: InteractivePickerState<AvailableModelOption>
  private readonly initialEffort: ModelEffortLevel
  private visibleCount: number
  private readonly isStreaming: boolean
  private readonly onEffortChange?:
    | ((effort: ModelEffortLevel, profile: ReasoningEffortProfile) => void)
    | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((result: ModelPickerModalResult) => void) | undefined

  constructor(options: CreateModelPickerModalOptions) {
    this.state = createModelPickerState({
      models: options.models,
      activeModel: options.activeModel,
      searchQuery: options.searchQuery,
      effortLevel: options.effortLevel,
      reasoningEffort: options.reasoningEffort
    })
    this.initialEffort = this.state.effortLevel ?? "medium"
    this.visibleCount = Math.max(2, options.visibleCount ?? 8)
    this.isStreaming = Boolean(options.isStreaming)
    this.onEffortChange = options.onEffortChange
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): InteractivePickerState<AvailableModelOption> {
    return this.state
  }

  getEffortLevel(): ModelEffortLevel {
    return this.state.effortLevel ?? "medium"
  }

  canRunMidStream(): boolean {
    return this.state.allowMidStream !== false
  }

  isActiveMidStream(): boolean {
    return this.isStreaming
  }

  setVisibleCount(count: number): void {
    this.visibleCount = Math.max(2, count)
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ModelPickerModalResult> {
    const reduced = reduceInteractivePickerKey(this.state, key, this.visibleCount)
    this.state = reduced.state
    const currentEffort = this.getEffortLevel()

    if (reduced.action.type === "effort-changed") {
      this.onEffortChange?.(
        reduced.action.effort,
        mapEffortLevelToReasoningProfile(reduced.action.effort)
      )
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (reduced.action.type === "select") {
      const result: ModelPickerModalResult = {
        cancelled: false,
        selectedModel: reduced.action.item.payload,
        effortLevel: currentEffort,
        reasoningEffort: mapEffortLevelToReasoningProfile(currentEffort),
        effortChanged: currentEffort !== this.initialEffort
      }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    if (reduced.action.type === "cancel") {
      const result: ModelPickerModalResult = {
        cancelled: true,
        effortLevel: currentEffort,
        reasoningEffort: mapEffortLevelToReasoningProfile(currentEffort),
        effortChanged: currentEffort !== this.initialEffort
      }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    this.onChange?.()
    return { handled: true, redraw: true }
  }
}

export function createModelPickerModalDescriptor(
  options: CreateModelPickerModalOptions
): {
  readonly controller: ModelPickerModalController
  readonly descriptor: ModalOverlayDescriptor<
    InteractivePickerState<AvailableModelOption>,
    ModelPickerModalResult
  >
} {
  const controller = new ModelPickerModalController(options)
  const descriptor: ModalOverlayDescriptor<
    InteractivePickerState<AvailableModelOption>,
    ModelPickerModalResult
  > = {
    id: "model-picker-modal",
    kind: "model-picker",
    title: options.isStreaming ? "Select Model & Effort (active turn continues)" : "Select Model & Effort",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (_cols, rows) => {
      controller.setVisibleCount(computePickerVisibleCount(Math.max(8, rows - 6), false, true))
    }
  }
  return { controller, descriptor }
}

export interface ThemePickerPayload {
  readonly name: ThemePreferenceName
}

export function createThemePickerState(options: {
  readonly activeTheme: ThemePreferenceName
  readonly osScheme?: "dark" | "light" | undefined
}): InteractivePickerState<ThemePickerPayload> {
  const detected = options.osScheme ?? detectOsColorScheme()
  const entries: ReadonlyArray<{
    readonly name: ThemePreferenceName
    readonly title: string
    readonly subtitle: string
    readonly preview: ReadonlyArray<string>
  }> = [
    {
      name: "dark",
      title: "Psionic Dark",
      subtitle: "Pure #000000 ground with Psionic Blue accents",
      preview: [
        "Preset:    dark",
        "Ground:    #000000 · Accent: #60a5fa",
        "Hierarchy: 5-tier intensity for OLED & dark terminals"
      ]
    },
    {
      name: "light",
      title: "Light",
      subtitle: "High-contrast #fafafa ground for bright environments",
      preview: [
        "Preset:    light",
        "Ground:    #fafafa · Accent: #2563eb",
        "Hierarchy: Crisp dark ink on soft paper surface"
      ]
    },
    {
      name: "none",
      title: "Monochrome (No Color)",
      subtitle: "Grayscale palette honoring NO_COLOR / minimal terminals",
      preview: [
        "Preset:    none",
        "Ground:    #000000 · Accent: #ffffff",
        "Hierarchy: Pure luminance contrast without chromatic accents"
      ]
    },
    {
      name: "auto",
      title: `Auto (OS: ${detected})`,
      subtitle: `Follows operating system appearance (currently ${detected})`,
      preview: [
        "Preset:    auto",
        `Detected:  ${detected} (via OS appearance / COLORFGBG)`,
        "Behavior:  Automatically selects Psionic Dark or Light on launch"
      ]
    }
  ]

  const items: Array<InteractivePickerItem<ThemePickerPayload>> = entries.map((e) => ({
    id: e.name,
    title: e.title,
    subtitle: e.subtitle,
    badge: options.activeTheme === e.name ? "active" : e.name,
    active: options.activeTheme === e.name,
    previewLines: e.preview,
    searchText: `${e.name} ${e.title} ${e.subtitle}`,
    payload: { name: e.name }
  }))

  return createInteractivePickerState({
    kind: "theme",
    title: "Select Theme",
    items,
    initialSelectedId: options.activeTheme,
    footerHint: "↑/↓ preview · Enter apply theme · Esc cancel"
  })
}

export type ConfigSettingKey =
  | "theme"
  | "screenMode"
  | "executionMode"
  | "permissionMode"
  | "reasoningEffort"
  | "showThinking"

export interface ConfigSnapshot {
  readonly theme: ThemePreferenceName
  readonly screenMode: ScreenModePreference
  readonly executionMode: ExecutionMode
  readonly permissionMode: AgentPermissionMode
  readonly reasoningEffort: ReasoningEffortProfile
  readonly showThinking: boolean
}

export interface ConfigItemPayload {
  readonly key: ConfigSettingKey
  readonly currentValue: string
  readonly nextValue: string
}

const THEME_CYCLE: ReadonlyArray<ThemePreferenceName> = ["dark", "light", "none", "auto"]
const MODE_CYCLE: ReadonlyArray<ExecutionMode> = ["auto", "cloud", "local"]
const PERM_CYCLE: ReadonlyArray<AgentPermissionMode> = [
  "auto",
  "ask",
  "manual",
  "acceptEdits"
]
const EFFORT_CYCLE: ReadonlyArray<ReasoningEffortProfile> = [
  "auto",
  "off",
  "low",
  "medium",
  "high",
  "xhigh"
]

function cycleNext<T extends string>(list: ReadonlyArray<T>, current: T): T {
  const idx = list.indexOf(current)
  return list[(idx + 1 + list.length) % list.length]!
}

export function createConfigPickerState(
  snapshot: ConfigSnapshot,
  selectedKey?: ConfigSettingKey
): InteractivePickerState<ConfigItemPayload> {
  const nextTheme = cycleNext(THEME_CYCLE, snapshot.theme)
  const nextScreenMode: ScreenModePreference =
    snapshot.screenMode === "alternate-screen" ? "inline" : "alternate-screen"
  const nextExecMode = cycleNext(MODE_CYCLE, snapshot.executionMode)
  const nextPerm = cycleNext(PERM_CYCLE, snapshot.permissionMode)
  const nextEffort = cycleNext(EFFORT_CYCLE, snapshot.reasoningEffort)
  const nextThinking = snapshot.showThinking ? "off" : "on"

  const rows: ReadonlyArray<{
    readonly key: ConfigSettingKey
    readonly title: string
    readonly currentValue: string
    readonly nextValue: string
    readonly desc: string
  }> = [
    {
      key: "theme",
      title: "Theme",
      currentValue: snapshot.theme,
      nextValue: nextTheme,
      desc: "Switch TUI palette between dark, light, none (mono), and OS auto-detect."
    },
    {
      key: "screenMode",
      title: "Screen Mode",
      currentValue: snapshot.screenMode,
      nextValue: nextScreenMode,
      desc: "Terminal screen buffer mode (alternate-screen fullscreen vs inline; applies on next launch)."
    },
    ...(cloudCapabilities.cloudEnabled
      ? [
          {
            key: "executionMode" as const,
            title: "Execution Mode",
            currentValue: snapshot.executionMode,
            nextValue: nextExecMode,
            desc: "Model routing preference across OpenAgents Cloud and Local Metal endpoints."
          }
        ]
      : []),
    {
      key: "permissionMode",
      title: "Permission Mode",
      currentValue: snapshot.permissionMode,
      nextValue: nextPerm,
      desc: "Tool execution approval policy (/bypass toggles bypassPermissions)."
    },
    {
      key: "reasoningEffort",
      title: "Reasoning Effort",
      currentValue: snapshot.reasoningEffort,
      nextValue: nextEffort,
      desc: cloudCapabilities.cloudEnabled
        ? "Thinking token budget for cloud and local reasoning models."
        : "Thinking token budget for local Psionic reasoning models."
    },
    {
      key: "showThinking",
      title: "Thinking Traces",
      currentValue: snapshot.showThinking ? "on" : "off",
      nextValue: nextThinking,
      desc: "Expand or collapse model thinking blocks in the transcript (Ctrl+O)."
    }
  ]

  const items: Array<InteractivePickerItem<ConfigItemPayload>> = rows.map((row) => ({
    id: row.key,
    title: `${row.title}: ${row.currentValue}`,
    subtitle: row.desc,
    badge: `→ ${row.nextValue}`,
    previewLines: [
      `Setting:  ${row.key}`,
      `Current:  ${row.currentValue}`,
      `Next:     ${row.nextValue} (press Enter or Space to toggle)`,
      row.desc
    ],
    searchText: `${row.key} ${row.title} ${row.currentValue} ${row.desc}`,
    payload: {
      key: row.key,
      currentValue: row.currentValue,
      nextValue: row.nextValue
    }
  }))

  return createInteractivePickerState({
    kind: "config",
    title: "Psionic Code Settings",
    items,
    initialSelectedId: selectedKey,
    footerHint: "↑/↓ move · Enter/Space toggle setting · Type to filter · Esc close"
  })
}

export interface McpPickerPayload {
  readonly serverName: string
  readonly status: McpServerState["status"]
  readonly transport: string
  readonly toolCount: number
  readonly disabled: boolean
}

export function createMcpPickerState(
  servers: ReadonlyArray<McpServerState>,
  selectedServerName?: string
): InteractivePickerState<McpPickerPayload> {
  const items: Array<InteractivePickerItem<McpPickerPayload>> = servers.map((srv) => {
    const transport = srv.spec.transport ?? "stdio"
    const target = srv.spec.url ?? [srv.spec.command, ...(srv.spec.args ?? [])].filter(Boolean).join(" ")
    const toolNames = srv.tools.slice(0, 6).map((tool) => tool.name)
    const moreTools = srv.tools.length > 6 ? ` +${srv.tools.length - 6} more` : ""
    const previewLines = [
      `Server:     ${srv.spec.name}`,
      `Status:     ${srv.status}${srv.spec.disabled ? " (disabled)" : ""}`,
      `Transport:  ${transport} · ${target || "(configured)"}`,
      `Tools (${srv.tools.length}):  ${toolNames.length > 0 ? `${toolNames.join(", ")}${moreTools}` : "none loaded"}`,
      ...(srv.error ? [`Last error: ${srv.error}`] : [])
    ]
    return {
      id: srv.spec.name,
      title: srv.spec.name,
      subtitle: `${transport} · ${srv.tools.length} tool${srv.tools.length === 1 ? "" : "s"}${srv.error ? ` · ${srv.error.slice(0, 48)}` : ""}`,
      badge: srv.status,
      active: srv.status === "connected",
      previewLines,
      searchText: `${srv.spec.name} ${srv.status} ${transport} ${toolNames.join(" ")}`,
      payload: {
        serverName: srv.spec.name,
        status: srv.status,
        transport,
        toolCount: srv.tools.length,
        disabled: Boolean(srv.spec.disabled)
      }
    }
  })

  return createInteractivePickerState({
    kind: "mcp",
    title: "MCP Servers",
    items,
    initialSelectedId: selectedServerName,
    footerHint: "↑/↓ move · Enter toggle · ^K connect · ^D disconnect · ^R refresh · Esc close"
  })
}

// ============================================================================
// OpenTUI Overlay Renderer (shared across /model, /theme, /config, /mcp)
// ============================================================================

function clearBoxChildren(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

function truncateCols(text: string, maxCols: number): string {
  const normalized = text.replace(/\s+/g, " ").trim()
  if (maxCols <= 0) return ""
  if (normalized.length <= maxCols) return normalized
  if (maxCols === 1) return "…"
  return `${normalized.slice(0, maxCols - 1)}…`
}

export interface RenderInteractivePickerOptions<T> {
  readonly state: InteractivePickerState<T>
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly onSelectItem: (item: InteractivePickerItem<T>) => void
  readonly onFocusIndex?: ((index: number) => void) | undefined
}

export function renderInteractivePicker<T>(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderInteractivePickerOptions<T>
): void {
  clearBoxChildren(container)
  const { state, viewportWidth, viewportHeight } = options
  const filtered = filterInteractivePickerItems(state.items, state.searchQuery)
  const isCompactModelPicker = state.kind === "model"
  const showPreview = state.showPreview && !isCompactModelPicker && viewportHeight >= 18
  const visibleCount = computePickerVisibleCount(viewportHeight, showPreview, isCompactModelPicker)
  const win = computeResumeWindow(
    filtered.length,
    state.selectedIndex,
    state.scrollOffset,
    visibleCount
  )
  const contentWidth = Math.max(24, viewportWidth - 2)
  const hasQuery = state.searchQuery.length > 0

  // 1. Top hairline divider
  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  // 2. OpenCode-style single-row header with inline search-in-title (`1` row total)
  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    height: 1,
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: 1,
    paddingRight: 1
  })
  const countLabel =
    filtered.length > 0 ? ` (${win.selectedIndex + 1}/${filtered.length})` : " (0)"
  const leftHeader = hasQuery
    ? t`${fg(theme.text.accent)("/ ")}${fg(theme.text.primary)(state.searchQuery)}${fg(theme.text.accent)("▏")}${fg(theme.text.muted)(countLabel)}`
    : t`${bold(fg(theme.text.primary)(state.title))}${fg(theme.text.muted)(`${countLabel}  ·  type to search`)}`
  headerRow.add(
    new TextRenderable(renderer, {
      content: leftHeader,
      flexGrow: 1,
      height: 1,
      truncate: true
    })
  )
  headerRow.add(
    new TextRenderable(renderer, {
      content: "esc",
      fg: theme.text.muted,
      flexShrink: 0,
      height: 1
    })
  )
  container.add(headerRow)

  // 2b. Compact 1-line Effort Slider for `/model` picker
  if (state.kind === "model" && state.effortLevel !== undefined) {
    const sliderRow = new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "row"
    })
    sliderRow.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.accent)(formatEffortSliderBar(state.effortLevel))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(sliderRow)
  }

  // 3. Scrollable item list (guaranteed minimum height, overflow clipped, zero row overlap)
  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    minHeight: 3,
    overflow: "hidden",
    flexDirection: "column",
    marginTop: viewportHeight >= 16 ? 1 : 0
  })

  if (filtered.length === 0) {
    const emptyMsg = hasQuery
      ? `No results for "${state.searchQuery}". Press Esc to clear.`
      : state.kind === "mcp"
        ? "No MCP servers discovered. Add `.mcp.json` or `~/.openagents/psionic-code/mcp.json` and press ^R."
        : "No items available."
    listBox.add(
      new TextRenderable(renderer, {
        content: `  ${emptyMsg}`,
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  } else if (isCompactModelPicker) {
    // OpenCode-style single-line model rows with optional category headers
    const endIdx = Math.min(filtered.length, win.scrollOffset + visibleCount)
    const slice = filtered.slice(win.scrollOffset, endIdx)
    const uniqueCats = new Set(slice.map((it) => it.category ?? "").filter(Boolean))
    // Only render category headers when not filtering AND enough rows remain for all visible items
    const canShowHeaders =
      !hasQuery &&
      uniqueCats.size > 0 &&
      slice.length + uniqueCats.size <= Math.max(slice.length, viewportHeight - 5)

    let lastCategory: string | undefined
    for (let i = win.scrollOffset; i < endIdx; i += 1) {
      const item = filtered[i]
      if (!item) continue
      const cat = item.category
      if (canShowHeaders && cat && cat !== lastCategory) {
        lastCategory = cat
        listBox.add(
          new TextRenderable(renderer, {
            content: t`${bold(fg(theme.text.muted)(`  ${cat}`))}`,
            width: "100%",
            height: 1,
            flexShrink: 0,
            truncate: true
          })
        )
      }

      const isSelected = i === win.selectedIndex
      const bar = isSelected ? "┃" : " "
      const activeDot = item.active ? "● " : "  "
      const rightTag = item.badge ?? ""
      const rightCols = rightTag.length > 0 ? rightTag.length + 2 : 0
      const inlineMeta =
        item.subtitle && item.subtitle !== item.title ? item.subtitle : ""
      const leftBudget = Math.max(14, contentWidth - 4 - rightCols)
      const titleText = truncateCols(item.title, leftBudget)
      const remainingForMeta = Math.max(0, leftBudget - titleText.length - 2)
      const metaText =
        remainingForMeta >= 4 && inlineMeta.length > 0
          ? truncateCols(inlineMeta, remainingForMeta)
          : ""

      const row = new BoxRenderable(renderer, {
        width: "100%",
        height: 1,
        flexShrink: 0,
        overflow: "hidden",
        flexDirection: "row",
        justifyContent: "space-between",
        paddingRight: 1,
        ...(isSelected ? { backgroundColor: theme.surface.userMessage } : {}),
        onMouseDown: () => {
          options.onFocusIndex?.(i)
          options.onSelectItem(item)
        }
      })

      const badgeColor =
        item.badge === "active" || item.badge === "live" || item.badge === "connected"
          ? theme.feedback.success
          : item.badge === "error"
            ? theme.feedback.error
            : isSelected
              ? theme.text.secondary
              : theme.text.muted

      const leftContent = metaText.length > 0
        ? t`${fg(isSelected ? theme.text.accent : theme.text.muted)(bar)}${fg(item.active ? theme.feedback.success : theme.text.muted)(activeDot)}${isSelected ? bold(fg(theme.text.primary)(titleText)) : fg(theme.text.primary)(titleText)}  ${fg(theme.text.muted)(metaText)}`
        : t`${fg(isSelected ? theme.text.accent : theme.text.muted)(bar)}${fg(item.active ? theme.feedback.success : theme.text.muted)(activeDot)}${isSelected ? bold(fg(theme.text.primary)(titleText)) : fg(theme.text.primary)(titleText)}`
      row.add(
        new TextRenderable(renderer, {
          content: leftContent,
          flexGrow: 1,
          height: 1,
          truncate: true
        })
      )
      if (rightTag.length > 0) {
        row.add(
          new TextRenderable(renderer, {
            content: t`${fg(badgeColor)(rightTag)}`,
            flexShrink: 0,
            height: 1
          })
        )
      }
      listBox.add(row)
    }
  } else {
    // 2-line rows for non-model pickers (/theme, /mcp) with strict height: 2 + flexShrink: 0 so lines never overlap
    const endIdx = Math.min(filtered.length, win.scrollOffset + visibleCount)
    for (let i = win.scrollOffset; i < endIdx; i += 1) {
      const item = filtered[i]
      if (!item) continue
      const isSelected = i === win.selectedIndex
      const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : item.active ? "* " : "  "
      const badgePart = item.badge ? ` [${item.badge}]` : ""
      const titleBudget = Math.max(12, contentWidth - prefix.length - badgePart.length - 1)
      const displayTitle = truncateCols(item.title, titleBudget)
      const displaySubtitle = truncateCols(item.subtitle, Math.max(12, contentWidth - 4))

      const row = new BoxRenderable(renderer, {
        width: "100%",
        height: 2,
        flexShrink: 0,
        overflow: "hidden",
        flexDirection: "column",
        ...(isSelected ? { backgroundColor: theme.surface.userMessage } : {}),
        onMouseDown: () => {
          options.onFocusIndex?.(i)
          options.onSelectItem(item)
        }
      })

      const prefixColor = isSelected
        ? theme.text.accent
        : item.active
          ? theme.feedback.success
          : theme.text.muted
      const titleNode = isSelected
        ? bold(fg(theme.text.primary)(displayTitle))
        : fg(theme.text.secondary)(displayTitle)
      const badgeColor =
        item.badge === "connected" || item.badge === "active"
          ? theme.feedback.success
          : item.badge === "error"
            ? theme.feedback.error
            : theme.text.muted

      row.add(
        new TextRenderable(renderer, {
          content: t`${fg(prefixColor)(prefix)}${titleNode}${fg(badgeColor)(badgePart)}`,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
      row.add(
        new TextRenderable(renderer, {
          content: `    ${displaySubtitle}`,
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
      listBox.add(row)
    }
  }
  container.add(listBox)

  // 4. Optional detail preview pane (strictly skipped for compact model picker & short viewports)
  const focused = filtered[win.selectedIndex]
  if (showPreview && focused && focused.previewLines.length > 0) {
    const previewBox = new BoxRenderable(renderer, {
      width: "100%",
      flexShrink: 0,
      flexDirection: "column",
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingTop: 1,
      paddingLeft: 2,
      paddingRight: 1
    })
    for (const line of focused.previewLines.slice(0, 4)) {
      previewBox.add(
        new TextRenderable(renderer, {
          content: truncateCols(line, Math.max(16, contentWidth - 3)),
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
    }
    container.add(previewBox)
  }

  // 5. Compact 1-line footer hints
  container.add(
    new TextRenderable(renderer, {
      content: `  ${state.footerHint}`,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )
}

// ============================================================================
// Interactive Transcript Search (`Ctrl+Shift+F` / `/find`)
// ============================================================================

export interface TranscriptSearchMatch {
  readonly messageIndex: number
  readonly turnNumber: number
  readonly role: ChatMessage["role"]
  readonly lineNumber: number
  readonly lineText: string
  readonly matchStart: number
  readonly matchEnd: number
}

export interface HighlightSegment {
  readonly text: string
  readonly matched: boolean
}

export function highlightTranscriptMatch(
  lineText: string,
  query: string
): ReadonlyArray<HighlightSegment> {
  const needle = query.trim()
  if (needle.length === 0) {
    return [{ text: lineText, matched: false }]
  }
  const lowerLine = lineText.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const segments: Array<HighlightSegment> = []
  let cursor = 0
  while (cursor < lineText.length) {
    const idx = lowerLine.indexOf(lowerNeedle, cursor)
    if (idx < 0) {
      segments.push({ text: lineText.slice(cursor), matched: false })
      break
    }
    if (idx > cursor) {
      segments.push({ text: lineText.slice(cursor, idx), matched: false })
    }
    segments.push({ text: lineText.slice(idx, idx + needle.length), matched: true })
    cursor = idx + needle.length
  }
  return segments.length > 0 ? segments : [{ text: lineText, matched: false }]
}

export interface TranscriptSearchState {
  readonly active: boolean
  readonly query: string
  readonly matches: ReadonlyArray<TranscriptSearchMatch>
  readonly activeIndex: number
  readonly currentMatch: TranscriptSearchMatch | undefined
}

export class TranscriptSearchController {
  private active = false
  private query = ""
  private messages: ReadonlyArray<ChatMessage> = []
  private matches: Array<TranscriptSearchMatch> = []
  private activeIndex = 0

  isActive(): boolean {
    return this.active
  }

  open(messages: ReadonlyArray<ChatMessage>, initialQuery: string = ""): TranscriptSearchState {
    this.active = true
    this.messages = messages
    this.query = initialQuery
    this.activeIndex = 0
    this.recompute()
    return this.getState()
  }

  updateMessages(messages: ReadonlyArray<ChatMessage>): TranscriptSearchState {
    this.messages = messages
    this.recompute()
    return this.getState()
  }

  setQuery(query: string): TranscriptSearchState {
    this.query = query
    this.activeIndex = 0
    this.recompute()
    return this.getState()
  }

  appendChar(ch: string): TranscriptSearchState {
    return this.setQuery(this.query + ch)
  }

  backspace(): TranscriptSearchState {
    if (this.query.length === 0) return this.getState()
    return this.setQuery(this.query.slice(0, -1))
  }

  next(): TranscriptSearchState {
    if (this.matches.length === 0) return this.getState()
    this.activeIndex = (this.activeIndex + 1) % this.matches.length
    return this.getState()
  }

  prev(): TranscriptSearchState {
    if (this.matches.length === 0) return this.getState()
    this.activeIndex = (this.activeIndex - 1 + this.matches.length) % this.matches.length
    return this.getState()
  }

  close(): TranscriptSearchState {
    this.active = false
    this.query = ""
    this.matches = []
    this.activeIndex = 0
    return this.getState()
  }

  getState(): TranscriptSearchState {
    return {
      active: this.active,
      query: this.query,
      matches: this.matches,
      activeIndex: this.activeIndex,
      currentMatch: this.matches[this.activeIndex]
    }
  }

  formatMatchCounter(): string {
    if (this.query.trim().length === 0) return "type to search"
    if (this.matches.length === 0) return "0 matches"
    return `${this.activeIndex + 1}/${this.matches.length} matches`
  }

  handleKey(key: PickerKeyInput): {
    readonly state: TranscriptSearchState
    readonly action: "none" | "close" | "navigate"
  } {
    if (key.name === "escape" || (key.ctrl && key.name === "c")) {
      return { state: this.close(), action: "close" }
    }
    if (key.name === "return" || key.name === "kpenter") {
      return {
        state: key.shift ? this.prev() : this.next(),
        action: "navigate"
      }
    }
    if (key.name === "down" || (key.ctrl && key.name === "n")) {
      return { state: this.next(), action: "navigate" }
    }
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      return { state: this.prev(), action: "navigate" }
    }
    if (key.name === "backspace" || key.name === "delete") {
      return { state: this.backspace(), action: "none" }
    }
    if (key.ctrl && key.name === "u") {
      return { state: this.setQuery(""), action: "none" }
    }
    const ch = extractPickerPrintableChar(key)
    if (ch !== undefined) {
      return { state: this.appendChar(ch), action: "none" }
    }
    return { state: this.getState(), action: "none" }
  }

  private recompute(): void {
    const needle = this.query.trim().toLowerCase()
    if (needle.length === 0) {
      this.matches = []
      this.activeIndex = 0
      return
    }
    const found: Array<TranscriptSearchMatch> = []
    let turnNumber = 0
    for (let msgIdx = 0; msgIdx < this.messages.length; msgIdx += 1) {
      const msg = this.messages[msgIdx]!
      if (msg.role === "user") turnNumber += 1
      const lines = msg.content.split("\n")
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        const line = lines[lineIdx] ?? ""
        const idx = line.toLowerCase().indexOf(needle)
        if (idx >= 0) {
          found.push({
            messageIndex: msgIdx,
            turnNumber: Math.max(1, turnNumber),
            role: msg.role,
            lineNumber: lineIdx + 1,
            lineText: line,
            matchStart: idx,
            matchEnd: idx + needle.length
          })
        }
      }
    }
    this.matches = found
    if (this.activeIndex >= found.length) {
      this.activeIndex = 0
    }
  }
}

export function renderTranscriptSearchOverlay(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  controller: TranscriptSearchController,
  viewportWidth: number
): void {
  clearBoxChildren(container)
  const state = controller.getState()
  const contentWidth = Math.max(24, viewportWidth - 2)

  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Search Transcript"))} ${fg(theme.text.muted)(`(${controller.formatMatchCounter()})`)}`,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  const searchBox = new BoxRenderable(renderer, {
    width: "100%",
    height: 3,
    flexShrink: 0,
    marginTop: 1,
    border: true,
    borderStyle: "rounded",
    borderColor: state.query.length > 0 ? theme.text.accent : theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "row",
    alignItems: "center"
  })
  searchBox.add(
    new TextRenderable(renderer, {
      content:
        state.query.length > 0
          ? t`${fg(theme.text.accent)("/ ")}${fg(theme.text.primary)(state.query)}${fg(theme.text.accent)("▏")}`
          : t`${fg(theme.text.muted)("/ Type text to search transcript…")}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(searchBox)

  const resultsBox = new ScrollBoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    scrollY: true,
    flexDirection: "column",
    marginTop: 1
  })

  if (state.query.trim().length === 0) {
    resultsBox.add(
      new TextRenderable(renderer, {
        content: "  Enter a search term to highlight matching transcript lines.",
        fg: theme.text.muted,
        width: "100%"
      })
    )
  } else if (state.matches.length === 0) {
    resultsBox.add(
      new TextRenderable(renderer, {
        content: `  No matches for "${state.query}".`,
        fg: theme.text.muted,
        width: "100%"
      })
    )
  } else {
    const start = Math.max(0, state.activeIndex - 6)
    const end = Math.min(state.matches.length, start + 14)
    for (let i = start; i < end; i += 1) {
      const m = state.matches[i]!
      const isSelected = i === state.activeIndex
      const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const tag = `#${m.turnNumber} [${m.role}] `
      const budget = Math.max(16, contentWidth - prefix.length - tag.length - 1)
      const snippet = truncateCols(m.lineText, budget)
      const segments = highlightTranscriptMatch(snippet, state.query)
      const renderedParts = segments.map((seg) =>
        seg.matched
          ? bold(fg(theme.feedback.warning)(seg.text))
          : fg(isSelected ? theme.text.primary : theme.text.secondary)(seg.text)
      )
      resultsBox.add(
        new TextRenderable(renderer, {
          content: new StyledText([
            fg(isSelected ? theme.text.accent : theme.text.muted)(prefix),
            fg(theme.text.muted)(tag),
            ...renderedParts
          ]),
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(resultsBox)

  container.add(
    new TextRenderable(renderer, {
      content: "  Enter/↓ next match · Shift+Enter/↑ prev match · ^U clear · Esc close",
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      marginTop: 1,
      truncate: true
    })
  )
}

// ============================================================================
// Footer Cache-Hit-Rate & Estimated USD Spend Readout
// ============================================================================

export interface FooterUsageMetricsInput {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
  readonly model?: string | undefined
  readonly provider?: string | undefined
}

interface ModelPricePerMillion {
  readonly inputUsd: number
  readonly cachedInputUsd: number
  readonly outputUsd: number
}

const LOCAL_PROVIDERS = new Set([
  "psionic",
  "psionic-pq4a",
  "psionic-nemochonk",
  "psionic-qwen4",
  "psionic-local",
  "local"
])

function resolveModelPricingPerMillion(
  model?: string,
  provider?: string
): ModelPricePerMillion | undefined {
  if (!cloudCapabilities.cloudEnabled) {
    return undefined
  }
  const prov = (provider ?? "").trim().toLowerCase()
  const mod = (model ?? "").trim().toLowerCase()
  if (LOCAL_PROVIDERS.has(prov) || prov.startsWith("psionic-") || mod.startsWith("local/")) {
    return undefined
  }
  if (mod.includes("neon")) {
    return { inputUsd: 1.25, cachedInputUsd: 0.31, outputUsd: 5.0 }
  }
  if (mod.includes("carbon")) {
    return { inputUsd: 2.5, cachedInputUsd: 0.625, outputUsd: 10.0 }
  }
  if (mod.includes("deepseek")) {
    return { inputUsd: 0.55, cachedInputUsd: 0.14, outputUsd: 2.19 }
  }
  if (mod.includes("opus")) {
    return { inputUsd: 15.0, cachedInputUsd: 1.5, outputUsd: 75.0 }
  }
  if (mod.includes("sonnet")) {
    return { inputUsd: 3.0, cachedInputUsd: 0.3, outputUsd: 15.0 }
  }
  if (mod.includes("haiku")) {
    return { inputUsd: 0.8, cachedInputUsd: 0.08, outputUsd: 4.0 }
  }
  if (mod.includes("gpt-5") || mod.includes("o3") || mod.includes("o4")) {
    return { inputUsd: 2.5, cachedInputUsd: 0.625, outputUsd: 10.0 }
  }
  // Conservative default cloud pricing
  return { inputUsd: 1.5, cachedInputUsd: 0.375, outputUsd: 6.0 }
}

export function computeCacheHitRate(
  inputTokens: number,
  cachedInputTokens: number = 0
): number | undefined {
  if (inputTokens <= 0 || cachedInputTokens <= 0) return undefined
  return Math.max(0, Math.min(1, cachedInputTokens / inputTokens))
}

export function estimateSessionUsdSpend(input: FooterUsageMetricsInput): number | undefined {
  const pricing = resolveModelPricingPerMillion(input.model, input.provider)
  if (!pricing) return undefined
  const totalIn = Math.max(0, input.inputTokens)
  const cachedIn = Math.max(0, Math.min(totalIn, input.cachedInputTokens ?? 0))
  const uncachedIn = Math.max(0, totalIn - cachedIn)
  const totalOut = Math.max(0, input.outputTokens)
  if (totalIn === 0 && totalOut === 0) return 0
  return (
    (uncachedIn * pricing.inputUsd +
      cachedIn * pricing.cachedInputUsd +
      totalOut * pricing.outputUsd) /
    1_000_000
  )
}

export function formatEstimatedUsd(usd: number): string {
  if (usd <= 0) return "$0.00"
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}

export function formatFooterUsageMetrics(input: FooterUsageMetricsInput): string | undefined {
  const parts: Array<string> = []
  const cacheRate = computeCacheHitRate(input.inputTokens, input.cachedInputTokens ?? 0)
  if (cacheRate !== undefined) {
    parts.push(`cache ${Math.round(cacheRate * 100)}%`)
  }
  const usd = estimateSessionUsdSpend(input)
  if (usd !== undefined && (input.inputTokens > 0 || input.outputTokens > 0)) {
    parts.push(`~${formatEstimatedUsd(usd)}`)
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}


// ============================================================================
// Unified 3-Tab /config Modal (`Status | Config | Usage`) with Revert-on-Esc
// ============================================================================

export type ConfigModalTabId = "status" | "config" | "usage"

export type ConfigModalScope =
  | "session"
  | "localSettings"
  | "projectSettings"
  | "userSettings"

export const CONFIG_MODAL_SCOPES: ReadonlyArray<ConfigModalScope> = [
  "session",
  "localSettings",
  "projectSettings",
  "userSettings"
]

export type ConfigModalSettingId =
  | "theme"
  | "tuiScreenMode"
  | "permissionMode"
  | "reasoningEffort"
  | "verboseTranscript"
  | "showThinking"
  | "autoCompact"
  | "autoCompactThresholdPct"
  | "copyOnSelect"
  | "mouseCapture"
  | "osc8Hyperlinks"
  | "desktopNotifications"
  | "notificationChannel"
  | "tabProgressBar"
  | "dynamicWindowTitle"
  | "reduceMotion"
  | "showTokenSpeed"
  | "collapsedReadGroups"
  | "swarmSeeding"
  | "diffContextLines"
  | "defaultSubagentModel"
  | "statusLineCommand"

export type ConfigModalSettingValue = string | number | boolean

export interface ConfigModalValues {
  readonly theme: ThemePreferenceName
  readonly tuiScreenMode: "fullscreen" | "classic"
  readonly permissionMode: AgentPermissionMode
  readonly reasoningEffort: ReasoningEffortProfile
  readonly verboseTranscript: boolean
  readonly showThinking: boolean
  readonly autoCompact: boolean
  readonly autoCompactThresholdPct: number
  readonly copyOnSelect: boolean
  readonly mouseCapture: boolean
  readonly osc8Hyperlinks: boolean
  readonly desktopNotifications: boolean
  readonly notificationChannel:
    | "auto"
    | "iterm2"
    | "kitty"
    | "ghostty"
    | "terminal_bell"
    | "disabled"
  readonly tabProgressBar: boolean
  readonly dynamicWindowTitle: boolean
  readonly reduceMotion: boolean
  readonly showTokenSpeed: boolean
  readonly collapsedReadGroups: boolean
  readonly swarmSeeding: boolean
  readonly diffContextLines: number
  readonly defaultSubagentModel: string
  readonly statusLineCommand: string
}

export const DEFAULT_CONFIG_MODAL_VALUES: ConfigModalValues = {
  theme: "dark",
  tuiScreenMode: "fullscreen",
  permissionMode: "auto",
  reasoningEffort: "auto",
  verboseTranscript: false,
  showThinking: true,
  autoCompact: true,
  autoCompactThresholdPct: 80,
  copyOnSelect: true,
  mouseCapture: true,
  osc8Hyperlinks: true,
  desktopNotifications: true,
  notificationChannel: "auto",
  tabProgressBar: true,
  dynamicWindowTitle: true,
  reduceMotion: false,
  showTokenSpeed: true,
  collapsedReadGroups: true,
  swarmSeeding: false,
  diffContextLines: 3,
  defaultSubagentModel: "inherit",
  statusLineCommand: ""
}

export type ConfigSettingControlKind = "boolean" | "enum" | "number" | "string"

export interface ConfigSettingDescriptor {
  readonly id: ConfigModalSettingId
  readonly label: string
  readonly category: "Appearance" | "Model & Reasoning" | "Editing & Safety" | "Terminal & HUD" | "Advanced"
  readonly kind: ConfigSettingControlKind
  readonly description: string
  readonly enumValues?: ReadonlyArray<string> | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
  readonly placeholder?: string | undefined
}

export const CONFIG_MODAL_SETTINGS: ReadonlyArray<ConfigSettingDescriptor> = [
  {
    id: "theme",
    label: "Theme",
    category: "Appearance",
    kind: "enum",
    enumValues: [
      "dark",
      "light",
      "dark-daltonized",
      "light-daltonized",
      "dark-ansi",
      "light-ansi",
      "none",
      "auto"
    ],
    description: "Terminal color palette preset or auto-detect from terminal background."
  },
  {
    id: "tuiScreenMode",
    label: "Screen Mode",
    category: "Appearance",
    kind: "enum",
    enumValues: ["fullscreen", "classic"],
    description: "Alternate-screen fullscreen viewport vs classic scrollback footer."
  },
  {
    id: "reduceMotion",
    label: "Reduce Motion",
    category: "Appearance",
    kind: "boolean",
    description: "Disable spinner animations and pulsing indicators."
  },
  {
    id: "verboseTranscript",
    label: "Verbose Transcript",
    category: "Appearance",
    kind: "boolean",
    description: "Expand all thinking blocks, read bursts, and full tool outputs (Ctrl+O)."
  },
  {
    id: "showThinking",
    label: "Thinking Traces",
    category: "Appearance",
    kind: "boolean",
    description: "Render local model reasoning blocks inline in the transcript."
  },
  {
    id: "collapsedReadGroups",
    label: "Collapse Read Bursts",
    category: "Appearance",
    kind: "boolean",
    description: "Group consecutive read/glob/grep calls into a single expandable row."
  },
  {
    id: "diffContextLines",
    label: "Diff Context Lines",
    category: "Appearance",
    kind: "number",
    min: 0,
    max: 10,
    step: 1,
    description: "Number of unchanged surrounding context lines shown in Myers diffs."
  },
  {
    id: "reasoningEffort",
    label: "Reasoning Effort",
    category: "Model & Reasoning",
    kind: "enum",
    enumValues: ["auto", "off", "low", "medium", "high", "xhigh"],
    description: "Thinking budget for local Psionic reasoning models."
  },
  {
    id: "defaultSubagentModel",
    label: "Subagent Model",
    category: "Model & Reasoning",
    kind: "string",
    placeholder: "inherit or local/pq4a",
    description: "Default local Psionic model used when spawning background subagents."
  },
  {
    id: "autoCompact",
    label: "Auto-Compact",
    category: "Model & Reasoning",
    kind: "boolean",
    description: "Automatically compact older turns when approaching context window limit."
  },
  {
    id: "autoCompactThresholdPct",
    label: "Auto-Compact Threshold %",
    category: "Model & Reasoning",
    kind: "number",
    min: 50,
    max: 95,
    step: 5,
    description: "Context window percentage that triggers automatic compaction."
  },
  {
    id: "permissionMode",
    label: "Permission Mode",
    category: "Editing & Safety",
    kind: "enum",
    enumValues: [
      "auto",
      "ask",
      "manual",
      "acceptEdits",
      "dontAsk",
      "bypassPermissions"
    ],
    description: "Tool approval policy for file mutations and shell execution."
  },
  {
    id: "copyOnSelect",
    label: "Copy on Select",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Automatically copy alt-screen mouse text selection to clipboard."
  },
  {
    id: "mouseCapture",
    label: "Mouse Capture",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Enable terminal wheel scrolling and click-to-focus inside overlays."
  },
  {
    id: "osc8Hyperlinks",
    label: "OSC 8 Hyperlinks",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Render clickable file path and URL hyperlinks in supported terminals."
  },
  {
    id: "desktopNotifications",
    label: "Desktop Notifications",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Notify when blurred on approval requests or long turn completions."
  },
  {
    id: "notificationChannel",
    label: "Notification Channel",
    category: "Terminal & HUD",
    kind: "enum",
    enumValues: ["auto", "iterm2", "kitty", "ghostty", "terminal_bell", "disabled"],
    description: "Terminal notification protocol (OSC 9 / 99 / 777 / BEL)."
  },
  {
    id: "tabProgressBar",
    label: "Tab Progress Bar",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Emit OSC 9;4 native terminal tab progress indicators during turns."
  },
  {
    id: "dynamicWindowTitle",
    label: "Dynamic Tab Title",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Update OSC 0 terminal title with busy spinner, idle glyph, and approval alerts."
  },
  {
    id: "showTokenSpeed",
    label: "Show Token Speed",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Display live local decode tok/s and prompt cache hit rate in footer HUD."
  },
  {
    id: "statusLineCommand",
    label: "Status Line Command",
    category: "Advanced",
    kind: "string",
    placeholder: "e.g. ./scripts/status.sh",
    description: "Optional trust-gated shell command rendering a custom 1-row HUD line."
  },
  {
    id: "swarmSeeding",
    label: "Swarm Model Seeding",
    category: "Advanced",
    kind: "boolean",
    description: "Opt-in P2P seeding of installed local Psionic model packs."
  }
]

export interface ConfigModalStatusInfo {
  readonly version: string
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly endpoint: string
  readonly endpointHealthy?: boolean | undefined
  readonly gitBranch?: string | undefined
  readonly worktreeName?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly mcpConnectedCount?: number | undefined
  readonly mcpTotalCount?: number | undefined
  readonly activeSkillsCount?: number | undefined
  readonly workspaceTrusted?: boolean | undefined
}

export interface LocalModelUsageEntry {
  readonly model: string
  readonly provider?: string | undefined
  readonly turns: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly avgTokensPerSec?: number | undefined
}

export interface ConfigModalUsageInfo {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly reasoningTokens?: number | undefined
  readonly turns: number
  readonly toolCalls: number
  readonly subagentRuns?: number | undefined
  readonly sessionDurationMs: number
  readonly inferenceDurationMs?: number | undefined
  readonly avgTokensPerSec?: number | undefined
  readonly peakTokensPerSec?: number | undefined
  readonly contextUsedTokens?: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly models: ReadonlyArray<LocalModelUsageEntry>
}

export interface ConfigModalState {
  readonly activeTab: ConfigModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<ConfigModalTabId>>
  readonly scope: ConfigModalScope
  readonly initialValues: ConfigModalValues
  readonly draftValues: ConfigModalValues
  readonly settings: ReadonlyArray<ConfigSettingDescriptor>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly searchMode: boolean
  readonly searchQuery: string
  readonly editingSettingId?: ConfigModalSettingId | undefined
  readonly editBuffer: string
  readonly statusInfo: ConfigModalStatusInfo
  readonly usageInfo: ConfigModalUsageInfo
  readonly notice?: string | undefined
}

export interface ConfigModalResult {
  readonly applied: boolean
  readonly reverted: boolean
  readonly scope: ConfigModalScope
  readonly values: ConfigModalValues
  readonly changes: Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>>
}

export interface CreateConfigModalOptions {
  readonly initialTab?: ConfigModalTabId | undefined
  readonly scope?: ConfigModalScope | undefined
  readonly values?: Partial<ConfigModalValues> | undefined
  readonly statusInfo: ConfigModalStatusInfo
  readonly usageInfo: ConfigModalUsageInfo
  readonly maxVisibleRows?: number | undefined
  readonly onPreviewChange?:
    | ((key: ConfigModalSettingId, value: ConfigModalSettingValue, draft: ConfigModalValues) => void)
    | undefined
  readonly onRevert?: ((restored: ConfigModalValues) => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: ConfigModalResult) => void) | undefined
}

export function formatConfigDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function diffConfigModalValues(
  initial: ConfigModalValues,
  draft: ConfigModalValues
): Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>> {
  const changes: Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>> = {}
  for (const desc of CONFIG_MODAL_SETTINGS) {
    if (initial[desc.id] !== draft[desc.id]) {
      changes[desc.id] = draft[desc.id]
    }
  }
  return changes
}

export function filterConfigSettings(
  settings: ReadonlyArray<ConfigSettingDescriptor>,
  query: string
): ReadonlyArray<ConfigSettingDescriptor> {
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length === 0) return settings
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return settings.filter((s) => {
    const hay = `${s.id} ${s.label} ${s.category} ${s.description}`.toLowerCase()
    return tokens.every((tok) => hay.includes(tok))
  })
}

function buildConfigModalTabs(
  dirtyCount: number,
  usageInfo: ConfigModalUsageInfo
): ReadonlyArray<ModalTabSpec<ConfigModalTabId>> {
  const totalTokens = usageInfo.inputTokens + usageInfo.outputTokens
  return [
    { id: "status", label: "Status" },
    {
      id: "config",
      label: "Config",
      ...(dirtyCount > 0 ? { badge: `${dirtyCount}*` } : { badge: String(CONFIG_MODAL_SETTINGS.length) })
    },
    {
      id: "usage",
      label: "Usage",
      badge: totalTokens > 0 ? `${Math.round(totalTokens / 1000)}k tok` : "local"
    }
  ]
}

export function createConfigModalState(options: CreateConfigModalOptions): ConfigModalState {
  const merged: ConfigModalValues = {
    ...DEFAULT_CONFIG_MODAL_VALUES,
    ...(options.values ?? {})
  }
  return {
    activeTab: options.initialTab ?? "config",
    tabs: buildConfigModalTabs(0, options.usageInfo),
    scope: options.scope ?? "userSettings",
    initialValues: { ...merged },
    draftValues: { ...merged },
    settings: CONFIG_MODAL_SETTINGS,
    selectedIndex: 0,
    scrollOffset: 0,
    maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 12),
    searchMode: false,
    searchQuery: "",
    editingSettingId: undefined,
    editBuffer: "",
    statusInfo: options.statusInfo,
    usageInfo: options.usageInfo,
    notice: undefined
  }
}

function setConfigDraftValue<K extends ConfigModalSettingId>(
  draft: ConfigModalValues,
  key: K,
  value: ConfigModalValues[K]
): ConfigModalValues {
  return { ...draft, [key]: value }
}

const CONFIG_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "switch tab" },
  { key: "↑/↓", label: "move" },
  { key: "Space/Enter", label: "toggle/edit" },
  { key: "Ctrl+S", label: "save", emphasized: true },
  { key: "Esc", label: "revert & close" }
]

export class ConfigModalController {
  private state: ConfigModalState
  private readonly onPreviewChange?:
    | ((key: ConfigModalSettingId, value: ConfigModalSettingValue, draft: ConfigModalValues) => void)
    | undefined
  private readonly onRevert?: ((restored: ConfigModalValues) => void) | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((result: ConfigModalResult) => void) | undefined

  constructor(options: CreateConfigModalOptions) {
    this.state = createConfigModalState(options)
    this.onPreviewChange = options.onPreviewChange
    this.onRevert = options.onRevert
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): ConfigModalState {
    return this.state
  }

  getDirtyChanges(): Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>> {
    return diffConfigModalValues(this.state.initialValues, this.state.draftValues)
  }

  getFilteredSettings(): ReadonlyArray<ConfigSettingDescriptor> {
    return filterConfigSettings(this.state.settings, this.state.searchQuery)
  }

  getTabbedFrame(): TabbedModalFrame<ConfigModalTabId> {
    const dirtyCount = Object.keys(this.getDirtyChanges()).length
    return {
      title: "Psionic Code Settings",
      subtitle:
        this.state.activeTab === "config"
          ? `Scope: ${this.state.scope}${dirtyCount > 0 ? ` · ${dirtyCount} unsaved change${dirtyCount === 1 ? "" : "s"}` : ""}`
          : this.state.activeTab === "usage"
            ? "Local Psionic inference telemetry"
            : `${this.state.statusInfo.model} · local Psionic`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTab,
      hints: CONFIG_MODAL_HINTS,
      scrollOffset: this.state.scrollOffset
    }
  }

  setMaxVisibleRows(rows: number): void {
    this.state = { ...this.state, maxVisibleRows: Math.max(4, rows) }
  }

  private refreshTabs(nextDraft: ConfigModalValues): ReadonlyArray<ModalTabSpec<ConfigModalTabId>> {
    const dirtyCount = Object.keys(diffConfigModalValues(this.state.initialValues, nextDraft)).length
    return buildConfigModalTabs(dirtyCount, this.state.usageInfo)
  }

  private applyDraftMutation(
    id: ConfigModalSettingId,
    nextValue: ConfigModalSettingValue,
    notice?: string
  ): void {
    const nextDraft = setConfigDraftValue(
      this.state.draftValues,
      id,
      nextValue as ConfigModalValues[typeof id]
    )
    this.state = {
      ...this.state,
      draftValues: nextDraft,
      tabs: this.refreshTabs(nextDraft),
      notice
    }
    this.onPreviewChange?.(id, nextValue, nextDraft)
    this.onChange?.()
  }

  private cycleSetting(desc: ConfigSettingDescriptor, direction: 1 | -1): void {
    const current = this.state.draftValues[desc.id]
    if (desc.kind === "boolean") {
      this.applyDraftMutation(desc.id, !Boolean(current))
      return
    }
    if (desc.kind === "enum" && desc.enumValues && desc.enumValues.length > 0) {
      const idx = desc.enumValues.indexOf(String(current))
      const safeIdx = idx >= 0 ? idx : 0
      const next = desc.enumValues[(safeIdx + direction + desc.enumValues.length) % desc.enumValues.length]!
      this.applyDraftMutation(desc.id, next)
      return
    }
    if (desc.kind === "number") {
      const step = desc.step ?? 1
      const min = desc.min ?? 0
      const max = desc.max ?? 100
      const nextNum = Math.max(min, Math.min(max, Number(current) + direction * step))
      this.applyDraftMutation(desc.id, nextNum)
      return
    }
    if (desc.kind === "string") {
      this.state = {
        ...this.state,
        editingSettingId: desc.id,
        editBuffer: String(current ?? ""),
        notice: `Editing ${desc.label} (Enter save · Esc cancel)`
      }
      this.onChange?.()
    }
  }

  private commitAndClose(): ModalKeyResult<ConfigModalResult> {
    const changes = this.getDirtyChanges()
    const result: ConfigModalResult = {
      applied: true,
      reverted: false,
      scope: this.state.scope,
      values: this.state.draftValues,
      changes
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  private revertAndClose(): ModalKeyResult<ConfigModalResult> {
    const hadChanges = Object.keys(this.getDirtyChanges()).length > 0
    const restored = { ...this.state.initialValues }
    this.state = {
      ...this.state,
      draftValues: restored,
      tabs: buildConfigModalTabs(0, this.state.usageInfo),
      editingSettingId: undefined,
      editBuffer: "",
      notice: hadChanges ? "Reverted unsaved changes" : undefined
    }
    if (hadChanges) {
      this.onRevert?.(restored)
    }
    const result: ConfigModalResult = {
      applied: false,
      reverted: hadChanges,
      scope: this.state.scope,
      values: restored,
      changes: {}
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  private moveSelection(target: number): void {
    const filtered = this.getFilteredSettings()
    const win = computeResumeWindow(
      filtered.length,
      target,
      this.state.scrollOffset,
      this.state.maxVisibleRows
    )
    this.state = {
      ...this.state,
      selectedIndex: win.selectedIndex,
      scrollOffset: win.scrollOffset,
      notice: undefined
    }
    this.onChange?.()
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ConfigModalResult> {
    const name = key.name ?? ""

    // Ctrl+C always reverts unsaved edits and closes safely
    if (key.ctrl && name === "c") {
      return this.revertAndClose()
    }

    // Inline string/number editor mode
    if (this.state.editingSettingId !== undefined) {
      const desc = this.state.settings.find((s) => s.id === this.state.editingSettingId)
      if (name === "escape") {
        this.state = {
          ...this.state,
          editingSettingId: undefined,
          editBuffer: "",
          notice: "Edit cancelled"
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        if (desc) {
          if (desc.kind === "number") {
            const parsed = Number(this.state.editBuffer.trim())
            const min = desc.min ?? 0
            const max = desc.max ?? 100
            if (!Number.isFinite(parsed)) {
              this.state = { ...this.state, notice: `Enter a number between ${min} and ${max}` }
              this.onChange?.()
              return { handled: true, redraw: true }
            }
            const clamped = Math.max(min, Math.min(max, Math.round(parsed)))
            this.state = { ...this.state, editingSettingId: undefined, editBuffer: "" }
            this.applyDraftMutation(desc.id, clamped, `Updated ${desc.label} = ${clamped}`)
          } else {
            const trimmed = this.state.editBuffer.trim()
            this.state = { ...this.state, editingSettingId: undefined, editBuffer: "" }
            this.applyDraftMutation(desc.id, trimmed, `Updated ${desc.label}`)
          }
        }
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = { ...this.state, editBuffer: this.state.editBuffer.slice(0, -1) }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = { ...this.state, editBuffer: "" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractPickerPrintableChar(key)
      if (ch !== undefined) {
        this.state = { ...this.state, editBuffer: this.state.editBuffer + ch }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Inline search mode in Config tab
    if (this.state.searchMode) {
      if (name === "escape") {
        this.state = {
          ...this.state,
          searchMode: false,
          searchQuery: "",
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, searchMode: false }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery.slice(0, -1),
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = { ...this.state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractPickerPrintableChar(key)
      if (ch !== undefined) {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery + ch,
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Save & commit (`Ctrl+S` or `Ctrl+Return`)
    if (key.ctrl && (name === "s" || name === "return")) {
      return this.commitAndClose()
    }

    // Esc: clear filter first if active, otherwise revert snapshot & close
    if (name === "escape") {
      if (this.state.searchQuery.length > 0) {
        this.state = { ...this.state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return this.revertAndClose()
    }

    // Tab switching (`Tab`, `Shift+Tab`, `1`/`2`/`3`)
    if (name === "tab") {
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTab, key.shift ? -1 : 1)
      this.state = { ...this.state, activeTab: nextTab, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && (key.sequence === "1" || key.sequence === "2" || key.sequence === "3")) {
      const tabByNum: Record<string, ConfigModalTabId> = {
        "1": "status",
        "2": "config",
        "3": "usage"
      }
      const nextTab = tabByNum[key.sequence]!
      this.state = { ...this.state, activeTab: nextTab, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Non-config tabs: Left/Right switches tabs, Enter closes cleanly
    if (this.state.activeTab !== "config") {
      if (name === "left" || name === "right") {
        const nextTab = cycleModalTab(
          this.state.tabs,
          this.state.activeTab,
          name === "right" ? 1 : -1
        )
        this.state = { ...this.state, activeTab: nextTab, notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        return this.commitAndClose()
      }
      return { handled: true, redraw: false }
    }

    // Config tab controls
    const filtered = this.getFilteredSettings()
    const focused = filtered[this.state.selectedIndex]

    if (name === "down" || (key.ctrl && name === "n") || (!key.ctrl && !key.meta && key.sequence === "j")) {
      this.moveSelection(this.state.selectedIndex + 1)
      return { handled: true, redraw: true }
    }
    if (name === "up" || (key.ctrl && name === "p") || (!key.ctrl && !key.meta && key.sequence === "k")) {
      this.moveSelection(this.state.selectedIndex - 1)
      return { handled: true, redraw: true }
    }
    if (name === "pagedown") {
      this.moveSelection(this.state.selectedIndex + this.state.maxVisibleRows)
      return { handled: true, redraw: true }
    }
    if (name === "pageup") {
      this.moveSelection(this.state.selectedIndex - this.state.maxVisibleRows)
      return { handled: true, redraw: true }
    }
    if (name === "home") {
      this.moveSelection(0)
      return { handled: true, redraw: true }
    }
    if (name === "end") {
      this.moveSelection(Math.max(0, filtered.length - 1))
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "/") {
      this.state = { ...this.state, searchMode: true, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "s") {
      const idx = CONFIG_MODAL_SCOPES.indexOf(this.state.scope)
      const nextScope = CONFIG_MODAL_SCOPES[(idx + 1) % CONFIG_MODAL_SCOPES.length]!
      this.state = { ...this.state, scope: nextScope, notice: `Target scope: ${nextScope}` }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "r" && focused) {
      const defVal = DEFAULT_CONFIG_MODAL_VALUES[focused.id]
      this.applyDraftMutation(focused.id, defVal, `Reset ${focused.label} to default`)
      return { handled: true, redraw: true }
    }

    if ((name === "left" || name === "right") && focused) {
      this.cycleSetting(focused, name === "right" ? 1 : -1)
      return { handled: true, redraw: true }
    }

    if ((name === "space" || name === "return" || name === "kpenter") && focused) {
      if (focused.kind === "number" && (name === "return" || name === "kpenter")) {
        this.state = {
          ...this.state,
          editingSettingId: focused.id,
          editBuffer: String(this.state.draftValues[focused.id]),
          notice: `Editing ${focused.label} (${focused.min ?? 0}–${focused.max ?? 100})`
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      this.cycleSetting(focused, 1)
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createConfigModalDescriptor(
  options: CreateConfigModalOptions
): {
  readonly controller: ConfigModalController
  readonly descriptor: ModalOverlayDescriptor<ConfigModalState, ConfigModalResult>
} {
  const controller = new ConfigModalController(options)
  const descriptor: ModalOverlayDescriptor<ConfigModalState, ConfigModalResult> = {
    id: "config-modal",
    kind: "config",
    title: "Psionic Code Settings",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (_cols, rows) => {
      controller.setMaxVisibleRows(Math.max(4, rows - 13))
    }
  }
  return { controller, descriptor }
}

export interface RenderConfigModalOptions {
  readonly controller: ConfigModalController
  readonly viewportWidth: number
  readonly viewportHeight: number
}

function formatConfigSettingValue(val: ConfigModalSettingValue): string {
  if (typeof val === "boolean") return val ? "on" : "off"
  const s = String(val)
  return s.length > 0 ? s : "(unset)"
}

export function renderConfigModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderConfigModalOptions
): void {
  clearBoxChildren(container)
  const state = options.controller.getState()
  const frame = options.controller.getTabbedFrame()
  const contentWidth = Math.max(30, options.viewportWidth - 2)

  // Top divider
  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  // Title + Tabs header
  const tabRow = new BoxRenderable(renderer, {
    width: "100%",
    height: 1,
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 2
  })
  const tabLabelParts = frame.tabs.map((tab) => {
    const badge = tab.badge ? ` (${tab.badge})` : ""
    const label = `${tab.label}${badge}`
    return tab.id === frame.activeTabId
      ? bold(fg(theme.text.accent)(`[ ${label} ]`))
      : fg(theme.text.muted)(`  ${label}  `)
  })
  tabRow.add(
    new TextRenderable(renderer, {
      content: new StyledText([
        bold(fg(theme.text.primary)(`${frame.title}  `)),
        ...tabLabelParts
      ]),
      flexGrow: 1,
      height: 1,
      truncate: true
    })
  )
  if (frame.subtitle) {
    tabRow.add(
      new TextRenderable(renderer, {
        content: truncateCols(frame.subtitle, Math.max(16, Math.floor(contentWidth * 0.4))),
        fg: theme.text.muted,
        flexShrink: 0,
        height: 1
      })
    )
  }
  container.add(tabRow)

  const bodyBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.activeTab === "status") {
    const info = state.statusInfo
    const rows: ReadonlyArray<readonly [string, string]> = [
      ["Version", `Psionic Code ${info.version}`],
      ["Mode", "local (Psionic)"],
      ["Model", `${formatModelDisplayName({ model: info.model, provider: info.provider })} (${info.model})`],
      ["Local Endpoint", `${info.endpoint}${info.endpointHealthy === false ? " (offline)" : " (live)"}`],
      ["Session", info.sessionId],
      ["Directory", info.cwd],
      ...(info.gitBranch ? [["Git Branch", info.gitBranch] as const] : []),
      ...(info.worktreeName ? [["Worktree", info.worktreeName] as const] : []),
      ["Permissions", info.permissionMode],
      ...(isWorkspaceTrustFeatureEnabled()
        ? ([
            [
              "Workspace Trust",
              info.workspaceTrusted === false ? "untrusted (restricted)" : "trusted"
            ]
          ] as const)
        : []),
      [
        "MCP Servers",
        info.mcpTotalCount !== undefined
          ? `${info.mcpConnectedCount ?? 0}/${info.mcpTotalCount} connected`
          : "0 configured"
      ],
      ["Skills", `${info.activeSkillsCount ?? 0} skills`]
    ]
    for (const [label, val] of rows) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)(`${label.padEnd(18)}`)} ${fg(theme.text.primary)(truncateCols(val, Math.max(16, contentWidth - 22)))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else if (state.activeTab === "usage") {
    const u = state.usageInfo
    const totalTokens = u.inputTokens + u.outputTokens
    const cacheRate = computeCacheHitRate(u.inputTokens, u.cachedInputTokens)
    const cacheLabel = cacheRate !== undefined ? `${Math.round(cacheRate * 100)}%` : "0%"
    const ctxPct =
      u.contextWindowTokens && u.contextWindowTokens > 0 && u.contextUsedTokens !== undefined
        ? `${Math.min(100, Math.round((u.contextUsedTokens / u.contextWindowTokens) * 100))}% (${u.contextUsedTokens.toLocaleString("en-US")} / ${u.contextWindowTokens.toLocaleString("en-US")})`
        : "n/a"
    const summaryRows: ReadonlyArray<readonly [string, string]> = [
      ["Input Tokens", u.inputTokens.toLocaleString("en-US")],
      ["Output Tokens", u.outputTokens.toLocaleString("en-US")],
      ["Cached Prompt", `${u.cachedInputTokens.toLocaleString("en-US")} (${cacheLabel} cache hit)`],
      ...(u.reasoningTokens !== undefined
        ? [["Reasoning Tokens", u.reasoningTokens.toLocaleString("en-US")] as const]
        : []),
      ["Total Tokens", totalTokens.toLocaleString("en-US")],
      ["Context Window", ctxPct],
      ["Session Duration", formatConfigDuration(u.sessionDurationMs)],
      ...(u.inferenceDurationMs !== undefined
        ? [["Inference Time", formatConfigDuration(u.inferenceDurationMs)] as const]
        : []),
      [
        "Local Throughput",
        u.avgTokensPerSec !== undefined
          ? `${u.avgTokensPerSec.toFixed(1)} tok/s avg${u.peakTokensPerSec !== undefined ? ` · ${u.peakTokensPerSec.toFixed(1)} tok/s peak` : ""}`
          : "n/a"
      ],
      ["Turns / Tools", `${u.turns} turns · ${u.toolCalls} tool calls${u.subagentRuns ? ` · ${u.subagentRuns} subagents` : ""}`]
    ]
    for (const [label, val] of summaryRows) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)(`${label.padEnd(18)}`)} ${fg(theme.text.primary)(val)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    if (u.models.length > 0) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: new StyledText([bold(fg(theme.text.accent)("Local Models"))]),
          width: "100%",
          height: 1,
          marginTop: 1
        })
      )
      for (const m of u.models.slice(0, 6)) {
        const mCache = computeCacheHitRate(m.inputTokens, m.cachedInputTokens)
        const mSpeed = m.avgTokensPerSec !== undefined ? ` · ${m.avgTokensPerSec.toFixed(1)} tok/s` : ""
        const line = `${m.model} · ${m.turns}t · in ${m.inputTokens.toLocaleString("en-US")} / out ${m.outputTokens.toLocaleString("en-US")}${mCache !== undefined ? ` · cache ${Math.round(mCache * 100)}%` : ""}${mSpeed}`
        bodyBox.add(
          new TextRenderable(renderer, {
            content: `  ${truncateCols(line, Math.max(20, contentWidth - 4))}`,
            fg: theme.text.secondary,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else {
    // Config tab
    if (state.searchMode || state.searchQuery.length > 0) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.accent)("/ ")}${fg(theme.text.primary)(state.searchQuery)}${state.searchMode ? fg(theme.text.accent)("▏") : fg(theme.text.muted)(" (/ to edit)")}`,
          width: "100%",
          height: 1,
          marginBottom: 1
        })
      )
    }

    const filtered = options.controller.getFilteredSettings()
    const visible = Math.max(4, Math.min(state.maxVisibleRows, options.viewportHeight - 11))
    const win = computeResumeWindow(filtered.length, state.selectedIndex, state.scrollOffset, visible)
    const end = Math.min(filtered.length, win.scrollOffset + visible)

    for (let i = win.scrollOffset; i < end; i += 1) {
      const desc = filtered[i]!
      const isSelected = i === win.selectedIndex
      const isEditing = state.editingSettingId === desc.id
      const isDirty = state.initialValues[desc.id] !== state.draftValues[desc.id]
      const valStr = isEditing
        ? `${state.editBuffer}▏`
        : formatConfigSettingValue(state.draftValues[desc.id])
      const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const dirtyTag = isDirty ? "*" : " "
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(isSelected ? theme.text.accent : theme.text.muted)(prefix)}${isSelected ? bold(fg(theme.text.primary)(desc.label.padEnd(24))) : fg(theme.text.secondary)(desc.label.padEnd(24))} ${fg(isDirty ? theme.feedback.warning : theme.text.accent)(`${valStr}${dirtyTag}`)} ${fg(theme.text.subtle)(`[${desc.category}]`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    const focused = filtered[win.selectedIndex]
    if (focused) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: truncateCols(focused.description, Math.max(20, contentWidth - 2)),
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          marginTop: 1,
          truncate: true
        })
      )
    }
  }

  container.add(bodyBox)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: `  ${state.notice}`,
        fg: theme.feedback.warning,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: `  ${formatModalActionHints(frame.hints)}`,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      marginTop: 1,
      truncate: true
    })
  )
}
