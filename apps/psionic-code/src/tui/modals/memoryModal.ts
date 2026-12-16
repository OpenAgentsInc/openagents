/**
 * Layer 7 — Tabbed `/memory` Instruction Hierarchy & Auto-Memory Manager Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Displays the loaded instruction & memory hierarchy (`CLAUDE.md`, `AGENTS.md`,
 * `PSIONIC.md`, user/project/nested instruction files, and auto-memory markdown files)
 * with estimated token size badges, open-in-`$EDITOR` action, and auto-memory toggle.
 */
import fs from "node:fs"
import path from "node:path"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  LARGE_INSTRUCTION_ADVISORY_CHARS,
  type DiscoveredInstructionFile,
  type InstructionScope
} from "../../chat/instructions.ts"
import { PSIONIC_GLYPHS, formatCompactTokenCount } from "../layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type MemoryModalTabId = "hierarchy" | "auto"

export type MemoryEntryCategory = "managed" | "user" | "project" | "nested" | "auto"

export interface MemoryFileItem {
  readonly id: string
  readonly label: string
  readonly filePath: string
  readonly category: MemoryEntryCategory
  readonly exists: boolean
  readonly bytes: number
  readonly estimatedTokens: number
  readonly largeAdvisory: boolean
  readonly preview?: string | undefined
}

export type MemoryModalResult =
  | { readonly action: "close" }
  | { readonly action: "open-editor"; readonly entry: MemoryFileItem }
  | { readonly action: "toggle-auto-memory"; readonly enabled: boolean }
  | { readonly action: "reload" }

export interface MemoryModalState {
  readonly activeTabId: MemoryModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<MemoryModalTabId>>
  readonly hierarchyEntries: ReadonlyArray<MemoryFileItem>
  readonly autoMemoryEntries: ReadonlyArray<MemoryFileItem>
  readonly autoMemoryEnabled: boolean
  readonly autoMemoryDir?: string | undefined
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly totalTokens: number
  readonly notice?: string | undefined
}

export interface CreateMemoryModalOptions {
  readonly hierarchyEntries?: ReadonlyArray<MemoryFileItem> | undefined
  readonly instructionFiles?: ReadonlyArray<DiscoveredInstructionFile> | undefined
  readonly autoMemoryEntries?: ReadonlyArray<MemoryFileItem> | undefined
  readonly autoMemoryDir?: string | undefined
  readonly autoMemoryEnabled?: boolean | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly initialTab?: MemoryModalTabId | undefined
  readonly maxVisibleRows?: number | undefined
  readonly onOpenInEditor?: ((entry: MemoryFileItem) => void) | undefined
  readonly onToggleAutoMemory?: ((enabled: boolean) => void) | undefined
  readonly onReload?: (() => void) | undefined
  readonly onClose?: ((result: MemoryModalResult | undefined) => void) | undefined
}

export function estimateTokensFromChars(charCount: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0
  return Math.max(1, Math.ceil(charCount / 4))
}

function mapInstructionScope(scope: InstructionScope): MemoryEntryCategory {
  if (scope === "workspace") return "project"
  return scope
}

export function statMemoryFile(
  filePath: string,
  meta: {
    readonly id?: string | undefined
    readonly label?: string | undefined
    readonly category: MemoryEntryCategory
  }
): MemoryFileItem {
  let exists = false
  let bytes = 0
  let estimatedTokens = 0
  let largeAdvisory = false
  let preview: string | undefined

  try {
    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath)
      if (stat.isFile()) {
        exists = true
        bytes = stat.size
        const content = fs.readFileSync(filePath, "utf8")
        estimatedTokens = estimateTokensFromChars(content.length)
        largeAdvisory = content.length >= LARGE_INSTRUCTION_ADVISORY_CHARS
        preview = content
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .slice(0, 2)
          .join(" · ")
          .slice(0, 140)
      }
    }
  } catch {
    // Non-fatal unreadable file
  }

  return {
    id: meta.id ?? `${meta.category}:${filePath}`,
    label: meta.label ?? path.basename(filePath),
    filePath,
    category: meta.category,
    exists,
    bytes,
    estimatedTokens,
    largeAdvisory,
    ...(preview ? { preview } : {})
  }
}

