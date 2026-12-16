/**
 * Layer 7 — Reusable interactive keyboard-navigable overlays (`/model`, `/theme`,
 * `/config`, `/mcp`), interactive transcript search (`Ctrl+Shift+F` / `/find`),
 * and footer cache-hit-rate + estimated USD spend formatters.
 *
 * Reuses the Darklit v2 pure-reducer + OpenTUI render pattern established in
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
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type { AvailableModelOption, ChatMessage, ExecutionMode } from "../chat/provider.ts"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import type {
  DecoderHarnessProfile,
  EditorMode,
  ReasoningEffortProfile,
  ScreenModePreference
} from "../chat/preferences.ts"
import type { McpServerState } from "../mcp/client.ts"
import { PSIONIC_GLYPHS, formatModelDisplayName } from "./layout.ts"
import { computeResumeWindow } from "./resumePicker.ts"
import {
  detectOsColorScheme,
  type PsionicThemeTokens,
  type ThemePreferenceName
} from "./theme.ts"

export { detectOsColorScheme }

export type InteractivePickerKind = "model" | "theme" | "config" | "mcp"

export interface InteractivePickerItem<T = unknown> {
  readonly id: string
  readonly title: string
  readonly subtitle: string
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
      options.footerHint ?? "↑/↓ move · Enter select · Type to filter · Esc cancel"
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

export function computePickerVisibleCount(viewportHeight: number, hasPreview: boolean): number {
  const chromeRows = hasPreview ? 13 : 8
  return Math.max(2, Math.floor((Math.max(14, viewportHeight) - chromeRows) / 2))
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
}): InteractivePickerState<AvailableModelOption> {
  const visibleModels = cloudCapabilities.cloudEnabled
    ? options.models
    : options.models.filter(
        (m) =>
          m.status !== "cloud" &&
          (m.provider === "psionic" ||
            m.provider === "local" ||
            m.provider.startsWith("psionic-")) &&
          isStrictLoopbackUrl(m.baseUrl)
      )
  const items: Array<InteractivePickerItem<AvailableModelOption>> = visibleModels.map((m) => {
    const isActive =
      options.activeModel !== undefined &&
      options.activeModel.id === m.id &&
      options.activeModel.baseUrl === m.baseUrl
    const statusLabel =
      m.status === "local-installed"
        ? "local · auto-boot"
        : m.status === "live"
          ? `${m.provider} · live`
          : m.provider
    const displayName = formatModelDisplayName({ model: m.id, provider: m.provider })
    const previewLines = [
      `Model ID:  ${m.id}`,
      `Provider:  ${m.provider} (${m.protocol})`,
      `Endpoint:  ${m.baseUrl}`,
      `Status:    ${statusLabel}`,
      ...(m.aliases && m.aliases.length > 0 ? [`Aliases:   ${m.aliases.join(", ")}`] : [])
    ]
    return {
      id: `${m.provider}::${m.baseUrl}::${m.id}`,
      title: displayName !== m.id ? `${displayName} (${m.id})` : m.id,
      subtitle: `${statusLabel} · ${m.baseUrl}`,
      badge: isActive ? "active" : m.status === "local-installed" ? "auto-boot" : m.provider,
      active: isActive,
      previewLines,
      searchText: `${m.id} ${m.label} ${displayName} ${m.provider} ${m.status} ${(m.aliases ?? []).join(" ")}`,
      payload: m
    }
  })
  return createInteractivePickerState({
    kind: "model",
    title: "Select Model",
    items,
    searchQuery: options.searchQuery,
    footerHint: "↑/↓ move · Enter switch model · Type to filter · Esc cancel"
  })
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
      title: "Dark (Darklit v2)",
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
        "Behavior:  Automatically selects Darklit v2 or Light on launch"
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
  | "editorMode"
  | "theme"
  | "screenMode"
  | "executionMode"
  | "permissionMode"
  | "reasoningEffort"
  | "decoderHarness"
  | "showThinking"

export interface ConfigSnapshot {
  readonly editorMode: EditorMode
  readonly theme: ThemePreferenceName
  readonly screenMode: ScreenModePreference
  readonly executionMode: ExecutionMode
  readonly permissionMode: AgentPermissionMode
  readonly reasoningEffort: ReasoningEffortProfile
  readonly decoderHarness: DecoderHarnessProfile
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
  "plan",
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
const HARNESS_CYCLE: ReadonlyArray<DecoderHarnessProfile> = [
  "auto",
  "off",
  "fast",
  "balanced",
  "peak"
]

function cycleNext<T extends string>(list: ReadonlyArray<T>, current: T): T {
  const idx = list.indexOf(current)
  return list[(idx + 1 + list.length) % list.length]!
}

export function createConfigPickerState(
  snapshot: ConfigSnapshot,
  selectedKey?: ConfigSettingKey
): InteractivePickerState<ConfigItemPayload> {
  const nextEditorMode: EditorMode = snapshot.editorMode === "vim" ? "normal" : "vim"
  const nextTheme = cycleNext(THEME_CYCLE, snapshot.theme)
  const nextScreenMode: ScreenModePreference =
    snapshot.screenMode === "alternate-screen" ? "inline" : "alternate-screen"
  const nextExecMode = cycleNext(MODE_CYCLE, snapshot.executionMode)
  const nextPerm = cycleNext(PERM_CYCLE, snapshot.permissionMode)
  const nextEffort = cycleNext(EFFORT_CYCLE, snapshot.reasoningEffort)
  const nextHarness = cycleNext(HARNESS_CYCLE, snapshot.decoderHarness)
  const nextThinking = snapshot.showThinking ? "off" : "on"

  const rows: ReadonlyArray<{
    readonly key: ConfigSettingKey
    readonly title: string
    readonly currentValue: string
    readonly nextValue: string
    readonly desc: string
  }> = [
    {
      key: "editorMode",
      title: "Editor Mode",
      currentValue: snapshot.editorMode,
      nextValue: nextEditorMode,
      desc: "Toggle modal Vim editing (normal/insert/visual) in the composer. Also via /vim."
    },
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
      desc: "Tool execution approval policy (Shift+Tab also cycles quickly)."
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
      key: "decoderHarness",
      title: "Decoder Harness",
      currentValue: snapshot.decoderHarness,
      nextValue: nextHarness,
      desc: "In-decoder loop/structure intervention profile for local Psionic endpoints."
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
  const visibleCount = computePickerVisibleCount(viewportHeight, state.showPreview)
  const win = computeResumeWindow(
    filtered.length,
    state.selectedIndex,
    state.scrollOffset,
    visibleCount
  )
  const contentWidth = Math.max(24, viewportWidth - 2)

  // 1. Top divider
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

  // 2. Header row
  const countLabel =
    filtered.length > 0 ? ` (${win.selectedIndex + 1} of ${filtered.length})` : " (0)"
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(state.title))}${fg(theme.text.muted)(countLabel)}`,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  // 3. Filter box
  const hasQuery = state.searchQuery.length > 0
  const searchBox = new BoxRenderable(renderer, {
    width: "100%",
    height: 3,
    flexShrink: 0,
    marginTop: 1,
    border: true,
    borderStyle: "rounded",
    borderColor: hasQuery ? theme.text.accent : theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "row",
    alignItems: "center"
  })
  searchBox.add(
    new TextRenderable(renderer, {
      content: hasQuery
        ? t`${fg(theme.text.accent)("⌕ ")}${fg(theme.text.primary)(state.searchQuery)}${fg(theme.text.accent)("▏")}`
        : t`${fg(theme.text.muted)("⌕ Filter…")}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(searchBox)

  // 4. Item list
  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1
  })

  if (filtered.length === 0) {
    const emptyMsg = hasQuery
      ? `No items match "${state.searchQuery}". Press Esc to clear filter.`
      : state.kind === "mcp"
        ? "No MCP servers discovered. Add `.mcp.json` or `~/.openagents/psionic-code/mcp.json` and press ^R."
        : "No items available."
    listBox.add(
      new TextRenderable(renderer, {
        content: `  ${emptyMsg}`,
        fg: theme.text.muted,
        width: "100%",
        wrapMode: "word"
      })
    )
  } else {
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
        flexDirection: "column",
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
          truncate: true
        })
      )
      row.add(
        new TextRenderable(renderer, {
          content: `    ${displaySubtitle}`,
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      listBox.add(row)
    }
  }
  container.add(listBox)

  // 5. Inline detail preview pane for highlighted item
  const focused = filtered[win.selectedIndex]
  if (state.showPreview && focused && focused.previewLines.length > 0) {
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
    for (const line of focused.previewLines.slice(0, 5)) {
      previewBox.add(
        new TextRenderable(renderer, {
          content: truncateCols(line, Math.max(16, contentWidth - 3)),
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    container.add(previewBox)
  }

  // 6. Footer hints
  container.add(
    new TextRenderable(renderer, {
      content: `  ${state.footerHint}`,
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
          ? t`${fg(theme.text.accent)("⌕ ")}${fg(theme.text.primary)(state.query)}${fg(theme.text.accent)("▏")}`
          : t`${fg(theme.text.muted)("⌕ Type text to search transcript…")}`,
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
  "psionic-qwen4",
  "psionic-inkling",
  "psionic-ergo",
  "psionic-serve",
  "psionic-local",
  "psionic-pylon",
  "ollama",
  "lmstudio",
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
