/**
 * Layer 7 — Interactive `/tasks` Background Task & Subagent Inspector Modal.
 *
 * Built on `src/tui/modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`).
 *
 * Features:
 * - Unified live list of background shells, subagents, workflows, MCP tasks, and cron jobs
 * - Filter tabs (`All | Running | Finished`) via `Tab` / `Shift+Tab` / `1`–`3`
 * - Live scrolling output tail preview (`PgUp`/`PgDn`, `[`/`]`, `Ctrl+U`/`Ctrl+D`, `f` follow toggle)
 * - `Enter` toggles expanded full-screen output tail detail view (`Esc` returns to list)
 * - `x` / `k` kill confirmation prompt (`y`/`Enter` confirms, `n`/`Esc` cancels)
 * - Safe bounded file tail reader for `TaskState.outputFile`
 */
import fs from "node:fs"
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type {
  BackgroundTaskKind,
  BackgroundTaskStatus,
  TaskState
} from "../contracts/sessionView.ts"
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
import { computeResumeWindow } from "./resumePicker.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type TasksModalTabId = "all" | "running" | "finished"

export type TasksModalEntryKind = BackgroundTaskKind | "subagent" | "cron"

export interface TasksModalEntry {
  readonly id: string
  readonly kind: TasksModalEntryKind
  readonly status: BackgroundTaskStatus
  readonly label: string
  readonly detail?: string | undefined
  readonly pid?: number | undefined
  readonly startedAt: number
  readonly finishedAt?: number | undefined
  readonly exitCode?: number | null | undefined
  readonly error?: string | undefined
  readonly outputFile?: string | undefined
  readonly outputLines?: ReadonlyArray<string> | undefined
  readonly model?: string | undefined
  readonly tokensUsed?: number | undefined
}

export interface TasksModalState {
  readonly activeTab: TasksModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<TasksModalTabId>>
  readonly entries: ReadonlyArray<TasksModalEntry>
  readonly selectedIndex: number
  readonly listScrollOffset: number
  readonly maxVisibleListRows: number
  readonly viewMode: "split" | "detail"
  readonly tailLines: ReadonlyArray<string>
  readonly tailScrollOffset: number
  readonly tailViewportLines: number
  readonly followOutput: boolean
  readonly pendingKillEntry?: TasksModalEntry | undefined
  readonly killedTaskIds: ReadonlyArray<string>
  readonly nowMs: number
  readonly notice?: string | undefined
}

export interface TasksModalResult {
  readonly closedBy: "escape" | "ctrl-c"
  readonly selectedTask?: TasksModalEntry | undefined
  readonly killedTaskIds: ReadonlyArray<string>
}

export interface CreateTasksModalOptions {
  readonly entries: ReadonlyArray<TasksModalEntry>
  readonly initialTab?: TasksModalTabId | undefined
  readonly maxVisibleListRows?: number | undefined
  readonly tailViewportLines?: number | undefined
  readonly nowMs?: number | undefined
  readonly loadOutputTail?: ((entry: TasksModalEntry) => ReadonlyArray<string>) | undefined
  readonly onKillTask?:
    | ((entry: TasksModalEntry) => boolean | void | Promise<boolean | void>)
    | undefined
  readonly onRefreshEntries?: (() => ReadonlyArray<TasksModalEntry>) | undefined
  readonly onClearFinished?: (() => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: TasksModalResult) => void) | undefined
}

const DEFAULT_MAX_TAIL_READ_BYTES = 32 * 1024
const DEFAULT_MAX_TAIL_LINES = 400

