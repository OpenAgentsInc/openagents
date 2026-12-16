/**
 * Layer 7 — Interactive `/ide` Local IDE Companion Picker Modal (`R2-25` / `S6-42`).
 *
 * Built cleanly on `modalPrimitives.ts` (`ModalOverlayDescriptor`) and `theme.ts`:
 * - Lists discovered local loopback IDE companions (VS Code, Cursor, JetBrains,
 *   Antigravity, Windsurf, Zed, OpenAgents Desktop)
 * - Displays connected badge, IDE name, workspace match indicator, PID, host:port,
 *   and transport (`ws` / `sse`)
 * - Supports keyboard navigation (`↑↓/jk`, `Home/End`, `PgUp/PgDn`), connect (`Enter`/`c`),
 *   disconnect (`d`), live refresh (`r`), stale/rejected lockfile details toggle (`s`),
 *   and dismiss (`Esc`/`q`)
 * - Displays concise local setup instructions when no IDE companion is running
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  discoverIdeCompanions,
  type DiscoveredIdeCompanion,
  type DiscoverIdeCompanionsOptions,
  type IdeDiscoveryResult,
  type WorkspaceMatchKind
} from "../ide/lockfileDiscovery.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type IdePickerAction = "connect" | "disconnect" | "close"

export interface IdePickerModalResult {
  readonly action: IdePickerAction
  readonly companion?: DiscoveredIdeCompanion | undefined
  readonly connectedIdeId?: string | undefined
  readonly refreshCount: number
}

export interface IdePickerModalState {
  readonly discovery: IdeDiscoveryResult
  readonly companions: ReadonlyArray<DiscoveredIdeCompanion>
  readonly connectedIdeId: string | undefined
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleItems: number
  readonly isRefreshing: boolean
  readonly isConnecting: boolean
  readonly showRejected: boolean
  readonly refreshCount: number
  readonly notice?: string | undefined
  readonly lastError?: string | undefined
}

export interface CreateIdePickerModalOptions {
  readonly initialDiscovery?: IdeDiscoveryResult | undefined
  readonly discoveryOptions?: DiscoverIdeCompanionsOptions | undefined
  readonly connectedIdeId?: string | undefined
  readonly maxVisibleItems?: number | undefined
  /** If true, pressing Enter/c/d resolves and closes the modal immediately. */
  readonly closeOnAction?: boolean | undefined
  readonly onConnect?: ((companion: DiscoveredIdeCompanion) => Promise<void> | void) | undefined
  readonly onDisconnect?: ((companionId: string) => Promise<void> | void) | undefined
  readonly onRefresh?: (() => Promise<IdeDiscoveryResult> | IdeDiscoveryResult) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: IdePickerModalResult) => void) | undefined
}

const IDE_PICKER_HINTS_POPULATED: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/jk", label: "navigate" },
  { key: "Enter/c", label: "connect", emphasized: true },
  { key: "d", label: "disconnect" },
  { key: "r", label: "refresh" },
  { key: "s", label: "stale" },
  { key: "Esc/q", label: "close" }
]

const IDE_PICKER_HINTS_EMPTY: ReadonlyArray<ModalActionHint> = [
  { key: "r", label: "refresh", emphasized: true },
  { key: "s", label: "rejected" },
  { key: "Esc/q", label: "close" }
]

export function formatIdeWorkspaceBadge(kind: WorkspaceMatchKind): string {
  switch (kind) {
    case "exact":
      return "✓ workspace"
    case "descendant":
      return "✓ workspace"
    case "ancestor":
      return "~ ancestor"
    case "none":
      return "other workspace"
  }
}

export function getIdeWorkspaceBadgeColor(
  kind: WorkspaceMatchKind,
  theme: PsionicThemeTokens
): string {
  switch (kind) {
    case "exact":
    case "descendant":
      return theme.feedback.success
    case "ancestor":
      return theme.feedback.warning
    case "none":
      return theme.text.subtle
  }
}

