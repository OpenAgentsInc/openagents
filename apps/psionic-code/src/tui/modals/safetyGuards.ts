/**
 * Layer 7 — Four Core Safety, Policy & Lifecycle Guard Dialogs.
 *
 * Built on `ModalOverlayDescriptor` from `modalPrimitives.ts` with
 * `priority: "blocking"` and `dismissible: false`:
 * 1. `BypassPermissionsDialog` — explicit red warning before entering `bypassPermissions`
 * 2. `InvalidSettingsDialog` — lists malformed JSON/schema `SettingsWarning`s + recovery choices
 * 3. `MCPServerMultiselectDialog` — approve/reject newly discovered project `.mcp.json` servers
 * 4. `WorktreeExitDialog` — warns on dirty git worktree with Keep / Discard / Cancel choices
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { SettingsWarning } from "../../runtime/settingsCascade.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

// ============================================================================
// 1. BypassPermissionsDialog
// ============================================================================

export type BypassPermissionsAction = "cancel" | "confirm"

export interface BypassPermissionsOption {
  readonly index: number
  readonly action: BypassPermissionsAction
  readonly label: string
  readonly description: string
}

export interface BypassPermissionsDialogState {
  readonly currentMode: string
  readonly cwd?: string | undefined
  readonly options: ReadonlyArray<BypassPermissionsOption>
  readonly selectedIndex: number
}

export interface BypassPermissionsDialogResult {
  readonly confirmed: boolean
  readonly action: BypassPermissionsAction
}

export interface CreateBypassPermissionsDialogOptions {
  readonly currentMode?: string | undefined
  readonly cwd?: string | undefined
  readonly onResolve?: ((result: BypassPermissionsDialogResult) => void) | undefined
}

export const BYPASS_PERMISSIONS_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "select" },
  { key: "1-2", label: "quick pick" },
  { key: "Enter", label: "confirm", emphasized: true },
  { key: "Esc", label: "cancel" }
]

export function buildBypassPermissionsOptions(
  currentMode: string
): ReadonlyArray<BypassPermissionsOption> {
  return [
    {
      index: 1,
      action: "cancel",
      label: `No, stay in '${currentMode}' mode`,
      description: "Keep tool approval prompts active (recommended)"
    },
    {
      index: 2,
      action: "confirm",
      label: "Yes, enable bypassPermissions",
      description:
        "Execute all file edits, writes, and unrestricted bash commands without prompting"
    }
  ]
}

export class BypassPermissionsDialogController {
  private state: BypassPermissionsDialogState
  private readonly onResolve?: ((result: BypassPermissionsDialogResult) => void) | undefined

  constructor(options: CreateBypassPermissionsDialogOptions = {}) {
    const currentMode = options.currentMode?.trim() || "default"
    this.onResolve = options.onResolve
    this.state = {
      currentMode,
      cwd: options.cwd,
      options: buildBypassPermissionsOptions(currentMode),
      selectedIndex: 0
    }
  }

  getState(): BypassPermissionsDialogState {
    return this.state
  }

  private resolve(action: BypassPermissionsAction): ModalKeyResult<BypassPermissionsDialogResult> {
    const result: BypassPermissionsDialogResult = {
      confirmed: action === "confirm",
      action
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<BypassPermissionsDialogResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    if ((key.ctrl && name === "c") || name === "escape") {
      return this.resolve("cancel")
    }
    const count = this.state.options.length
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.state = { ...this.state, selectedIndex: (this.state.selectedIndex - 1 + count) % count }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.state = { ...this.state, selectedIndex: (this.state.selectedIndex + 1) % count }
      return { handled: true, redraw: true }
    }
    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (digit === "1") {
      this.state = { ...this.state, selectedIndex: 0 }
      return this.resolve("cancel")
    }
    if (digit === "2") {
      this.state = { ...this.state, selectedIndex: 1 }
      return this.resolve("confirm")
    }
    if (name === "return" || name === "kpenter") {
      const opt = this.state.options[this.state.selectedIndex] ?? this.state.options[0]!
      return this.resolve(opt.action)
    }
    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "bypass-permissions-dialog"
  ): ModalOverlayDescriptor<BypassPermissionsDialogState, BypassPermissionsDialogResult> {
    return {
      id,
      kind: "bypass-permissions-dialog",
      title: "WARNING: Bypass Permissions Mode",
      priority: "blocking",
      dismissible: false,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) this.onResolve?.(result)
      }
    }
  }
}

export function createBypassPermissionsDialogDescriptor(
  options: CreateBypassPermissionsDialogOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: BypassPermissionsDialogController
  readonly descriptor: ModalOverlayDescriptor<
    BypassPermissionsDialogState,
    BypassPermissionsDialogResult
  >
} {
  const controller = new BypassPermissionsDialogController(options)
  return { controller, descriptor: controller.toModalDescriptor(options.id) }
}

export function renderBypassPermissionsDialog(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: BypassPermissionsDialogState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }
  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.feedback.error
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.feedback.error)("WARNING: Enter bypassPermissions mode?"))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(
    new TextRenderable(renderer, {
      content:
        "All tool approvals, file writes, and unsandboxed full-access bash commands will run automatically without confirmation.",
      fg: theme.text.primary,
      width: "100%",
      wrapMode: "word"
    })
  )
  if (state.cwd) {
    container.add(
      new TextRenderable(renderer, {
        content: `Workspace: ${state.cwd}`,
        fg: theme.text.muted,
        width: "100%",
        truncate: true
      })
    )
  }

  for (let i = 0; i < state.options.length; i += 1) {
    const opt = state.options[i]!
    const selected = i === state.selectedIndex
    const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const labelColor =
      opt.action === "confirm"
        ? selected
          ? theme.feedback.error
          : theme.feedback.warning
        : selected
          ? theme.text.primary
          : theme.text.secondary
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(labelColor)(`[${opt.index}] ${opt.label}`))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(
      new TextRenderable(renderer, {
        content: `      ${opt.description}`,
        fg: theme.text.muted,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(BYPASS_PERMISSIONS_HINTS),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}

// ============================================================================
// 2. InvalidSettingsDialog
// ============================================================================

export type InvalidSettingsAction = "continue-defaults" | "open-editor" | "reset-file" | "exit"

export interface InvalidSettingsOption {
  readonly index: number
  readonly action: InvalidSettingsAction
  readonly label: string
  readonly description: string
}

export interface InvalidSettingsDialogState {
  readonly warnings: ReadonlyArray<SettingsWarning>
  readonly options: ReadonlyArray<InvalidSettingsOption>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleErrors: number
}

export interface InvalidSettingsDialogResult {
  readonly action: InvalidSettingsAction
  readonly targetFilePath?: string | undefined
}

export interface CreateInvalidSettingsDialogOptions {
  readonly warnings: ReadonlyArray<SettingsWarning>
  readonly maxVisibleErrors?: number | undefined
  readonly onResolve?: ((result: InvalidSettingsDialogResult) => void) | undefined
}

export const INVALID_SETTINGS_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "select recovery" },
  { key: "PgUp/PgDn", label: "scroll errors" },
  { key: "1-4", label: "quick pick" },
  { key: "Enter", label: "confirm", emphasized: true },
  { key: "Esc", label: "exit" }
]

export function buildInvalidSettingsOptions(
  firstFilePath: string | undefined
): ReadonlyArray<InvalidSettingsOption> {
  const list: Array<InvalidSettingsOption> = [
    {
      index: 1,
      action: "continue-defaults",
      label: "Continue with defaults (skip invalid settings)",
      description: "Ignore malformed layers for this session without modifying disk files"
    }
  ]
  if (firstFilePath) {
    list.push(
      {
        index: 2,
        action: "open-editor",
        label: "Open invalid settings file in $EDITOR",
        description: `Edit ${firstFilePath} to fix JSON or schema errors`
      },
      {
        index: 3,
        action: "reset-file",
        label: "Back up & reset malformed settings file",
        description: "Move broken file to a .bak backup and write a clean empty settings object"
      }
    )
  }
  list.push({
    index: list.length + 1,
    action: "exit",
    label: "Exit Psionic Code",
    description: "Quit now and fix settings manually"
  })
  return list
}

export class InvalidSettingsDialogController {
  private state: InvalidSettingsDialogState
  private readonly onResolve?: ((result: InvalidSettingsDialogResult) => void) | undefined

  constructor(options: CreateInvalidSettingsDialogOptions) {
    this.onResolve = options.onResolve
    const warnings = [...options.warnings]
    const firstFile = warnings.find((w) => w.filePath)?.filePath
    this.state = {
      warnings,
      options: buildInvalidSettingsOptions(firstFile),
      selectedIndex: 0,
      scrollOffset: 0,
      maxVisibleErrors: Math.max(3, options.maxVisibleErrors ?? 6)
    }
  }

  getState(): InvalidSettingsDialogState {
    return this.state
  }

  private resolve(action: InvalidSettingsAction): ModalKeyResult<InvalidSettingsDialogResult> {
    const targetFilePath = this.state.warnings.find((w) => w.filePath)?.filePath
    const result: InvalidSettingsDialogResult = {
      action,
      ...(targetFilePath ? { targetFilePath } : {})
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<InvalidSettingsDialogResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    if ((key.ctrl && name === "c") || name === "escape") {
      return this.resolve("exit")
    }
    const count = this.state.options.length
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.state = { ...this.state, selectedIndex: (this.state.selectedIndex - 1 + count) % count }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.state = { ...this.state, selectedIndex: (this.state.selectedIndex + 1) % count }
      return { handled: true, redraw: true }
    }
    const maxScroll = Math.max(0, this.state.warnings.length - this.state.maxVisibleErrors)
    if (name === "pageup" && maxScroll > 0) {
      this.state = {
        ...this.state,
        scrollOffset: Math.max(0, this.state.scrollOffset - this.state.maxVisibleErrors)
      }
      return { handled: true, redraw: true }
    }
    if (name === "pagedown" && maxScroll > 0) {
      this.state = {
        ...this.state,
        scrollOffset: Math.min(maxScroll, this.state.scrollOffset + this.state.maxVisibleErrors)
      }
      return { handled: true, redraw: true }
    }
    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (/^[1-9]$/.test(digit)) {
      const idx = Number.parseInt(digit, 10) - 1
      const opt = this.state.options[idx]
      if (opt) {
        this.state = { ...this.state, selectedIndex: idx }
        return this.resolve(opt.action)
      }
    }
    if (name === "return" || name === "kpenter") {
      const opt = this.state.options[this.state.selectedIndex] ?? this.state.options[0]!
      return this.resolve(opt.action)
    }
    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "invalid-settings-dialog"
  ): ModalOverlayDescriptor<InvalidSettingsDialogState, InvalidSettingsDialogResult> {
    return {
      id,
      kind: "invalid-settings-dialog",
      title: "Invalid Settings Detected",
      priority: "blocking",
      dismissible: false,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) this.onResolve?.(result)
      }
    }
  }
}

export function createInvalidSettingsDialogDescriptor(
  options: CreateInvalidSettingsDialogOptions & { readonly id?: string | undefined }
): {
  readonly controller: InvalidSettingsDialogController
  readonly descriptor: ModalOverlayDescriptor<
    InvalidSettingsDialogState,
    InvalidSettingsDialogResult
  >
} {
  const controller = new InvalidSettingsDialogController(options)
  return { controller, descriptor: controller.toModalDescriptor(options.id) }
}

export function renderInvalidSettingsDialog(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: InvalidSettingsDialogState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }
  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.feedback.warning
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.feedback.warning)(`Invalid Settings Detected (${state.warnings.length})`))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const errBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })
  const visible = state.warnings.slice(
    state.scrollOffset,
    state.scrollOffset + state.maxVisibleErrors
  )
  for (const warn of visible) {
    const pathPart = warn.filePath ? ` ${warn.filePath}` : ""
    const fieldPart = warn.field ? ` (${warn.field})` : ""
    errBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.feedback.error)(`[${warn.code}]`))} ${fg(theme.text.primary)(`${warn.layer}${pathPart}${fieldPart}`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    errBox.add(
      new TextRenderable(renderer, {
        content: `  ${warn.message}`,
        fg: theme.text.secondary,
        width: "100%",
        wrapMode: "word"
      })
    )
  }
  container.add(errBox)

  for (let i = 0; i < state.options.length; i += 1) {
    const opt = state.options[i]!
    const selected = i === state.selectedIndex
    const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(selected ? theme.text.primary : theme.text.secondary)(`[${opt.index}] ${opt.label}`))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(INVALID_SETTINGS_HINTS),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}

// ============================================================================
// 3. MCPServerMultiselectDialog
// ============================================================================

export interface MCPServerCandidate {
  readonly name: string
  readonly transport: "stdio" | "http" | "sse"
  readonly target: string
  readonly sourcePath: string
  readonly preselected?: boolean | undefined
}

export interface MCPServerMultiselectState {
  readonly configPath: string
  readonly servers: ReadonlyArray<MCPServerCandidate>
  readonly approvedNames: ReadonlyArray<string>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
}

export interface MCPServerMultiselectResult {
  readonly action: "confirm" | "reject-all"
  readonly approved: ReadonlyArray<string>
  readonly rejected: ReadonlyArray<string>
}

export interface CreateMCPServerMultiselectOptions {
  readonly configPath?: string | undefined
  readonly servers: ReadonlyArray<MCPServerCandidate>
  readonly maxVisibleRows?: number | undefined
  readonly onResolve?: ((result: MCPServerMultiselectResult) => void) | undefined
}

export const MCP_MULTISELECT_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "navigate" },
  { key: "Space", label: "toggle approve", emphasized: true },
  { key: "a/n", label: "all / none" },
  { key: "Enter", label: "save choices", emphasized: true },
  { key: "Esc", label: "reject all" }
]

export class MCPServerMultiselectDialogController {
  private state: MCPServerMultiselectState
  private readonly onResolve?: ((result: MCPServerMultiselectResult) => void) | undefined

  constructor(options: CreateMCPServerMultiselectOptions) {
    this.onResolve = options.onResolve
    const servers = [...options.servers]
    const approvedNames = servers.filter((s) => s.preselected === true).map((s) => s.name)
    this.state = {
      configPath: options.configPath ?? ".mcp.json",
      servers,
      approvedNames,
      selectedIndex: 0,
      scrollOffset: 0,
      maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 8)
    }
  }

  getState(): MCPServerMultiselectState {
    return this.state
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<MCPServerMultiselectResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if ((key.ctrl && name === "c") || name === "escape") {
      const result: MCPServerMultiselectResult = {
        action: "reject-all",
        approved: [],
        rejected: this.state.servers.map((s) => s.name)
      }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    const count = this.state.servers.length
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      if (count > 0) {
        this.state = { ...this.state, selectedIndex: (this.state.selectedIndex - 1 + count) % count }
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      if (count > 0) {
        this.state = { ...this.state, selectedIndex: (this.state.selectedIndex + 1) % count }
      }
      return { handled: true, redraw: true }
    }

    if (name === "space" || seq === " ") {
      const focused = this.state.servers[this.state.selectedIndex]
      if (focused) {
        const has = this.state.approvedNames.includes(focused.name)
        const nextApproved = has
          ? this.state.approvedNames.filter((n) => n !== focused.name)
          : [...this.state.approvedNames, focused.name]
        this.state = { ...this.state, approvedNames: nextApproved }
      }
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq.toLowerCase() === "a") {
      this.state = { ...this.state, approvedNames: this.state.servers.map((s) => s.name) }
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && seq.toLowerCase() === "n") {
      this.state = { ...this.state, approvedNames: [] }
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "kpenter") {
      const approvedSet = new Set(this.state.approvedNames)
      const approved = this.state.servers.filter((s) => approvedSet.has(s.name)).map((s) => s.name)
      const rejected = this.state.servers.filter((s) => !approvedSet.has(s.name)).map((s) => s.name)
      const result: MCPServerMultiselectResult = { action: "confirm", approved, rejected }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "mcp-server-multiselect-dialog"
  ): ModalOverlayDescriptor<MCPServerMultiselectState, MCPServerMultiselectResult> {
    return {
      id,
      kind: "mcp-server-multiselect-dialog",
      title: "Approve Project MCP Servers",
      priority: "blocking",
      dismissible: false,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) this.onResolve?.(result)
      }
    }
  }
}

export function createMCPServerMultiselectDialogDescriptor(
  options: CreateMCPServerMultiselectOptions & { readonly id?: string | undefined }
): {
  readonly controller: MCPServerMultiselectDialogController
  readonly descriptor: ModalOverlayDescriptor<MCPServerMultiselectState, MCPServerMultiselectResult>
} {
  const controller = new MCPServerMultiselectDialogController(options)
  return { controller, descriptor: controller.toModalDescriptor(options.id) }
}

export function renderMCPServerMultiselectDialog(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: MCPServerMultiselectState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }
  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.feedback.warning
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.feedback.warning)(`New Project MCP Servers Discovered (${state.servers.length})`))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(
    new TextRenderable(renderer, {
      content: `Select which servers from ${state.configPath} to approve (${state.approvedNames.length}/${state.servers.length} selected):`,
      fg: theme.text.secondary,
      width: "100%",
      wrapMode: "word"
    })
  )

  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })
  for (let i = 0; i < state.servers.length; i += 1) {
    const srv = state.servers[i]!
    const selected = i === state.selectedIndex
    const checked = state.approvedNames.includes(srv.name)
    const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    listBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(checked ? theme.feedback.success : theme.text.muted)(checked ? "[x]" : "[ ]")} ${bold(fg(selected ? theme.text.primary : theme.text.secondary)(srv.name))} ${fg(theme.text.muted)(`[${srv.transport}] ${srv.target}`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
  container.add(listBox)

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(MCP_MULTISELECT_HINTS),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}

// ============================================================================
// 4. WorktreeExitDialog
// ============================================================================

export type WorktreeExitChoice = "keep" | "discard" | "cancel"

export interface WorktreeExitOption {
  readonly index: number
  readonly choice: WorktreeExitChoice
  readonly label: string
  readonly description: string
}

export interface WorktreeExitDialogState {
  readonly worktreePath: string
  readonly branchLabel: string
  readonly diffSummary: string
  readonly statusLines: ReadonlyArray<string>
  readonly options: ReadonlyArray<WorktreeExitOption>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleStatusLines: number
}

export interface WorktreeExitDialogResult {
  readonly choice: WorktreeExitChoice
  readonly worktreePath: string
}

export interface CreateWorktreeExitDialogOptions {
  readonly worktreePath: string
  readonly branchLabel: string
  readonly diffSummary?: string | undefined
  readonly statusLines: ReadonlyArray<string>
  readonly maxVisibleStatusLines?: number | undefined
  readonly onResolve?: ((result: WorktreeExitDialogResult) => void) | undefined
}

export const WORKTREE_EXIT_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "select" },
  { key: "1-3", label: "quick pick" },
  { key: "Enter", label: "confirm", emphasized: true },
  { key: "Esc", label: "cancel" }
]

export function buildWorktreeExitOptions(): ReadonlyArray<WorktreeExitOption> {
  return [
    {
      index: 1,
      choice: "keep",
      label: "Keep worktree on disk",
      description: "Exit session while preserving the worktree branch and uncommitted edits"
    },
    {
      index: 2,
      choice: "discard",
      label: "Discard worktree and changes",
      description: "Permanently remove the temporary worktree and all uncommitted files"
    },
    {
      index: 3,
      choice: "cancel",
      label: "Cancel (stay in worktree)",
      description: "Return to the active session without exiting"
    }
  ]
}

export class WorktreeExitDialogController {
  private state: WorktreeExitDialogState
  private readonly onResolve?: ((result: WorktreeExitDialogResult) => void) | undefined

  constructor(options: CreateWorktreeExitDialogOptions) {
    this.onResolve = options.onResolve
    const statusLines = [...options.statusLines]
    this.state = {
      worktreePath: options.worktreePath,
      branchLabel: options.branchLabel,
      diffSummary:
        options.diffSummary?.trim() ||
        `${statusLines.length} modified/untracked ${statusLines.length === 1 ? "file" : "files"}`,
      statusLines,
      options: buildWorktreeExitOptions(),
      selectedIndex: 0,
      scrollOffset: 0,
      maxVisibleStatusLines: Math.max(3, options.maxVisibleStatusLines ?? 6)
    }
  }

  getState(): WorktreeExitDialogState {
    return this.state
  }

  private resolve(choice: WorktreeExitChoice): ModalKeyResult<WorktreeExitDialogResult> {
    const result: WorktreeExitDialogResult = {
      choice,
      worktreePath: this.state.worktreePath
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<WorktreeExitDialogResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    if ((key.ctrl && name === "c") || name === "escape") {
      return this.resolve("cancel")
    }
    const count = this.state.options.length
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.state = { ...this.state, selectedIndex: (this.state.selectedIndex - 1 + count) % count }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.state = { ...this.state, selectedIndex: (this.state.selectedIndex + 1) % count }
      return { handled: true, redraw: true }
    }
    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (digit === "1") return this.resolve("keep")
    if (digit === "2") return this.resolve("discard")
    if (digit === "3") return this.resolve("cancel")
    if (name === "return" || name === "kpenter") {
      const opt = this.state.options[this.state.selectedIndex] ?? this.state.options[0]!
      return this.resolve(opt.choice)
    }
    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "worktree-exit-dialog"
  ): ModalOverlayDescriptor<WorktreeExitDialogState, WorktreeExitDialogResult> {
    return {
      id,
      kind: "worktree-exit-dialog",
      title: "Uncommitted Changes in Git Worktree",
      priority: "blocking",
      dismissible: false,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) this.onResolve?.(result)
      }
    }
  }
}

export function createWorktreeExitDialogDescriptor(
  options: CreateWorktreeExitDialogOptions & { readonly id?: string | undefined }
): {
  readonly controller: WorktreeExitDialogController
  readonly descriptor: ModalOverlayDescriptor<WorktreeExitDialogState, WorktreeExitDialogResult>
} {
  const controller = new WorktreeExitDialogController(options)
  return { controller, descriptor: controller.toModalDescriptor(options.id) }
}

export function renderWorktreeExitDialog(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: WorktreeExitDialogState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }
  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.feedback.warning
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.feedback.warning)("Dirty Git Worktree — Choose Action"))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.muted)("Branch: ")}${bold(fg(theme.text.primary)(state.branchLabel))}  ${fg(theme.text.muted)(`(${state.diffSummary})`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(
    new TextRenderable(renderer, {
      content: `Worktree: ${state.worktreePath}`,
      fg: theme.text.muted,
      width: "100%",
      truncate: true
    })
  )

  if (state.statusLines.length > 0) {
    const statusBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1
    })
    const visible = state.statusLines.slice(
      state.scrollOffset,
      state.scrollOffset + state.maxVisibleStatusLines
    )
    for (const line of visible) {
      statusBox.add(
        new TextRenderable(renderer, {
          content: line,
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    if (state.statusLines.length > visible.length) {
      statusBox.add(
        new TextRenderable(renderer, {
          content: `… +${state.statusLines.length - visible.length} more files`,
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    }
    container.add(statusBox)
  }

  for (let i = 0; i < state.options.length; i += 1) {
    const opt = state.options[i]!
    const selected = i === state.selectedIndex
    const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const labelColor =
      opt.choice === "discard"
        ? selected
          ? theme.feedback.error
          : theme.feedback.warning
        : selected
          ? theme.text.primary
          : theme.text.secondary
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(labelColor)(`[${opt.index}] ${opt.label}`))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(
      new TextRenderable(renderer, {
        content: `      ${opt.description}`,
        fg: theme.text.muted,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(WORKTREE_EXIT_HINTS),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