export function taskStateToModalEntry(task: TaskState): TasksModalEntry {
  const detail =
    task.kind === "local_bash"
      ? task.command
      : task.kind === "mcp_task"
        ? [task.serverName, task.toolName].filter(Boolean).join("/")
        : undefined
  return {
    id: task.id,
    kind: task.kind,
    status: task.status,
    label: task.label,
    ...(detail !== undefined ? { detail } : {}),
    ...(task.pid !== undefined ? { pid: task.pid } : {}),
    startedAt: task.startedAt,
    ...(task.finishedAt !== undefined ? { finishedAt: task.finishedAt } : {}),
    ...(task.exitCode !== undefined ? { exitCode: task.exitCode } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
    outputFile: task.outputFile
  }
}

/**
 * Safely read the trailing lines from a background task output file without
 * loading arbitrarily large files into memory.
 */
export function readBoundedTaskOutputTail(
  filePath: string,
  options: { readonly maxBytes?: number | undefined; readonly maxLines?: number | undefined } = {}
): ReadonlyArray<string> {
  const maxBytes = Math.max(512, options.maxBytes ?? DEFAULT_MAX_TAIL_READ_BYTES)
  const maxLines = Math.max(10, options.maxLines ?? DEFAULT_MAX_TAIL_LINES)
  try {
    if (!fs.existsSync(filePath)) return []
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size === 0) return []
    const readSize = Math.min(stat.size, maxBytes)
    const startOffset = Math.max(0, stat.size - readSize)
    const fd = fs.openSync(filePath, "r")
    try {
      const buf = Buffer.alloc(readSize)
      const bytesRead = fs.readSync(fd, buf, 0, readSize, startOffset)
      let text = buf.subarray(0, bytesRead).toString("utf8")
      if (startOffset > 0) {
        const firstNl = text.indexOf("\n")
        if (firstNl >= 0) text = text.slice(firstNl + 1)
      }
      const lines = text.replace(/\r\n/g, "\n").split("\n")
      if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop()
      }
      return lines.length > maxLines ? lines.slice(lines.length - maxLines) : lines
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return []
  }
}

export function formatTaskElapsed(
  startedAt: number,
  finishedAt: number | undefined,
  nowMs: number = Date.now()
): string {
  const end = finishedAt ?? nowMs
  const sec = Math.max(0, Math.floor((end - startedAt) / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m >= 60) {
    const h = Math.floor(m / 60)
    return `${h}h ${m % 60}m`
  }
  return m > 0 ? `${m}m ${s}s` : `${s}s`
}

function buildTasksTabs(
  entries: ReadonlyArray<TasksModalEntry>
): ReadonlyArray<ModalTabSpec<TasksModalTabId>> {
  const runningCount = entries.filter((e) => e.status === "running").length
  const finishedCount = entries.length - runningCount
  return [
    { id: "all", label: "All", badge: String(entries.length) },
    { id: "running", label: "Running", badge: String(runningCount) },
    { id: "finished", label: "Finished", badge: String(finishedCount) }
  ]
}

export function filterTasksByTab(
  entries: ReadonlyArray<TasksModalEntry>,
  tab: TasksModalTabId
): ReadonlyArray<TasksModalEntry> {
  if (tab === "running") return entries.filter((e) => e.status === "running")
  if (tab === "finished") return entries.filter((e) => e.status !== "running")
  return entries
}

function defaultLoadTail(entry: TasksModalEntry | undefined): ReadonlyArray<string> {
  if (!entry) return []
  if (entry.outputLines !== undefined) return entry.outputLines
  if (entry.outputFile) return readBoundedTaskOutputTail(entry.outputFile)
  return []
}

function computeBottomTailOffset(lineCount: number, viewportLines: number): number {
  return Math.max(0, lineCount - Math.max(1, viewportLines))
}

export function createTasksModalState(options: CreateTasksModalOptions): TasksModalState {
  const activeTab = options.initialTab ?? "all"
  const tailViewportLines = Math.max(3, options.tailViewportLines ?? 8)
  const visible = filterTasksByTab(options.entries, activeTab)
  const first = visible[0]
  const tailLines = first
    ? (options.loadOutputTail ? options.loadOutputTail(first) : defaultLoadTail(first))
    : []
  return {
    activeTab,
    tabs: buildTasksTabs(options.entries),
    entries: options.entries,
    selectedIndex: 0,
    listScrollOffset: 0,
    maxVisibleListRows: Math.max(3, options.maxVisibleListRows ?? 7),
    viewMode: "split",
    tailLines,
    tailScrollOffset: computeBottomTailOffset(tailLines.length, tailViewportLines),
    tailViewportLines,
    followOutput: true,
    pendingKillEntry: undefined,
    killedTaskIds: [],
    nowMs: options.nowMs ?? Date.now(),
    notice: undefined
  }
}

const TASKS_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "filter" },
  { key: "↑/↓", label: "select" },
  { key: "Enter", label: "expand output" },
  { key: "PgUp/PgDn", label: "scroll tail" },
  { key: "x/k", label: "kill", emphasized: true },
  { key: "Esc", label: "close" }
]