/**
 * Concise local setup hints displayed when zero running IDE companions are found.
 */
export function formatIdeSetupHints(): ReadonlyArray<string> {
  return [
    "No running local IDE companion detected.",
    "1. Open this workspace in VS Code, Cursor, JetBrains, Antigravity, or Windsurf.",
    "2. Ensure the local IDE companion extension is enabled (writes loopback lockfile to ~/.openagents/ide/*.lock or ~/.claude/ide/*.lock).",
    "3. Press 'r' to re-scan or launch with `psionic-code --ide` to auto-connect."
  ]
}

export function createIdePickerModalState(
  options: CreateIdePickerModalOptions = {}
): IdePickerModalState {
  const discovery =
    options.initialDiscovery ?? discoverIdeCompanions(options.discoveryOptions)
  const companions = discovery.companions
  const connectedIdx = options.connectedIdeId
    ? companions.findIndex((c) => c.id === options.connectedIdeId)
    : -1

  return {
    discovery,
    companions,
    connectedIdeId: options.connectedIdeId,
    selectedIndex: connectedIdx >= 0 ? connectedIdx : 0,
    scrollOffset: 0,
    maxVisibleItems: Math.max(1, options.maxVisibleItems ?? 8),
    isRefreshing: false,
    isConnecting: false,
    showRejected: false,
    refreshCount: 0,
    notice: undefined,
    lastError: undefined
  }
}

