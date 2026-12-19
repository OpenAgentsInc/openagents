/**
 * Layer 7 — `?` Instant Shortcut Overlay & 3-Tab `/help` Modal (`R2-14`).
 *
 * 1. `?` Instant Shortcut Overlay (`ShortcutOverlayController` / `renderShortcutOverlay`):
 *    Compact multi-column shortcut cheat sheet populated live from `KeymapDispatcher`
 *    (`src/tui/keymap.ts`), reflecting user overrides, custom `command:<slash>`
 *    bindings, and any keybinding warnings.
 * 2. 3-Tab `/help` Modal (`HelpModalController` / `renderHelpModal`):
 *    `General | Commands | Custom Commands` built on `TabbedModalFrame`
 *    (`src/tui/modalPrimitives.ts`) with live incremental search filtering across
 *    keybindings, built-in slash commands, and custom `.md` commands / skills.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { formatCommandBindings } from "@opentui/keymap/extras"
import { BUILTIN_COMMANDS, type CommandDescriptor } from "../contracts/command.ts"
import type { DiscoveredCustomCommand, DiscoveredSkillEntry } from "../skills/discovery.ts"
import {
  DEFAULT_KEYBINDINGS,
  KEYMAP_CONTEXTS,
  buildKeymapFormatOptions,
  resolveKeybindingsFilePath,
  type KeybindingSpec,
  type KeybindingWarning,
  type KeymapContext,
  type KeymapDispatcher,
  type PsionicAnyKeyCommand,
  type ShortcutCatalogEntry
} from "./keymap.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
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
import type { PsionicThemeTokens } from "./theme.ts"

// ---------------------------------------------------------------------------
// 1. `?` Instant Shortcut Overlay
// ---------------------------------------------------------------------------

export interface ShortcutOverlayBinding extends KeybindingSpec {
  readonly formattedKey?: string | undefined
}

export interface ShortcutGroup {
  readonly context: KeymapContext
  readonly label: string
  readonly bindings: ReadonlyArray<ShortcutOverlayBinding>
}

export type ShortcutOverlayAction = "close" | "open-help"

export interface ShortcutOverlayResult {
  readonly action: ShortcutOverlayAction
}

export interface ShortcutOverlayState {
  readonly groups: ReadonlyArray<ShortcutGroup>
  readonly warnings: ReadonlyArray<KeybindingWarning>
  readonly activeContext: KeymapContext
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly cols: number
  readonly keybindingsPath: string
}

export interface CreateShortcutOverlayOptions {
  readonly dispatcher?: KeymapDispatcher | undefined
  readonly bindings?: ReadonlyArray<KeybindingSpec> | undefined
  readonly warnings?: ReadonlyArray<KeybindingWarning> | undefined
  readonly activeContext?: KeymapContext | undefined
  readonly contexts?: ReadonlyArray<KeymapContext> | undefined
  readonly maxVisibleRows?: number | undefined
  readonly cols?: number | undefined
  readonly keybindingsPath?: string | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: ShortcutOverlayResult) => void) | undefined
}

const CONTEXT_DISPLAY_LABELS: Readonly<Record<KeymapContext, string>> = {
  global: "Global",
  composer: "Composer",
  transcript: "Transcript",
  autocomplete: "Autocomplete",
  historySearch: "History Search",
  search: "Search",
  attachments: "Attachments",
  subagent: "Subagents",
  tabs: "Tabs",
  modal: "Modals",
  help: "Help",
  picker: "Pickers",
  confirmation: "Confirmations",
  approval: "Approvals"
}

const SHORTCUT_OVERLAY_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "scroll" },
  { key: "Tab", label: "full /help", emphasized: true },
  { key: "?/Esc", label: "close" }
]

/**
 * Group live keybindings by `KeymapContext` in canonical order (putting
 * `global` and `composer` first for immediate scanability) and enrich display
 * labels via `@opentui/keymap/extras` `formatCommandBindings`.
 */