export class TasksModalController {
  private state: TasksModalState
  private readonly loadOutputTail?: ((entry: TasksModalEntry) => ReadonlyArray<string>) | undefined
  private readonly onKillTask?:
    | ((entry: TasksModalEntry) => boolean | void | Promise<boolean | void>)
    | undefined
  private readonly onRefreshEntries?: (() => ReadonlyArray<TasksModalEntry>) | undefined
  private readonly onClearFinished?: (() => void) | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((result: TasksModalResult) => void) | undefined

  constructor(options: CreateTasksModalOptions) {
    this.state = createTasksModalState(options)
    this.loadOutputTail = options.loadOutputTail
    this.onKillTask = options.onKillTask
    this.onRefreshEntries = options.onRefreshEntries
    this.onClearFinished = options.onClearFinished
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): TasksModalState {
    return this.state
  }

  getVisibleEntries(): ReadonlyArray<TasksModalEntry> {
    return filterTasksByTab(this.state.entries, this.state.activeTab)
  }

  getSelectedEntry(): TasksModalEntry | undefined {
    return this.getVisibleEntries()[this.state.selectedIndex]
  }

  getTabbedFrame(): TabbedModalFrame<TasksModalTabId> {
    const runningCount = this.state.entries.filter((e) => e.status === "running").length
    return {
      title: "Background Tasks & Subagents",
      subtitle: `${runningCount} running · ${this.state.entries.length} total${this.state.followOutput ? " · follow" : ""}`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTab,
      hints: TASKS_MODAL_HINTS,
      scrollOffset: this.state.tailScrollOffset
    }
  }

  setViewportSizes(listRows: number, tailLines: number): void {
    const nextTailViewport = Math.max(3, tailLines)
    const nextTailOffset = this.state.followOutput
      ? computeBottomTailOffset(this.state.tailLines.length, nextTailViewport)
      : Math.min(
          this.state.tailScrollOffset,
          computeBottomTailOffset(this.state.tailLines.length, nextTailViewport)
        )
    this.state = {
      ...this.state,
      maxVisibleListRows: Math.max(3, listRows),
      tailViewportLines: nextTailViewport,
      tailScrollOffset: nextTailOffset
    }
  }

  private readTailForEntry(entry: TasksModalEntry | undefined): ReadonlyArray<string> {
    if (!entry) return []
    return this.loadOutputTail ? this.loadOutputTail(entry) : defaultLoadTail(entry)
  }

  /**
   * Refresh live entries and tail output (e.g., on interval tick or after killing a task).
   */
  refresh(nextEntries?: ReadonlyArray<TasksModalEntry>, nowMs: number = Date.now()): void {
    const entries = nextEntries ?? this.onRefreshEntries?.() ?? this.state.entries
    const visible = filterTasksByTab(entries, this.state.activeTab)
    const win = computeResumeWindow(
      visible.length,
      this.state.selectedIndex,
      this.state.listScrollOffset,
      this.state.maxVisibleListRows
    )
    const focused = visible[win.selectedIndex]
    const tailLines = this.readTailForEntry(focused)
    const maxTailOffset = computeBottomTailOffset(tailLines.length, this.state.tailViewportLines)
    const tailScrollOffset = this.state.followOutput
      ? maxTailOffset
      : Math.max(0, Math.min(maxTailOffset, this.state.tailScrollOffset))

    this.state = {
      ...this.state,
      entries,
      tabs: buildTasksTabs(entries),
      selectedIndex: win.selectedIndex,
      listScrollOffset: win.scrollOffset,
      tailLines,
      tailScrollOffset,
      nowMs
    }
    this.onChange?.()
  }

  private selectIndex(targetIndex: number): void {
    const visible = this.getVisibleEntries()
    const win = computeResumeWindow(
      visible.length,
      targetIndex,
      this.state.listScrollOffset,
      this.state.maxVisibleListRows
    )
    const focused = visible[win.selectedIndex]
    const tailLines = this.readTailForEntry(focused)
    this.state = {
      ...this.state,
      selectedIndex: win.selectedIndex,
      listScrollOffset: win.scrollOffset,
      tailLines,
      tailScrollOffset: computeBottomTailOffset(tailLines.length, this.state.tailViewportLines),
      followOutput: true,
      notice: undefined
    }
    this.onChange?.()
  }