export class IdePickerModalController {
  private state: IdePickerModalState
  private readonly discoveryOptions?: DiscoverIdeCompanionsOptions | undefined
  private readonly closeOnAction: boolean
  private readonly onConnectImpl?:
    | ((companion: DiscoveredIdeCompanion) => Promise<void> | void)
    | undefined
  private readonly onDisconnectImpl?: ((companionId: string) => Promise<void> | void) | undefined
  private readonly onRefreshImpl: () => Promise<IdeDiscoveryResult>
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: IdePickerModalResult) => void) | undefined
  private activeRefreshPromise: Promise<IdeDiscoveryResult> | undefined

  constructor(options: CreateIdePickerModalOptions = {}) {
    this.discoveryOptions = options.discoveryOptions
    this.onConnectImpl = options.onConnect
    this.onDisconnectImpl = options.onDisconnect
    this.closeOnAction = options.closeOnAction ?? options.onConnect === undefined
    this.onRefreshImpl = options.onRefresh
      ? async () => await options.onRefresh!()
      : async () => discoverIdeCompanions(this.discoveryOptions)
    this.onChange = options.onChange
    this.onClose = options.onClose
    this.state = createIdePickerModalState(options)
  }

  getState(): IdePickerModalState {
    return this.state
  }

  getSelectedCompanion(): DiscoveredIdeCompanion | undefined {
    return this.state.companions[this.state.selectedIndex]
  }

  setConnectedIdeId(connectedIdeId: string | undefined): void {
    this.state = {
      ...this.state,
      connectedIdeId
    }
    this.onChange?.()
  }

  private clampWindow(
    nextIndex: number,
    total: number
  ): { readonly selectedIndex: number; readonly scrollOffset: number } {
    if (total === 0) return { selectedIndex: 0, scrollOffset: 0 }
    const clamped = Math.max(0, Math.min(total - 1, nextIndex))
    const visible = this.state.maxVisibleItems
    const maxOffset = Math.max(0, total - visible)
    let offset = Math.max(0, Math.min(maxOffset, this.state.scrollOffset))
    if (clamped < offset) {
      offset = clamped
    } else if (clamped >= offset + visible) {
      offset = clamped - visible + 1
    }
    return { selectedIndex: clamped, scrollOffset: offset }
  }

  moveSelection(delta: number): void {
    const total = this.state.companions.length
    if (total === 0) return
    const next = this.clampWindow(this.state.selectedIndex + delta, total)
    this.state = {
      ...this.state,
      selectedIndex: next.selectedIndex,
      scrollOffset: next.scrollOffset,
      notice: undefined,
      lastError: undefined
    }
    this.onChange?.()
  }

  toggleShowRejected(): void {
    this.state = {
      ...this.state,
      showRejected: !this.state.showRejected,
      notice: undefined
    }
    this.onChange?.()
  }

  resize(_cols: number, rows: number): void {
    const maxVisibleItems = Math.max(3, Math.min(12, rows - 10))
    const clamped = this.clampWindow(this.state.selectedIndex, this.state.companions.length)
    this.state = {
      ...this.state,
      maxVisibleItems,
      selectedIndex: clamped.selectedIndex,
      scrollOffset: clamped.scrollOffset
    }
    this.onChange?.()
  }

  /**
   * Re-scan local IDE lockfiles asynchronously with overlap deduplication.
   */
  async refresh(): Promise<IdeDiscoveryResult> {
    if (this.activeRefreshPromise) {
      return this.activeRefreshPromise
    }

    const previousSelectedId = this.getSelectedCompanion()?.id
    this.state = {
      ...this.state,
      isRefreshing: true,
      lastError: undefined,
      notice: "Scanning local IDE lockfiles…"
    }
    this.onChange?.()

    const run = (async (): Promise<IdeDiscoveryResult> => {
      try {
        const discovery = await this.onRefreshImpl()
        const companions = discovery.companions
        const preservedIdx = previousSelectedId
          ? companions.findIndex((c) => c.id === previousSelectedId)
          : -1
        const nextIdx = preservedIdx >= 0 ? preservedIdx : 0
        const windowState = this.clampWindow(nextIdx, companions.length)
        const refreshCount = this.state.refreshCount + 1
        this.state = {
          ...this.state,
          discovery,
          companions,
          selectedIndex: windowState.selectedIndex,
          scrollOffset: windowState.scrollOffset,
          isRefreshing: false,
          refreshCount,
          lastError: undefined,
          notice:
            companions.length === 0
              ? "No running IDE companions found"
              : `Found ${companions.length} local IDE companion${companions.length === 1 ? "" : "s"}`
        }
        this.onChange?.()
        return discovery
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        this.state = {
          ...this.state,
          isRefreshing: false,
          lastError: message,
          notice: `Refresh failed: ${message}`
        }
        this.onChange?.()
        return this.state.discovery
      } finally {
        this.activeRefreshPromise = undefined
      }
    })()

    this.activeRefreshPromise = run
    return run
  }

  /**
   * Connect to the currently selected IDE companion.
   */
  async connectSelected(): Promise<boolean> {
    const selected = this.getSelectedCompanion()
    if (!selected || this.state.isConnecting) return false

    if (this.state.connectedIdeId === selected.id) {
      this.state = {
        ...this.state,
        notice: `Already connected to ${selected.displayName} (:${selected.port})`,
        lastError: undefined
      }
      this.onChange?.()
      return true
    }

    this.state = {
      ...this.state,
      isConnecting: true,
      lastError: undefined,
      notice: `Connecting to ${selected.displayName} (${selected.host}:${selected.port})…`
    }
    this.onChange?.()

    try {
      await this.onConnectImpl?.(selected)
      this.state = {
        ...this.state,
        connectedIdeId: selected.id,
        isConnecting: false,
        lastError: undefined,
        notice: `Connected to ${selected.displayName} (${selected.host}:${selected.port})`
      }
      this.onChange?.()
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = {
        ...this.state,
        isConnecting: false,
        lastError: message,
        notice: `Connection failed: ${message}`
      }
      this.onChange?.()
      return false
    }
  }

  /**
   * Disconnect the currently connected IDE companion.
   */
  async disconnectActive(): Promise<boolean> {
    const activeId = this.state.connectedIdeId
    if (!activeId) {
      this.state = {
        ...this.state,
        notice: "No active IDE connection",
        lastError: undefined
      }
      this.onChange?.()
      return false
    }

    try {
      await this.onDisconnectImpl?.(activeId)
      this.state = {
        ...this.state,
        connectedIdeId: undefined,
        lastError: undefined,
        notice: "Disconnected from IDE companion"
      }
      this.onChange?.()
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.state = {
        ...this.state,
        lastError: message,
        notice: `Disconnect failed: ${message}`
      }
      this.onChange?.()
      return false
    }
  }

  private buildCloseResult(
    action: IdePickerAction,
    companion?: DiscoveredIdeCompanion
  ): IdePickerModalResult {
    return {
      action,
      companion,
      connectedIdeId: this.state.connectedIdeId,
      refreshCount: this.state.refreshCount
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<IdePickerModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (name === "escape" || (!key.ctrl && !key.meta && seq === "q")) {
      const result = this.buildCloseResult("close")
      this.onClose?.(result)
      return { handled: true, close: true, result }
    }

    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.moveSelection(-1)
      return { handled: true, redraw: true }
    }

    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.moveSelection(1)
      return { handled: true, redraw: true }
    }

    if (name === "home") {
      this.moveSelection(-Math.max(1, this.state.companions.length))
      return { handled: true, redraw: true }
    }

    if (name === "end") {
      this.moveSelection(Math.max(1, this.state.companions.length))
      return { handled: true, redraw: true }
    }

    if (name === "pageup") {
      this.moveSelection(-this.state.maxVisibleItems)
      return { handled: true, redraw: true }
    }

    if (name === "pagedown") {
      this.moveSelection(this.state.maxVisibleItems)
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "r") {
      void this.refresh()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "s") {
      this.toggleShowRejected()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "d") {
      if (this.closeOnAction && !this.onDisconnectImpl) {
        const result = this.buildCloseResult("disconnect", this.getSelectedCompanion())
        this.onClose?.(result)
        return { handled: true, close: true, result }
      }
      void this.disconnectActive()
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "enter" || (!key.ctrl && !key.meta && seq === "c")) {
      const selected = this.getSelectedCompanion()
      if (!selected) {
        return { handled: true, redraw: false }
      }
      if (this.closeOnAction && !this.onConnectImpl) {
        const result = this.buildCloseResult("connect", selected)
        this.onClose?.(result)
        return { handled: true, close: true, result }
      }
      void this.connectSelected()
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createIdePickerModalDescriptor(
  options: CreateIdePickerModalOptions = {}
): {
  readonly controller: IdePickerModalController
  readonly descriptor: ModalOverlayDescriptor<IdePickerModalState, IdePickerModalResult>
} {
  const controller = new IdePickerModalController(options)
  const descriptor: ModalOverlayDescriptor<IdePickerModalState, IdePickerModalResult> = {
    id: "ide-picker-modal",
    kind: "ide",
    title: "Local IDE Companion",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (cols, rows) => controller.resize(cols, rows)
  }
  return { controller, descriptor }
}

/**
 * Render the interactive `/ide` picker overlay into an OpenTUI `BoxRenderable`.
 */
export function renderIdePickerModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: IdePickerModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const hasConnected = state.connectedIdeId !== undefined
  const borderColor = state.lastError
    ? theme.feedback.error
    : hasConnected
      ? theme.feedback.success
      : theme.border.promptActive

  container.border = true
  container.borderStyle = "single"
  container.borderColor = borderColor
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  // Header
  const statusTag = state.isRefreshing
    ? "  (scanning…)"
    : state.isConnecting
      ? "  (connecting…)"
      : hasConnected
        ? "  ● Connected"
        : `  ${state.companions.length} available`
  const statusColor = hasConnected ? theme.feedback.success : theme.text.muted

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Local IDE Companion"))}${fg(theme.text.subtle)(" · loopback")}${fg(statusColor)(statusTag)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Workspace cwd subtitle
  container.add(
    new TextRenderable(renderer, {
      content: `Workspace: ${state.discovery.cwd}`,
      fg: theme.text.subtle,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Companion list or empty setup hint
  if (state.companions.length === 0) {
    const hints = formatIdeSetupHints()
    for (let i = 0; i < hints.length; i += 1) {
      container.add(
        new TextRenderable(renderer, {
          content: hints[i]!,
          fg: i === 0 ? theme.text.primary : theme.text.muted,
          width: "100%",
          marginTop: i === 0 ? 1 : 0,
          wrapMode: "word"
        })
      )
    }
  } else {
    const slice = state.companions.slice(
      state.scrollOffset,
      state.scrollOffset + state.maxVisibleItems
    )
    for (let i = 0; i < slice.length; i += 1) {
      const globalIdx = state.scrollOffset + i
      const companion = slice[i]!
      const isSelected = globalIdx === state.selectedIndex
      const isConnected = companion.id === state.connectedIdeId
      const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const connGlyph = isConnected ? "●" : "○"
      const connColor = isConnected ? theme.feedback.success : theme.text.subtle
      const wsBadge = formatIdeWorkspaceBadge(companion.workspaceMatchKind)
      const wsColor = getIdeWorkspaceBadgeColor(companion.workspaceMatchKind, theme)
      const endpointMeta = `pid ${companion.pid} · ${companion.host}:${companion.port} · ${companion.transport}`

      container.add(
        new TextRenderable(renderer, {
          content: isSelected
            ? t`${fg(theme.text.accent)(pointer)}${bold(fg(connColor)(connGlyph))} ${bold(fg(theme.text.primary)(companion.displayName))}  ${fg(wsColor)(wsBadge)}  ${fg(theme.text.secondary)(endpointMeta)}`
            : t`${fg(theme.text.muted)(pointer)}${fg(connColor)(connGlyph)} ${fg(theme.text.primary)(companion.displayName)}  ${fg(wsColor)(wsBadge)}  ${fg(theme.text.subtle)(endpointMeta)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )

      if (isSelected && companion.matchedWorkspaceFolder) {
        container.add(
          new TextRenderable(renderer, {
            content: `      folder: ${companion.matchedWorkspaceFolder}`,
            fg: theme.text.subtle,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }

    if (state.companions.length > state.maxVisibleItems) {
      const end = Math.min(state.companions.length, state.scrollOffset + state.maxVisibleItems)
      container.add(
        new TextRenderable(renderer, {
          content: `  Showing ${state.scrollOffset + 1}–${end} of ${state.companions.length} IDEs`,
          fg: theme.text.subtle,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }

  // Optional rejected / stale lockfile diagnostics drawer
  if (state.showRejected) {
    const rejected = state.discovery.rejected
    container.add(
      new TextRenderable(renderer, {
        content:
          rejected.length === 0
            ? "Filtered lockfiles: none"
            : `Filtered lockfiles (${rejected.length}):`,
        fg: theme.text.muted,
        width: "100%",
        marginTop: 1,
        height: 1,
        truncate: true
      })
    )
    for (const item of rejected.slice(0, 5)) {
      container.add(
        new TextRenderable(renderer, {
          content: `  - [${item.reason}] ${item.lockfilePath}: ${item.detail}`,
          fg: theme.text.subtle,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }

  // Footer
  const hints =
    state.companions.length > 0 ? IDE_PICKER_HINTS_POPULATED : IDE_PICKER_HINTS_EMPTY
  container.add(
    new TextRenderable(renderer, {
      content: state.notice ?? formatModalActionHints(hints),
      fg: state.lastError
        ? theme.feedback.error
        : state.notice
          ? theme.text.accent
          : theme.text.muted,
      width: "100%",
      marginTop: 1,
      height: 1,
      truncate: true
    })
  )
}