export function groupKeybindingsForOverlay(
  bindings: ReadonlyArray<KeybindingSpec>,
  contexts?: ReadonlyArray<KeymapContext>,
  dispatcher?: KeymapDispatcher
): ReadonlyArray<ShortcutGroup> {
  const allowed = contexts ? new Set(contexts) : undefined
  const fmtOptions = buildKeymapFormatOptions()
  const keymap = dispatcher?.getKeymap()
  const catalog: ReadonlyMap<PsionicAnyKeyCommand, ShortcutCatalogEntry> | undefined =
    dispatcher?.getShortcutCatalog(fmtOptions)
  const byContext = new Map<KeymapContext, Array<ShortcutOverlayBinding>>()
  for (const b of bindings) {
    if (allowed && !allowed.has(b.context)) continue
    let list = byContext.get(b.context)
    if (!list) {
      list = []
      byContext.set(b.context, list)
    }
    const parsedSeq = keymap ? keymap.parseKeySequence(b.key) : undefined
    const formattedSingle =
      parsedSeq && parsedSeq.length > 0
        ? formatCommandBindings([{ sequence: parsedSeq }], fmtOptions)
        : undefined
    const formattedKey = catalog?.get(b.command)?.all ?? formattedSingle ?? b.key
    list.push({ ...b, formattedKey })
  }

  const groups: Array<ShortcutGroup> = []
  for (const ctx of KEYMAP_CONTEXTS) {
    const list = byContext.get(ctx)
    if (!list || list.length === 0) continue
    groups.push({
      context: ctx,
      label: CONTEXT_DISPLAY_LABELS[ctx] ?? ctx,
      bindings: list
    })
  }
  return groups
}

/**
 * Partition shortcut groups into 1 or 2 balanced visual columns for compact `?` display.
 */
export function buildShortcutOverlayColumns(
  groups: ReadonlyArray<ShortcutGroup>,
  columnCount: 1 | 2 = 2
): ReadonlyArray<ReadonlyArray<ShortcutGroup>> {
  if (columnCount === 1 || groups.length <= 1) {
    return [groups]
  }
  const left: Array<ShortcutGroup> = []
  const right: Array<ShortcutGroup> = []
  let leftWeight = 0
  let rightWeight = 0
  for (const group of groups) {
    const weight = group.bindings.length + 1
    if (leftWeight <= rightWeight) {
      left.push(group)
      leftWeight += weight
    } else {
      right.push(group)
      rightWeight += weight
    }
  }
  return [left, right]
}

function getFallbackDefaultBindings(): ReadonlyArray<KeybindingSpec> {
  return DEFAULT_KEYBINDINGS.map((b) => ({ ...b, source: "default" as const }))
}

export function createShortcutOverlayState(
  options: CreateShortcutOverlayOptions = {}
): ShortcutOverlayState {
  const liveBindings =
    options.bindings ?? options.dispatcher?.getBindings() ?? getFallbackDefaultBindings()
  const liveWarnings = options.warnings ?? options.dispatcher?.getWarnings() ?? []
  const activeContext = options.activeContext ?? options.dispatcher?.getActiveContext() ?? "composer"
  const groups = groupKeybindingsForOverlay(liveBindings, options.contexts, options.dispatcher)
  return {
    groups,
    warnings: liveWarnings,
    activeContext,
    scrollOffset: 0,
    maxVisibleRows: Math.max(6, options.maxVisibleRows ?? 16),
    cols: Math.max(40, options.cols ?? 100),
    keybindingsPath: options.keybindingsPath ?? resolveKeybindingsFilePath()
  }
}