  private scrollTailBy(deltaLines: number): void {
    const maxOffset = computeBottomTailOffset(
      this.state.tailLines.length,
      this.state.tailViewportLines
    )
    const nextOffset = Math.max(0, Math.min(maxOffset, this.state.tailScrollOffset + deltaLines))
    this.state = {
      ...this.state,
      tailScrollOffset: nextOffset,
      followOutput: nextOffset >= maxOffset
    }
    this.onChange?.()
  }

  private switchTab(nextTab: TasksModalTabId): void {
    const visible = filterTasksByTab(this.state.entries, nextTab)
    const first = visible[0]
    const tailLines = this.readTailForEntry(first)
    this.state = {
      ...this.state,
      activeTab: nextTab,
      selectedIndex: 0,
      listScrollOffset: 0,
      tailLines,
      tailScrollOffset: computeBottomTailOffset(tailLines.length, this.state.tailViewportLines),
      followOutput: true,
      pendingKillEntry: undefined,
      notice: undefined
    }
    this.onChange?.()
  }

  private close(closedBy: "escape" | "ctrl-c"): ModalKeyResult<TasksModalResult> {
    const result: TasksModalResult = {
      closedBy,
      selectedTask: this.getSelectedEntry(),
      killedTaskIds: this.state.killedTaskIds
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  private initiateKill(): void {
    const entry = this.getSelectedEntry()
    if (!entry) return
    if (entry.status !== "running") {
      this.state = {
        ...this.state,
        notice: `Task "${entry.label}" is already ${entry.status}.`
      }
      this.onChange?.()
      return
    }
    this.state = {
      ...this.state,
      pendingKillEntry: entry,
      notice: `Kill "${entry.label}" (${entry.id})? [y/Enter confirm · n/Esc cancel]`
    }
    this.onChange?.()
  }

  private confirmKill(entry: TasksModalEntry): void {
    void this.onKillTask?.(entry)
    const nextEntries = this.state.entries.map((item) =>
      item.id === entry.id
        ? { ...item, status: "stopped" as const, finishedAt: this.state.nowMs }
        : item
    )
    const nextKilled = this.state.killedTaskIds.includes(entry.id)
      ? this.state.killedTaskIds
      : [...this.state.killedTaskIds, entry.id]
    const visible = filterTasksByTab(nextEntries, this.state.activeTab)
    const win = computeResumeWindow(
      visible.length,
      this.state.selectedIndex,
      this.state.listScrollOffset,
      this.state.maxVisibleListRows
    )
    const focused = visible[win.selectedIndex]
    const tailLines = this.readTailForEntry(focused)
    this.state = {
      ...this.state,
      entries: nextEntries,
      tabs: buildTasksTabs(nextEntries),
      selectedIndex: win.selectedIndex,
      listScrollOffset: win.scrollOffset,
      tailLines,
      tailScrollOffset: computeBottomTailOffset(tailLines.length, this.state.tailViewportLines),
      pendingKillEntry: undefined,
      killedTaskIds: nextKilled,
      notice: `Stopped task "${entry.label}"`
    }
    this.onChange?.()
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<TasksModalResult> {
    const name = key.name ?? ""

    if (key.ctrl && name === "c") {
      return this.close("ctrl-c")
    }

    // Kill confirmation modal guard
    if (this.state.pendingKillEntry !== undefined) {
      const target = this.state.pendingKillEntry
      if (
        name === "return" ||
        name === "kpenter" ||
        (!key.ctrl && !key.meta && key.sequence?.toLowerCase() === "y")
      ) {
        this.confirmKill(target)
        return { handled: true, redraw: true }
      }
      if (name === "escape" || (!key.ctrl && !key.meta && key.sequence?.toLowerCase() === "n")) {
        this.state = { ...this.state, pendingKillEntry: undefined, notice: "Kill cancelled" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Escape: exit detail view back to split first, otherwise close
    if (name === "escape") {
      if (this.state.viewMode === "detail") {
        this.state = { ...this.state, viewMode: "split", notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return this.close("escape")
    }

    // Enter toggles full output detail view
    if (name === "return" || name === "kpenter") {
      if (!this.getSelectedEntry()) return { handled: true, redraw: false }
      const nextMode = this.state.viewMode === "detail" ? "split" : "detail"
      this.state = { ...this.state, viewMode: nextMode, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Kill task via `x` or `k`
    if (!key.ctrl && !key.meta && (key.sequence === "x" || key.sequence === "k")) {
      this.initiateKill()
      return { handled: true, redraw: true }
    }

    // Follow toggle via `f`
    if (!key.ctrl && !key.meta && key.sequence === "f") {
      const nextFollow = !this.state.followOutput
      const nextOffset = nextFollow
        ? computeBottomTailOffset(this.state.tailLines.length, this.state.tailViewportLines)
        : this.state.tailScrollOffset
      this.state = {
        ...this.state,
        followOutput: nextFollow,
        tailScrollOffset: nextOffset,
        notice: nextFollow ? "Following live output" : "Paused output follow"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Refresh via `r`
    if (!key.ctrl && !key.meta && key.sequence === "r") {
      this.refresh()
      this.state = { ...this.state, notice: "Refreshed task list & output" }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Clear finished tasks via `c`
    if (!key.ctrl && !key.meta && key.sequence === "c") {
      this.onClearFinished?.()
      const remaining = this.state.entries.filter((e) => e.status === "running")
      this.refresh(remaining)
      this.state = { ...this.state, notice: "Cleared finished tasks" }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Tab switching
    if (name === "tab") {
      this.switchTab(cycleModalTab(this.state.tabs, this.state.activeTab, key.shift ? -1 : 1))
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && (key.sequence === "1" || key.sequence === "2" || key.sequence === "3")) {
      const map: Record<string, TasksModalTabId> = {
        "1": "all",
        "2": "running",
        "3": "finished"
      }
      this.switchTab(map[key.sequence]!)
      return { handled: true, redraw: true }
    }

    // Output tail scrolling
    const pageStep = Math.max(1, this.state.tailViewportLines - 1)
    if (name === "pageup" || (key.ctrl && name === "u") || (!key.ctrl && !key.meta && key.sequence === "[")) {
      this.scrollTailBy(-pageStep)
      return { handled: true, redraw: true }
    }
    if (name === "pagedown" || (key.ctrl && name === "d") || (!key.ctrl && !key.meta && key.sequence === "]")) {
      this.scrollTailBy(pageStep)
      return { handled: true, redraw: true }
    }

    // Detail mode: ↑/↓/Home/End scroll output tail directly
    if (this.state.viewMode === "detail") {
      if (name === "up" || (key.ctrl && name === "p")) {
        this.scrollTailBy(-1)
        return { handled: true, redraw: true }
      }
      if (name === "down" || (key.ctrl && name === "n") || (!key.ctrl && !key.meta && key.sequence === "j")) {
        this.scrollTailBy(1)
        return { handled: true, redraw: true }
      }
      if (name === "home") {
        this.scrollTailBy(-this.state.tailLines.length)
        return { handled: true, redraw: true }
      }
      if (name === "end") {
        this.scrollTailBy(this.state.tailLines.length)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Split mode: ↑/↓ navigate task list
    if (name === "down" || (key.ctrl && name === "n") || (!key.ctrl && !key.meta && key.sequence === "j")) {
      this.selectIndex(this.state.selectedIndex + 1)
      return { handled: true, redraw: true }
    }
    if (name === "up" || (key.ctrl && name === "p")) {
      this.selectIndex(this.state.selectedIndex - 1)
      return { handled: true, redraw: true }
    }
    if (name === "home") {
      this.selectIndex(0)
      return { handled: true, redraw: true }
    }
    if (name === "end") {
      this.selectIndex(Math.max(0, this.getVisibleEntries().length - 1))
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createTasksModalDescriptor(
  options: CreateTasksModalOptions
): {
  readonly controller: TasksModalController
  readonly descriptor: ModalOverlayDescriptor<TasksModalState, TasksModalResult>
} {
  const controller = new TasksModalController(options)
  const descriptor: ModalOverlayDescriptor<TasksModalState, TasksModalResult> = {
    id: "tasks-modal",
    kind: "tasks",
    title: "Background Tasks & Subagents",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (_cols, rows) => {
      const listRows = Math.max(3, Math.floor((rows - 10) * 0.45))
      const tailRows = Math.max(3, rows - 10 - listRows)
      controller.setViewportSizes(listRows, tailRows)
    }
  }
  return { controller, descriptor }
}

function clearBox(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

function statusGlyph(status: BackgroundTaskStatus): string {
  switch (status) {
    case "running":
      return "▶"
    case "completed":
      return "✓"
    case "failed":
      return "×"
    case "stopped":
      return "■"
  }
}

export interface RenderTasksModalOptions {
  readonly controller: TasksModalController
  readonly viewportWidth: number
  readonly viewportHeight: number
}

export function renderTasksModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderTasksModalOptions
): void {
  clearBox(container)
  const state = options.controller.getState()
  const frame = options.controller.getTabbedFrame()
  const visibleEntries = options.controller.getVisibleEntries()
  const selected = options.controller.getSelectedEntry()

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

  const tabParts = frame.tabs.map((tab) => {
    const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
    return tab.id === frame.activeTabId
      ? bold(fg(theme.text.accent)(`[ ${label} ]`))
      : fg(theme.text.muted)(` ${label} `)
  })
  container.add(
    new TextRenderable(renderer, {
      content: new StyledText([bold(fg(theme.text.primary)("Tasks  ")), ...tabParts]),
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  if (state.viewMode === "split") {
    const listBox = new BoxRenderable(renderer, {
      width: "100%",
      flexShrink: 0,
      flexDirection: "column",
      marginTop: 1,
      paddingLeft: 1,
      paddingRight: 1
    })

    if (visibleEntries.length === 0) {
      listBox.add(
        new TextRenderable(renderer, {
          content: "  No background tasks or subagents in this view.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      const win = computeResumeWindow(
        visibleEntries.length,
        state.selectedIndex,
        state.listScrollOffset,
        state.maxVisibleListRows
      )
      const end = Math.min(visibleEntries.length, win.scrollOffset + state.maxVisibleListRows)
      for (let i = win.scrollOffset; i < end; i += 1) {
        const entry = visibleEntries[i]!
        const isSel = i === win.selectedIndex
        const prefix = isSel ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const glyph = statusGlyph(entry.status)
        const elapsed = formatTaskElapsed(entry.startedAt, entry.finishedAt, state.nowMs)
        const statusColor =
          entry.status === "running"
            ? theme.text.accent
            : entry.status === "completed"
              ? theme.feedback.success
              : entry.status === "failed"
                ? theme.feedback.error
                : theme.feedback.warning
        const meta = `[${entry.kind}] ${elapsed}${entry.pid ? ` · pid ${entry.pid}` : ""}`
        listBox.add(
          new TextRenderable(renderer, {
            content: t`${fg(isSel ? theme.text.accent : theme.text.muted)(prefix)}${fg(statusColor)(`${glyph} `)}${isSel ? bold(fg(theme.text.primary)(entry.label)) : fg(theme.text.secondary)(entry.label)} ${fg(theme.text.muted)(meta)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
    container.add(listBox)
  }

  // Output Tail Preview Pane
  const tailBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1,
    border: ["top"],
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingTop: 1,
    paddingLeft: 1,
    paddingRight: 1
  })

  const tailHeader = selected
    ? `Output tail: ${selected.label} (${state.tailLines.length} lines${state.followOutput ? " · following" : ""})`
    : "Output tail"
  tailBox.add(
    new TextRenderable(renderer, {
      content: new StyledText([bold(fg(theme.text.secondary)(tailHeader))]),
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const visibleTailCount =
    state.viewMode === "detail"
      ? Math.max(4, options.viewportHeight - 8)
      : state.tailViewportLines
  if (state.tailLines.length === 0) {
    tailBox.add(
      new TextRenderable(renderer, {
        content: "  (no output captured yet)",
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
    )
  } else {
    const start = Math.max(0, state.tailScrollOffset)
    const slice = state.tailLines.slice(start, start + visibleTailCount)
    for (const line of slice) {
      tailBox.add(
        new TextRenderable(renderer, {
          content: line.length > 0 ? line : " ",
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(tailBox)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: `  ${state.notice}`,
        fg: state.pendingKillEntry ? theme.feedback.error : theme.feedback.warning,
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