export function buildMemoryHierarchyEntries(options: {
  readonly instructionFiles?: ReadonlyArray<DiscoveredInstructionFile> | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
}): ReadonlyArray<MemoryFileItem> {
  const entries: Array<MemoryFileItem> = []
  const seen = new Set<string>()

  for (const file of options.instructionFiles ?? []) {
    const abs = path.resolve(file.filePath)
    if (seen.has(abs)) continue
    seen.add(abs)
    const chars = file.content.length
    entries.push({
      id: `${file.scope}:${abs}`,
      label: file.relativePath || path.basename(abs),
      filePath: abs,
      category: mapInstructionScope(file.scope),
      exists: true,
      bytes: Buffer.byteLength(file.content, "utf8"),
      estimatedTokens: estimateTokensFromChars(chars),
      largeAdvisory: chars >= LARGE_INSTRUCTION_ADVISORY_CHARS,
      preview: file.content
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .slice(0, 2)
        .join(" · ")
        .slice(0, 140)
    })
  }

  // Always offer canonical editable slots if not already discovered so user can launch $EDITOR
  const canonicalSlots: Array<{ readonly filePath: string; readonly label: string; readonly category: MemoryEntryCategory }> = []
  if (options.homeDir) {
    canonicalSlots.push({
      filePath: path.join(options.homeDir, ".openagents", "psionic-code", "AGENTS.md"),
      label: "User AGENTS.md",
      category: "user"
    })
  }
  if (options.cwd) {
    canonicalSlots.push(
      { filePath: path.join(options.cwd, "AGENTS.md"), label: "Project AGENTS.md", category: "project" },
      { filePath: path.join(options.cwd, "CLAUDE.md"), label: "Project CLAUDE.md", category: "project" }
    )
  }

  for (const slot of canonicalSlots) {
    const abs = path.resolve(slot.filePath)
    if (seen.has(abs)) continue
    seen.add(abs)
    entries.push(statMemoryFile(abs, { label: slot.label, category: slot.category }))
  }

  return entries
}

export function scanAutoMemoryEntries(autoMemoryDir: string | undefined): ReadonlyArray<MemoryFileItem> {
  if (!autoMemoryDir || !fs.existsSync(autoMemoryDir)) return []
  try {
    const names = fs
      .readdirSync(autoMemoryDir)
      .filter((n) => n.endsWith(".md") || n.endsWith(".jsonl"))
      .sort()
    return names.map((name) =>
      statMemoryFile(path.join(autoMemoryDir, name), {
        label: name,
        category: "auto"
      })
    )
  } catch {
    return []
  }
}

export function buildMemoryModalTabs(
  hierarchyCount: number,
  autoCount: number
): ReadonlyArray<ModalTabSpec<MemoryModalTabId>> {
  return [
    { id: "hierarchy", label: "Memory Hierarchy", badge: String(hierarchyCount) },
    { id: "auto", label: "Auto Memory", badge: String(autoCount) }
  ]
}

export function getMemoryModalHints(state: MemoryModalState): ReadonlyArray<ModalActionHint> {
  return [
    { key: "Tab/←→", label: "tabs" },
    { key: "↑↓", label: "select" },
    { key: "Enter/e", label: "open in $EDITOR", emphasized: true },
    { key: "a", label: `auto-memory: ${state.autoMemoryEnabled ? "on" : "off"}` },
    { key: "r", label: "reload" },
    { key: "Esc", label: "close" }
  ]
}

export class MemoryModalController {
  private state: MemoryModalState
  private readonly callbacks: CreateMemoryModalOptions

