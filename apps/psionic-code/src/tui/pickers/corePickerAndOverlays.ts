/**
 * Generic keyboard-navigable picker state/reducer and concrete overlay builders
 * (`/model` with live effort slider, `/theme`, `/config` list, `/mcp`).
 */
import type { KeyEvent } from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import type { AgentPermissionMode } from "../../chat/permissions.ts"
import type {
  ReasoningEffortProfile,
  ScreenModePreference
} from "../../chat/preferences.ts"
import type { AvailableModelOption, ExecutionMode } from "../../chat/provider.ts"
import type { McpServerState } from "../../mcp/client.ts"
import { isStrictLoopbackUrl } from "../../runtime/loopback.ts"
import { formatModelDisplayName } from "../layout.ts"
import type {
  ModalKeyInput,
  ModalKeyResult,
  ModalOverlayDescriptor
} from "../modalPrimitives.ts"
import { computeResumeWindow } from "../resumePicker.ts"
import { detectOsColorScheme, type ThemePreferenceName } from "../theme.ts"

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

export function extractPickerPrintableChar(key: PickerKeyInput): string | undefined {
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