export class ShortcutOverlayController {
  private state: ShortcutOverlayState
  private readonly dispatcher?: KeymapDispatcher | undefined
  private readonly contexts?: ReadonlyArray<KeymapContext> | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: ShortcutOverlayResult) => void) | undefined

  constructor(options: CreateShortcutOverlayOptions = {}) {
    this.dispatcher = options.dispatcher
    this.contexts = options.contexts
    this.onChange = options.onChange
    this.onClose = options.onClose
    this.state = createShortcutOverlayState(options)
  }

  getState(): ShortcutOverlayState {
    return this.state
  }

  /**
   * Re-read live bindings & warnings from `KeymapDispatcher` (e.g. after hot-reload).
   */
  refreshFromDispatcher(): void {
    if (!this.dispatcher) return
    this.state = {
      ...this.state,
      groups: groupKeybindingsForOverlay(this.dispatcher.getBindings(), this.contexts, this.dispatcher),
      warnings: this.dispatcher.getWarnings(),
      activeContext: this.dispatcher.getActiveContext()
    }
    this.onChange?.()
  }

  resize(cols: number, rows: number): void {
    this.state = {
      ...this.state,
      cols: Math.max(40, Math.floor(cols)),
      maxVisibleRows: Math.max(6, Math.floor(rows) - 6)
    }
    this.onChange?.()
  }

  private close(action: ShortcutOverlayAction): ModalKeyResult<ShortcutOverlayResult> {
    const result: ShortcutOverlayResult = { action }
    this.onClose?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ShortcutOverlayResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (
      (key.ctrl && name === "c") ||
      name === "escape" ||
      name === "return" ||
      name === "kpenter" ||
      (!key.ctrl && !key.meta && (seq === "?" || seq === "q"))
    ) {
      return this.close("close")
    }

    if (name === "tab") {
      return this.close("open-help")
    }

    const totalLines = this.state.groups.reduce((acc, g) => acc + g.bindings.length + 1, 0)
    const maxOffset = Math.max(0, totalLines - this.state.maxVisibleRows)

    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.state = {
        ...this.state,
        scrollOffset: Math.min(maxOffset, this.state.scrollOffset + 1)
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.state = {
        ...this.state,
        scrollOffset: Math.max(0, this.state.scrollOffset - 1)
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createShortcutOverlayDescriptor(
  options: CreateShortcutOverlayOptions = {}
): {
  readonly controller: ShortcutOverlayController
  readonly descriptor: ModalOverlayDescriptor<ShortcutOverlayState, ShortcutOverlayResult>
} {
  const controller = new ShortcutOverlayController(options)
  const descriptor: ModalOverlayDescriptor<ShortcutOverlayState, ShortcutOverlayResult> = {
    id: "shortcut-overlay",
    kind: "shortcuts",
    title: "Keyboard Shortcuts",
    priority: "sheet",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (cols, rows) => controller.resize(cols, rows)
  }
  return { controller, descriptor }
}

/**
 * Render the compact `?` shortcut overlay into `container`.
 */
export function renderShortcutOverlay(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: ShortcutOverlayState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.border.promptActive
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const totalCount = state.groups.reduce((acc, g) => acc + g.bindings.length, 0)
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Keyboard Shortcuts"))} ${fg(theme.text.muted)(`· ${totalCount} active bindings (context: ${state.activeContext})`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const colCount: 1 | 2 = state.cols >= 84 ? 2 : 1
  const columns = buildShortcutOverlayColumns(state.groups, colCount)
  const columnsBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: colCount === 2 ? "row" : "column",
    gap: 2,
    marginTop: 1
  })

  for (const colGroups of columns) {
    const colBox = new BoxRenderable(renderer, {
      flexDirection: "column",
      flexGrow: 1
    })
    let rowsRendered = 0
    let skipped = 0
    for (const group of colGroups) {
      if (skipped < state.scrollOffset) {
        skipped += 1
      } else if (rowsRendered < state.maxVisibleRows) {
        colBox.add(
          new TextRenderable(renderer, {
            content: t`${bold(fg(theme.text.secondary)(group.label))}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        rowsRendered += 1
      }

      for (const b of group.bindings) {
        if (skipped < state.scrollOffset) {
          skipped += 1
          continue
        }
        if (rowsRendered >= state.maxVisibleRows) break
        const keyCol = (b.formattedKey ?? b.key).padEnd(18)
        const userTag = b.source === "user" ? " [user]" : ""
        colBox.add(
          new TextRenderable(renderer, {
            content: t`  ${bold(fg(b.source === "user" ? theme.feedback.info : theme.text.accent)(keyCol))} ${fg(theme.text.primary)(b.description)}${fg(theme.text.subtle)(userTag)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        rowsRendered += 1
      }
      if (rowsRendered >= state.maxVisibleRows) break
    }
    columnsBox.add(colBox)
  }

  container.add(columnsBox)

  if (state.warnings.length > 0) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.feedback.warning)(`! ${state.warnings.length} keybinding warning(s) in ${state.keybindingsPath}`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(SHORTCUT_OVERLAY_HINTS),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}

// ---------------------------------------------------------------------------
// 2. 3-Tab `/help` Modal (`General | Commands | Custom Commands`)
// ---------------------------------------------------------------------------

export type HelpTabId = "general" | "commands" | "custom"

export interface HelpGeneralItem {
  readonly kind: "tip" | "keybinding"
  readonly key: string
  readonly label: string
  readonly detail: string
  readonly context?: KeymapContext | undefined
  readonly source?: "default" | "user" | undefined
}

export interface HelpCustomEntry {
  readonly name: string
  readonly kind: "command" | "skill"
  readonly description: string
  readonly scope: "workspace" | "global"
  readonly argumentHint?: string | undefined
  readonly filePath: string
}

export type HelpModalResult =
  | { readonly action: "close" }
  | { readonly action: "run-command"; readonly commandName: string }

export interface HelpModalState {
  readonly tabs: ReadonlyArray<ModalTabSpec<HelpTabId>>
  readonly activeTabId: HelpTabId
  readonly searchQuery: string
  readonly generalItems: ReadonlyArray<HelpGeneralItem>
  readonly commands: ReadonlyArray<CommandDescriptor>
  readonly customEntries: ReadonlyArray<HelpCustomEntry>
  readonly filteredGeneral: ReadonlyArray<HelpGeneralItem>
  readonly filteredCommands: ReadonlyArray<CommandDescriptor>
  readonly filteredCustom: ReadonlyArray<HelpCustomEntry>
  readonly warnings: ReadonlyArray<KeybindingWarning>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly keybindingsPath: string
}

export interface CreateHelpModalOptions {
  readonly initialTab?: HelpTabId | undefined
  readonly initialQuery?: string | undefined
  readonly dispatcher?: KeymapDispatcher | undefined
  readonly bindings?: ReadonlyArray<KeybindingSpec> | undefined
  readonly warnings?: ReadonlyArray<KeybindingWarning> | undefined
  readonly commands?: ReadonlyArray<CommandDescriptor> | undefined
  readonly customCommands?: ReadonlyArray<DiscoveredCustomCommand> | undefined
  readonly skills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  readonly customEntries?: ReadonlyArray<HelpCustomEntry> | undefined
  readonly maxVisibleRows?: number | undefined
  readonly keybindingsPath?: string | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: HelpModalResult) => void) | undefined
}

const GENERAL_QUICK_TIPS: ReadonlyArray<HelpGeneralItem> = [
  { kind: "tip", key: "Enter", label: "Send / steer", detail: "Submit prompt immediately (steers active turn mid-chain)" },
  { kind: "tip", key: "Option+Enter", label: "Queue message", detail: "Queue prompt to run after the current turn finishes" },
  { kind: "tip", key: "Shift+Enter / \\+Enter", label: "Newline", detail: "Insert multiline newline without submitting" },
  { kind: "tip", key: "!command", label: "Bash escape", detail: "Run a local shell command immediately into context" },
  { kind: "tip", key: "@path", label: "Mention file/dir", detail: "Autocomplete files, directories, agents, or MCP resources" },
  { kind: "tip", key: "/command", label: "Slash command", detail: "Open slash command autocomplete or execute a command" },
  { kind: "tip", key: "Esc+Esc", label: "Rewind", detail: "Open visual checkpoint & file-diff rewind modal" },
  { kind: "tip", key: "Alt+[/]", label: "Transcript block focus", detail: "Navigate tool cards/groups; Enter/Space cycles expansion; Esc returns to composer" },
  { kind: "tip", key: "?", label: "Quick shortcuts", detail: "Toggle compact keyboard shortcut overlay when input is empty" }
]

const HELP_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab/Shift+Tab", label: "switch tab" },
  { key: "Type", label: "search" },
  { key: "↑↓", label: "navigate" },
  { key: "Enter", label: "select", emphasized: true },
  { key: "Esc", label: "clear/close" }
]

function buildGeneralItems(
  bindings: ReadonlyArray<KeybindingSpec>,
  dispatcher?: KeymapDispatcher
): ReadonlyArray<HelpGeneralItem> {
  const fmtOptions = buildKeymapFormatOptions()
  const catalog = dispatcher?.getShortcutCatalog(fmtOptions)
  const seen = new Set<string>()
  const bindingItems: Array<HelpGeneralItem> = []
  for (const b of bindings) {
    const dedupeKey = `${b.context}:${b.command}`
    if (catalog && seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const formatted = catalog?.get(b.command)?.all ?? b.key
    bindingItems.push({
      kind: "keybinding",
      key: formatted,
      label: b.description,
      detail: `${b.context} · ${b.command}`,
      context: b.context,
      source: b.source
    })
  }
  return [...GENERAL_QUICK_TIPS, ...bindingItems]
}

function buildCustomEntries(options: CreateHelpModalOptions): ReadonlyArray<HelpCustomEntry> {
  if (options.customEntries) return options.customEntries
  const entries: Array<HelpCustomEntry> = []
  for (const cmd of options.customCommands ?? []) {
    entries.push({
      name: cmd.name,
      kind: "command",
      description: cmd.description,
      scope: cmd.scope === "global" ? "global" : "workspace",
      ...(cmd.argumentHint ? { argumentHint: cmd.argumentHint } : {}),
      filePath: cmd.filePath
    })
  }
  for (const skill of options.skills ?? []) {
    if (skill.userInvocable === false) continue
    entries.push({
      name: skill.name,
      kind: "skill",
      description: skill.description,
      scope: skill.scope === "global" ? "global" : "workspace",
      ...(skill.argumentHint ? { argumentHint: skill.argumentHint } : {}),
      filePath: skill.skillPath
    })
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

function matchesTokens(haystack: string, tokens: ReadonlyArray<string>): boolean {
  if (tokens.length === 0) return true
  const lower = haystack.toLowerCase()
  return tokens.every((tok) => lower.includes(tok))
}

function filterHelpCollections(
  query: string,
  generalItems: ReadonlyArray<HelpGeneralItem>,
  commands: ReadonlyArray<CommandDescriptor>,
  customEntries: ReadonlyArray<HelpCustomEntry>
): {
  readonly filteredGeneral: ReadonlyArray<HelpGeneralItem>
  readonly filteredCommands: ReadonlyArray<CommandDescriptor>
  readonly filteredCustom: ReadonlyArray<HelpCustomEntry>
} {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => tok.length > 0)

  if (tokens.length === 0) {
    return {
      filteredGeneral: generalItems,
      filteredCommands: commands,
      filteredCustom: customEntries
    }
  }

  return {
    filteredGeneral: generalItems.filter((item) =>
      matchesTokens(`${item.key} ${item.label} ${item.detail} ${item.context ?? ""}`, tokens)
    ),
    filteredCommands: commands.filter((cmd) =>
      matchesTokens(
        `/${cmd.name} ${(cmd.aliases ?? []).join(" ")} ${cmd.description} ${cmd.argumentHint ?? ""} ${cmd.kind}`,
        tokens
      )
    ),
    filteredCustom: customEntries.filter((entry) =>
      matchesTokens(
        `/${entry.name} ${entry.kind} ${entry.description} ${entry.scope} ${entry.filePath}`,
        tokens
      )
    )
  }
}

function buildHelpTabs(
  generalCount: number,
  commandsCount: number,
  customCount: number
): ReadonlyArray<ModalTabSpec<HelpTabId>> {
  return [
    { id: "general", label: "General", badge: String(generalCount) },
    { id: "commands", label: "Commands", badge: String(commandsCount) },
    { id: "custom", label: "Custom Commands", badge: String(customCount) }
  ]
}

export function createHelpModalState(options: CreateHelpModalOptions = {}): HelpModalState {
  const liveBindings =
    options.bindings ?? options.dispatcher?.getBindings() ?? getFallbackDefaultBindings()
  const warnings = options.warnings ?? options.dispatcher?.getWarnings() ?? []
  const generalItems = buildGeneralItems(liveBindings, options.dispatcher)
  const commands = options.commands ?? BUILTIN_COMMANDS
  const customEntries = buildCustomEntries(options)
  const searchQuery = options.initialQuery ?? ""
  const filtered = filterHelpCollections(searchQuery, generalItems, commands, customEntries)

  return {
    tabs: buildHelpTabs(
      filtered.filteredGeneral.length,
      filtered.filteredCommands.length,
      filtered.filteredCustom.length
    ),
    activeTabId: options.initialTab ?? "general",
    searchQuery,
    generalItems,
    commands,
    customEntries,
    ...filtered,
    warnings,
    selectedIndex: 0,
    scrollOffset: 0,
    maxVisibleRows: Math.max(5, options.maxVisibleRows ?? 12),
    keybindingsPath: options.keybindingsPath ?? resolveKeybindingsFilePath()
  }
}

export class HelpModalController {
  private state: HelpModalState
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: HelpModalResult) => void) | undefined

  constructor(options: CreateHelpModalOptions = {}) {
    this.state = createHelpModalState(options)
    this.onChange = options.onChange
    this.onClose = options.onClose
  }

  getState(): HelpModalState {
    return this.state
  }

  getTabbedFrame(): TabbedModalFrame<HelpTabId> {
    return {
      title: "Help",
      subtitle:
        this.state.searchQuery.length > 0
          ? `Filter: "${this.state.searchQuery}"`
          : "Search shortcuts, built-in commands & custom commands",
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: HELP_MODAL_HINTS,
      scrollOffset: this.state.scrollOffset
    }
  }

  getActiveListLength(): number {
    switch (this.state.activeTabId) {
      case "general":
        return this.state.filteredGeneral.length
      case "commands":
        return this.state.filteredCommands.length
      case "custom":
        return this.state.filteredCustom.length
    }
  }

  private clampWindow(
    nextIndex: number,
    total: number
  ): { readonly selectedIndex: number; readonly scrollOffset: number } {
    if (total === 0) return { selectedIndex: 0, scrollOffset: 0 }
    const clamped = Math.max(0, Math.min(total - 1, nextIndex))
    const visible = this.state.maxVisibleRows
    const maxOffset = Math.max(0, total - visible)
    let offset = Math.max(0, Math.min(maxOffset, this.state.scrollOffset))
    if (clamped < offset) {
      offset = clamped
    } else if (clamped >= offset + visible) {
      offset = clamped - visible + 1
    }
    return { selectedIndex: clamped, scrollOffset: offset }
  }

  setActiveTab(tabId: HelpTabId): void {
    this.state = {
      ...this.state,
      activeTabId: tabId,
      selectedIndex: 0,
      scrollOffset: 0
    }
    this.onChange?.()
  }

  setSearchQuery(query: string): void {
    const filtered = filterHelpCollections(
      query,
      this.state.generalItems,
      this.state.commands,
      this.state.customEntries
    )
    this.state = {
      ...this.state,
      searchQuery: query,
      ...filtered,
      tabs: buildHelpTabs(
        filtered.filteredGeneral.length,
        filtered.filteredCommands.length,
        filtered.filteredCustom.length
      ),
      selectedIndex: 0,
      scrollOffset: 0
    }
    this.onChange?.()
  }

  resize(_cols: number, rows: number): void {
    this.state = {
      ...this.state,
      maxVisibleRows: Math.max(5, Math.min(20, Math.floor(rows) - 10))
    }
    this.onChange?.()
  }

  private close(result: HelpModalResult): ModalKeyResult<HelpModalResult> {
    this.onClose?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<HelpModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return this.close({ action: "close" })
    }

    if (name === "escape") {
      if (this.state.searchQuery.length > 0) {
        this.setSearchQuery("")
        return { handled: true, redraw: true }
      }
      return this.close({ action: "close" })
    }

    if (name === "tab") {
      const next = cycleModalTab(this.state.tabs, this.state.activeTabId, key.shift ? -1 : 1)
      this.setActiveTab(next)
      return { handled: true, redraw: true }
    }

    if (
      (name === "left" || name === "right") &&
      this.state.searchQuery.length === 0
    ) {
      const next = cycleModalTab(
        this.state.tabs,
        this.state.activeTabId,
        name === "right" ? 1 : -1
      )
      this.setActiveTab(next)
      return { handled: true, redraw: true }
    }

    const total = this.getActiveListLength()

    if (name === "up") {
      if (total > 0) {
        const next = this.clampWindow(this.state.selectedIndex - 1, total)
        this.state = { ...this.state, ...next }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "down") {
      if (total > 0) {
        const next = this.clampWindow(this.state.selectedIndex + 1, total)
        this.state = { ...this.state, ...next }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "pageup") {
      if (total > 0) {
        const next = this.clampWindow(
          this.state.selectedIndex - this.state.maxVisibleRows,
          total
        )
        this.state = { ...this.state, ...next }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "pagedown") {
      if (total > 0) {
        const next = this.clampWindow(
          this.state.selectedIndex + this.state.maxVisibleRows,
          total
        )
        this.state = { ...this.state, ...next }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "kpenter") {
      if (this.state.activeTabId === "commands") {
        const selected = this.state.filteredCommands[this.state.selectedIndex]
        if (selected) {
          return this.close({ action: "run-command", commandName: selected.name })
        }
      } else if (this.state.activeTabId === "custom") {
        const selected = this.state.filteredCustom[this.state.selectedIndex]
        if (selected) {
          return this.close({ action: "run-command", commandName: selected.name })
        }
      }
      return this.close({ action: "close" })
    }

    if (key.ctrl && name === "u") {
      if (this.state.searchQuery.length > 0) {
        this.setSearchQuery("")
      }
      return { handled: true, redraw: true }
    }

    if (name === "backspace") {
      if (this.state.searchQuery.length > 0) {
        this.setSearchQuery(this.state.searchQuery.slice(0, -1))
      }
      return { handled: true, redraw: true }
    }

    // Live search typing
    if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " " && seq <= "~") {
      this.setSearchQuery(`${this.state.searchQuery}${seq}`)
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createHelpModalDescriptor(
  options: CreateHelpModalOptions = {}
): {
  readonly controller: HelpModalController
  readonly descriptor: ModalOverlayDescriptor<HelpModalState, HelpModalResult>
} {
  const controller = new HelpModalController(options)
  const descriptor: ModalOverlayDescriptor<HelpModalState, HelpModalResult> = {
    id: "help-modal",
    kind: "help",
    title: "Help",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (cols, rows) => controller.resize(cols, rows)
  }
  return { controller, descriptor }
}

/**
 * Render the 3-tab `/help` modal (`General | Commands | Custom Commands`) into `container`.
 */
export function renderHelpModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: HelpModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.text.accent
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  // Title + Tab Strip
  const tabHeaderParts = state.tabs.map((tab) => {
    const label = `${tab.label}${tab.badge !== undefined ? ` (${tab.badge})` : ""}`
    return tab.id === state.activeTabId
      ? `[${label}]`
      : ` ${label} `
  })
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Help"))}  ${fg(theme.text.primary)(tabHeaderParts.join("  "))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Live search bar
  container.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.muted)("Search: ")}${state.searchQuery.length > 0 ? bold(fg(theme.text.primary)(`${state.searchQuery}▌`)) : fg(theme.text.subtle)("type to filter…")}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Tab body
  if (state.activeTabId === "general") {
    const items = state.filteredGeneral
    if (items.length === 0) {
      container.add(
        new TextRenderable(renderer, {
          content: `No shortcuts or tips matching "${state.searchQuery}".`,
          fg: theme.text.muted,
          width: "100%",
          marginTop: 1
        })
      )
    } else {
      const slice = items.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
      for (let i = 0; i < slice.length; i += 1) {
        const idx = state.scrollOffset + i
        const item = slice[i]!
        const isSelected = idx === state.selectedIndex
        const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const keyCol = item.key.padEnd(22)
        const badge = item.source === "user" ? " [user]" : ""
        container.add(
          new TextRenderable(renderer, {
            content: isSelected
              ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.accent)(keyCol))} ${bold(fg(theme.text.primary)(item.label))} ${fg(theme.text.muted)(`· ${item.detail}${badge}`)}`
              : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(keyCol)} ${fg(theme.text.primary)(item.label)} ${fg(theme.text.subtle)(`· ${item.detail}${badge}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else if (state.activeTabId === "commands") {
    const items = state.filteredCommands
    if (items.length === 0) {
      container.add(
        new TextRenderable(renderer, {
          content: `No built-in commands matching "${state.searchQuery}".`,
          fg: theme.text.muted,
          width: "100%",
          marginTop: 1
        })
      )
    } else {
      const slice = items.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
      for (let i = 0; i < slice.length; i += 1) {
        const idx = state.scrollOffset + i
        const cmd = slice[i]!
        const isSelected = idx === state.selectedIndex
        const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const namePart = `/${cmd.name}${cmd.argumentHint ? ` ${cmd.argumentHint}` : ""}`.padEnd(26)
        const aliasPart =
          cmd.aliases && cmd.aliases.length > 0
            ? ` (aliases: ${cmd.aliases.map((a) => `/${a}`).join(", ")})`
            : ""
        container.add(
          new TextRenderable(renderer, {
            content: isSelected
              ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.accent)(namePart))} ${bold(fg(theme.text.primary)(cmd.description))}${fg(theme.text.subtle)(aliasPart)}`
              : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(namePart)} ${fg(theme.text.secondary)(cmd.description)}${fg(theme.text.subtle)(aliasPart)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else {
    const items = state.filteredCustom
    if (items.length === 0) {
      const emptyMsg =
        state.customEntries.length === 0
          ? "No custom commands or skills discovered (.psionic/commands/, ~/.openagents/psionic-code/commands/, or SKILL.md)."
          : `No custom commands or skills matching "${state.searchQuery}".`
      container.add(
        new TextRenderable(renderer, {
          content: emptyMsg,
          fg: theme.text.muted,
          width: "100%",
          marginTop: 1,
          wrapMode: "word"
        })
      )
    } else {
      const slice = items.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
      for (let i = 0; i < slice.length; i += 1) {
        const idx = state.scrollOffset + i
        const entry = slice[i]!
        const isSelected = idx === state.selectedIndex
        const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const namePart = `/${entry.name}${entry.argumentHint ? ` ${entry.argumentHint}` : ""}`.padEnd(24)
        const scopeBadge = entry.scope
        container.add(
          new TextRenderable(renderer, {
            content: isSelected
              ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.syntax.type)(namePart))} ${bold(fg(theme.text.primary)(entry.description))} ${fg(theme.text.muted)(`[${entry.kind} · ${scopeBadge}]`)}`
              : t`${fg(theme.text.muted)(pointer)}${fg(theme.syntax.type)(namePart)} ${fg(theme.text.secondary)(entry.description)} ${fg(theme.text.subtle)(`[${entry.kind} · ${scopeBadge}]`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  }

  // Warnings (if any)
  if (state.warnings.length > 0 && state.activeTabId === "general") {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.feedback.warning)(`! ${state.warnings.length} keybinding warning(s) — inspect ${state.keybindingsPath}`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  // Footer hints
  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(HELP_MODAL_HINTS),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