  constructor(options: CreateMemoryModalOptions = {}) {
    this.callbacks = options
    const hierarchyEntries =
      options.hierarchyEntries ??
      buildMemoryHierarchyEntries({
        instructionFiles: options.instructionFiles,
        cwd: options.cwd,
        homeDir: options.homeDir
      })
    const autoMemoryEntries =
      options.autoMemoryEntries ?? scanAutoMemoryEntries(options.autoMemoryDir)
    const totalTokens = [...hierarchyEntries, ...autoMemoryEntries].reduce(
      (sum, item) => sum + item.estimatedTokens,
      0
    )

    this.state = {
      activeTabId: options.initialTab ?? "hierarchy",
      tabs: buildMemoryModalTabs(hierarchyEntries.length, autoMemoryEntries.length),
      hierarchyEntries,
      autoMemoryEntries,
      autoMemoryEnabled: options.autoMemoryEnabled ?? true,
      autoMemoryDir: options.autoMemoryDir,
      selectedIndex: 0,
      scrollOffset: 0,
      maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 10),
      totalTokens
    }
  }

  getState(): MemoryModalState {
    return this.state
  }

  getActiveEntries(): ReadonlyArray<MemoryFileItem> {
    return this.state.activeTabId === "hierarchy"
      ? this.state.hierarchyEntries
      : this.state.autoMemoryEntries
  }

  getFrame(): TabbedModalFrame<MemoryModalTabId> {
    return {
      title: "Memory & Instructions",
      subtitle: `~${formatCompactTokenCount(this.state.totalTokens)} tok total · auto-memory ${this.state.autoMemoryEnabled ? "on" : "off"}`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getMemoryModalHints(this.state),
      scrollOffset: this.state.scrollOffset
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<MemoryModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return { handled: true, close: true, result: { action: "close" } }
    }
    if (name === "escape") {
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (name === "tab" || name === "left" || name === "right") {
      const dir: 1 | -1 = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.state = { ...this.state, activeTabId: nextTab, selectedIndex: 0, scrollOffset: 0 }
      return { handled: true, redraw: true }
    }

    const items = this.getActiveEntries()
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      if (items.length > 0) {
        const nextIdx = (this.state.selectedIndex - 1 + items.length) % items.length
        this.state = { ...this.state, selectedIndex: nextIdx }
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      if (items.length > 0) {
        const nextIdx = (this.state.selectedIndex + 1) % items.length
        this.state = { ...this.state, selectedIndex: nextIdx }
      }
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && (seq === "a" || name === "space" || seq === " ")) {
      const nextEnabled = !this.state.autoMemoryEnabled
      this.state = {
        ...this.state,
        autoMemoryEnabled: nextEnabled,
        notice: `Auto-memory ${nextEnabled ? "enabled" : "disabled"}.`
      }
      this.callbacks.onToggleAutoMemory?.(nextEnabled)
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "r") {
      this.callbacks.onReload?.()
      this.state = { ...this.state, notice: "Reloaded memory & instruction files." }
      return { handled: true, redraw: true }
    }

    const selected = items[this.state.selectedIndex]
    if (
      selected &&
      (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && seq === "e"))
    ) {
      this.callbacks.onOpenInEditor?.(selected)
      return { handled: true, close: true, result: { action: "open-editor", entry: selected } }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "memory-modal"
  ): ModalOverlayDescriptor<MemoryModalState, MemoryModalResult> {
    return {
      id,
      kind: "memory-modal",
      title: "Memory & Instructions",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createMemoryModalDescriptor(
  options: CreateMemoryModalOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: MemoryModalController
  readonly descriptor: ModalOverlayDescriptor<MemoryModalState, MemoryModalResult>
} {
  const controller = new MemoryModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

export function renderMemoryModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: MemoryModalState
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

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Memory & Instructions"))}  ${fg(theme.text.muted)(`~${formatCompactTokenCount(state.totalTokens)} tok · auto-memory ${state.autoMemoryEnabled ? "on" : "off"}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const tabBar = state.tabs
    .map((tab) => {
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      return tab.id === state.activeTabId ? `[${label}]` : ` ${label} `
    })
    .join("  ")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(tabBar))}`,
      width: "100%",
      height: 1,
      truncate: true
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

  const items =
    state.activeTabId === "hierarchy" ? state.hierarchyEntries : state.autoMemoryEntries
  if (items.length === 0) {
    listBox.add(
      new TextRenderable(renderer, {
        content:
          state.activeTabId === "auto"
            ? `No auto-memory files yet${state.autoMemoryDir ? ` (${state.autoMemoryDir})` : ""}.`
            : "No instruction files discovered.",
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
    )
  } else {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!
      const selected = i === state.selectedIndex
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const tokenBadge = item.exists
        ? `[~${formatCompactTokenCount(item.estimatedTokens)} tok${item.largeAdvisory ? " !" : ""}]`
        : "[new]"
      const badgeColor = !item.exists
        ? theme.text.muted
        : item.largeAdvisory
          ? theme.feedback.warning
          : theme.feedback.info
      listBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(badgeColor)(tokenBadge)} ${bold(fg(selected ? theme.text.primary : theme.text.secondary)(item.label))} ${fg(theme.text.muted)(`(${item.category}) ${item.filePath}`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      if (selected && item.preview) {
        listBox.add(
          new TextRenderable(renderer, {
            content: `    ${item.preview}`,
            fg: theme.text.secondary,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  }
  container.add(listBox)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice,
        fg: theme.feedback.info,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getMemoryModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
