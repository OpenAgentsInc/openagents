/**
 * Layer 7 — 2-Step Interactive Rewind / Checkpoint Modal (`Esc+Esc` / `/rewind`).
 *
 * Step 1 (`select-turn`): Scrollable turn timeline with live `+N -M` diff stats
 * computed via `TurnSnapshotStore.getDiffStatsSinceTurn()` and a virtual `"Current"`
 * marker at the bottom.
 * Step 2 (`select-action`): Per-file `+N -M` diff preview + 5 actions:
 *   1. Restore code and conversation (`both`)
 *   2. Restore conversation only (`conversation-only`)
 *   3. Restore code only (`code-only`)
 *   4. Summarize from here (`summarize`, optional inline focus note via `Tab`)
 *   5. Never mind (`cancel`)
 * Built on `modalPrimitives.ts` (`ModalOverlayDescriptor`).
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type {
  RewindSelector,
  TurnDiffStats,
  TurnSnapshotStoreView as TurnSnapshotStore,
  TurnSnapshotSummary
} from "../contracts/sessionView.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const DEFAULT_DOUBLE_ESC_WINDOW_MS = 450

/**
 * Lightweight double-`Esc` detector for opening `RewindModal` on `Esc+Esc`
 * when the composer is empty and idle.
 */
export class DoubleEscDetector {
  private readonly windowMs: number
  private readonly now: () => number
  private lastEscAtMs = 0

  constructor(options?: { readonly windowMs?: number | undefined; readonly now?: (() => number) | undefined }) {
    this.windowMs = Math.max(50, options?.windowMs ?? DEFAULT_DOUBLE_ESC_WINDOW_MS)
    this.now = options?.now ?? Date.now
  }

  /**
   * Record an `Esc` keypress. Returns `true` when this press completes a
   * double-`Esc` within `windowMs`, resetting the timer so a 3rd press doesn't
   * double-trigger.
   */
  recordEscape(nowMs?: number): boolean {
    const ts = nowMs ?? this.now()
    if (this.lastEscAtMs > 0 && ts - this.lastEscAtMs >= 0 && ts - this.lastEscAtMs <= this.windowMs) {
      this.lastEscAtMs = 0
      return true
    }
    this.lastEscAtMs = ts
    return false
  }

  reset(): void {
    this.lastEscAtMs = 0
  }
}

export type RewindModalStep = "select-turn" | "select-action"

export type RewindModalActionKind =
  | "both"
  | "conversation-only"
  | "code-only"
  | "summarize"
  | "cancel"

export interface RewindTurnTimelineItem {
  readonly snapshot: TurnSnapshotSummary
  readonly diffStats: TurnDiffStats
  readonly selector: RewindSelector
}

export interface RewindActionOption {
  readonly index: 1 | 2 | 3 | 4 | 5
  readonly action: RewindModalActionKind
  readonly label: string
  readonly description: string
  readonly disabled?: boolean | undefined
}

export interface RewindModalResult {
  readonly action: RewindModalActionKind
  readonly targetTurn?: TurnSnapshotSummary | undefined
  readonly selector?: RewindSelector | undefined
  readonly diffStats?: TurnDiffStats | undefined
  readonly summarizeNote?: string | undefined
}

export interface RewindModalState {
  readonly step: RewindModalStep
  readonly items: ReadonlyArray<RewindTurnTimelineItem>
  readonly selectedTurnIndex: number
  readonly turnScrollOffset: number
  readonly maxVisibleTurns: number
  readonly selectedActionIndex: number
  readonly actionOptions: ReadonlyArray<RewindActionOption>
  readonly showFilePreview: boolean
  readonly summarizeNoteMode: boolean
  readonly summarizeNoteBuffer: string
  readonly notice?: string | undefined
}

export interface CreateRewindModalOptions {
  readonly store?: TurnSnapshotStore | undefined
  readonly items?: ReadonlyArray<RewindTurnTimelineItem> | undefined
  readonly cwd?: string | undefined
  readonly maxVisibleTurns?: number | undefined
  readonly initialTurnNumber?: number | undefined
  readonly onResolve?: ((result: RewindModalResult) => void) | undefined
}

export function buildRewindTimelineItems(
  store: TurnSnapshotStore,
  cwd?: string
): ReadonlyArray<RewindTurnTimelineItem> {
  return store.listTurns().map((snapshot) => ({
    snapshot,
    diffStats: store.getDiffStatsSinceTurn(snapshot.turn, { cwd, inclusive: true }),
    selector: { kind: "turn-id", id: snapshot.id, turn: snapshot.turn }
  }))
}

export function buildRewindActionOptions(
  item: RewindTurnTimelineItem | undefined
): ReadonlyArray<RewindActionOption> {
  const hasCodeChanges = (item?.diffStats.filesChanged ?? 0) > 0
  const fileDetail = item
    ? hasCodeChanges
      ? `Reverts ${item.diffStats.summary} and rewinds chat`
      : "No file edits since this turn; rewinds chat"
    : "Reverts files and conversation"

  return [
    {
      index: 1,
      action: "both",
      label: "Restore code and conversation",
      description: fileDetail
    },
    {
      index: 2,
      action: "conversation-only",
      label: "Restore conversation only",
      description: "Rewind chat history while keeping current files on disk"
    },
    {
      index: 3,
      action: "code-only",
      label: "Restore code only",
      description: hasCodeChanges
        ? `Revert ${item!.diffStats.summary} on disk while keeping chat history`
        : "No file changes recorded since this turn",
      disabled: !hasCodeChanges
    },
    {
      index: 4,
      action: "summarize",
      label: "Summarize from here (Tab to add focus note)",
      description: "Compact turns from this point forward into a concise summary"
    },
    {
      index: 5,
      action: "cancel",
      label: "Never mind",
      description: "Close rewind without making any changes"
    }
  ]
}

export function createRewindModalState(options: CreateRewindModalOptions): RewindModalState {
  const items =
    options.items ?? (options.store ? buildRewindTimelineItems(options.store, options.cwd) : [])
  const maxVisibleTurns = Math.max(3, options.maxVisibleTurns ?? 8)

  let selectedTurnIndex = Math.max(0, items.length - 1)
  if (options.initialTurnNumber !== undefined) {
    const found = items.findIndex((item) => item.snapshot.turn === options.initialTurnNumber)
    if (found >= 0) {
      selectedTurnIndex = found
    }
  }
  const turnScrollOffset = Math.max(
    0,
    Math.min(Math.max(0, items.length - maxVisibleTurns), selectedTurnIndex - maxVisibleTurns + 1)
  )

  const selectedItem = items[selectedTurnIndex]
  return {
    step: "select-turn",
    items,
    selectedTurnIndex,
    turnScrollOffset,
    maxVisibleTurns,
    selectedActionIndex: 0,
    actionOptions: buildRewindActionOptions(selectedItem),
    showFilePreview: true,
    summarizeNoteMode: false,
    summarizeNoteBuffer: "",
    notice: undefined
  }
}

export class RewindModalController {
  private state: RewindModalState
  private readonly onResolve?: ((result: RewindModalResult) => void) | undefined

  constructor(options: CreateRewindModalOptions) {
    this.state = createRewindModalState(options)
    this.onResolve = options.onResolve
  }

  getState(): RewindModalState {
    return this.state
  }

  getSelectedTurnItem(): RewindTurnTimelineItem | undefined {
    return this.state.items[this.state.selectedTurnIndex]
  }

  private clampTurnWindow(nextIndex: number): {
    readonly selectedTurnIndex: number
    readonly turnScrollOffset: number
  } {
    const total = this.state.items.length
    if (total === 0) return { selectedTurnIndex: 0, turnScrollOffset: 0 }
    const clamped = Math.max(0, Math.min(total - 1, nextIndex))
    const visible = this.state.maxVisibleTurns
    const maxOffset = Math.max(0, total - visible)
    let offset = Math.max(0, Math.min(maxOffset, this.state.turnScrollOffset))
    if (clamped < offset) {
      offset = clamped
    } else if (clamped >= offset + visible) {
      offset = clamped - visible + 1
    }
    return { selectedTurnIndex: clamped, turnScrollOffset: offset }
  }

  private resolveAction(
    action: RewindModalActionKind,
    summarizeNote?: string
  ): ModalKeyResult<RewindModalResult> {
    if (action === "cancel") {
      const result: RewindModalResult = { action: "cancel" }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }
    const item = this.getSelectedTurnItem()
    const trimmedNote = summarizeNote?.trim()
    const result: RewindModalResult = {
      action,
      ...(item
        ? {
            targetTurn: item.snapshot,
            selector: item.selector,
            diffStats: item.diffStats
          }
        : {}),
      ...(trimmedNote && trimmedNote.length > 0 ? { summarizeNote: trimmedNote } : {})
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<RewindModalResult> {
    if (key.ctrl && key.name === "c") {
      return this.resolveAction("cancel")
    }

    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    // Step 1: Turn Timeline Selection
    if (this.state.step === "select-turn") {
      if (name === "escape") {
        return this.resolveAction("cancel")
      }
      if (this.state.items.length === 0) {
        if (name === "return" || name === "kpenter") {
          return this.resolveAction("cancel")
        }
        return { handled: true, redraw: false }
      }

      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        const win = this.clampTurnWindow(this.state.selectedTurnIndex - 1)
        this.state = { ...this.state, ...win, notice: undefined }
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        const win = this.clampTurnWindow(this.state.selectedTurnIndex + 1)
        this.state = { ...this.state, ...win, notice: undefined }
        return { handled: true, redraw: true }
      }
      if (name === "pageup") {
        const win = this.clampTurnWindow(
          this.state.selectedTurnIndex - this.state.maxVisibleTurns
        )
        this.state = { ...this.state, ...win, notice: undefined }
        return { handled: true, redraw: true }
      }
      if (name === "pagedown") {
        const win = this.clampTurnWindow(
          this.state.selectedTurnIndex + this.state.maxVisibleTurns
        )
        this.state = { ...this.state, ...win, notice: undefined }
        return { handled: true, redraw: true }
      }
      if (name === "home") {
        const win = this.clampTurnWindow(0)
        this.state = { ...this.state, ...win, notice: undefined }
        return { handled: true, redraw: true }
      }
      if (name === "end") {
        const win = this.clampTurnWindow(this.state.items.length - 1)
        this.state = { ...this.state, ...win, notice: undefined }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        const item = this.getSelectedTurnItem()
        if (!item) return this.resolveAction("cancel")
        this.state = {
          ...this.state,
          step: "select-action",
          selectedActionIndex: 0,
          actionOptions: buildRewindActionOptions(item),
          summarizeNoteMode: false,
          summarizeNoteBuffer: "",
          notice: undefined
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Step 2: Optional Summarize Focus Note Input
    if (this.state.summarizeNoteMode) {
      if (name === "escape") {
        this.state = {
          ...this.state,
          summarizeNoteMode: false,
          summarizeNoteBuffer: "",
          notice: undefined
        }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        return this.resolveAction("summarize", this.state.summarizeNoteBuffer)
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          summarizeNoteBuffer: this.state.summarizeNoteBuffer.slice(0, -1)
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          summarizeNoteBuffer: this.state.summarizeNoteBuffer + seq
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Step 2: Action Mode Selection
    if (name === "escape" || name === "backspace") {
      this.state = {
        ...this.state,
        step: "select-turn",
        notice: undefined
      }
      return { handled: true, redraw: true }
    }

    const optCount = this.state.actionOptions.length
    if ((name === "up" || (!key.ctrl && !key.meta && seq === "k")) && optCount > 0) {
      this.state = {
        ...this.state,
        selectedActionIndex: (this.state.selectedActionIndex - 1 + optCount) % optCount,
        notice: undefined
      }
      return { handled: true, redraw: true }
    }
    if ((name === "down" || (!key.ctrl && !key.meta && seq === "j")) && optCount > 0) {
      this.state = {
        ...this.state,
        selectedActionIndex: (this.state.selectedActionIndex + 1) % optCount,
        notice: undefined
      }
      return { handled: true, redraw: true }
    }

    // Toggle file diff preview list (`p`)
    if (!key.ctrl && !key.meta && seq.toLowerCase() === "p") {
      this.state = {
        ...this.state,
        showFilePreview: !this.state.showFilePreview
      }
      return { handled: true, redraw: true }
    }

    // `Tab` on "Summarize from here" opens inline focus note input
    if (name === "tab" && !key.ctrl && !key.meta) {
      const currentOpt = this.state.actionOptions[this.state.selectedActionIndex]
      if (currentOpt?.action === "summarize") {
        this.state = {
          ...this.state,
          summarizeNoteMode: true,
          summarizeNoteBuffer: "",
          notice: undefined
        }
        return { handled: true, redraw: true }
      }
      // Jump to summarize option and enter note mode
      const sumIdx = this.state.actionOptions.findIndex((o) => o.action === "summarize")
      if (sumIdx >= 0) {
        this.state = {
          ...this.state,
          selectedActionIndex: sumIdx,
          summarizeNoteMode: true,
          summarizeNoteBuffer: "",
          notice: undefined
        }
        return { handled: true, redraw: true }
      }
    }

    // Explicit digit shortcuts `1`-`5`
    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (/^[1-5]$/.test(digit)) {
      const idx = Number.parseInt(digit, 10) - 1
      const opt = this.state.actionOptions[idx]
      if (opt) {
        if (opt.disabled) {
          this.state = {
            ...this.state,
            notice: "No file changes recorded since this turn — choose another restore mode."
          }
          return { handled: true, redraw: true }
        }
        return this.resolveAction(opt.action)
      }
    }

    if (name === "return" || name === "kpenter") {
      const opt = this.state.actionOptions[this.state.selectedActionIndex]
      if (!opt) return this.resolveAction("cancel")
      if (opt.disabled) {
        this.state = {
          ...this.state,
          notice: "No file changes recorded since this turn — choose another restore mode."
        }
        return { handled: true, redraw: true }
      }
      return this.resolveAction(opt.action)
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(id = "rewind-modal"): ModalOverlayDescriptor<
    RewindModalState,
    RewindModalResult
  > {
    return {
      id,
      kind: "rewind-modal",
      title: "Rewind Session",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) {
          this.onResolve?.(result)
        }
      }
    }
  }
}

export function createRewindModalDescriptor(
  options: CreateRewindModalOptions & { readonly id?: string | undefined }
): {
  readonly controller: RewindModalController
  readonly descriptor: ModalOverlayDescriptor<RewindModalState, RewindModalResult>
} {
  const controller = new RewindModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

const STEP_1_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "select turn" },
  { key: "Enter", label: "choose action", emphasized: true },
  { key: "Esc", label: "cancel" }
]

const STEP_2_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/1-5", label: "choose" },
  { key: "Enter", label: "confirm", emphasized: true },
  { key: "Tab", label: "summarize note" },
  { key: "p", label: "toggle files" },
  { key: "Esc", label: "back" }
]

function formatFileStatusGlyph(status: TurnDiffStats["files"][number]["status"]): string {
  switch (status) {
    case "created":
      return "A"
    case "deleted":
      return "D"
    case "modified":
      return "M"
    case "binary":
      return "B"
    case "unchanged":
      return "·"
  }
}

/**
 * Render the 2-step OpenTUI `<RewindModal>` overlay inside `container`.
 */
export function renderRewindModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: RewindModalState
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

  const stepLabel = state.step === "select-turn" ? "Step 1 of 2 · Choose Turn" : "Step 2 of 2 · Choose Restore Mode"
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Rewind"))} ${fg(theme.text.muted)(`· ${stepLabel}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.step === "select-turn") {
    if (state.items.length === 0) {
      container.add(
        new TextRenderable(renderer, {
          content: "No turns recorded in this session yet. Send a message first to create checkpoints.",
          fg: theme.text.muted,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else {
      const visible = state.items.slice(
        state.turnScrollOffset,
        state.turnScrollOffset + state.maxVisibleTurns
      )
      for (let i = 0; i < visible.length; i += 1) {
        const globalIdx = state.turnScrollOffset + i
        const item = visible[i]!
        const isSelected = globalIdx === state.selectedTurnIndex
        const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const turnTag = `turn-${item.snapshot.turn}`
        const promptText = item.snapshot.promptPreview || "(no prompt text)"
        const stats = item.diffStats
        const hasFiles = stats.filesChanged > 0

        if (hasFiles) {
          container.add(
            new TextRenderable(renderer, {
              content: isSelected
                ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(turnTag))} ${fg(theme.text.primary)(promptText)}  ${fg(theme.text.muted)(`${stats.filesChanged}f `)}${fg(theme.feedback.success)(`+${stats.addedLines}`)} ${fg(theme.feedback.error)(`-${stats.removedLines}`)}`
                : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(turnTag)} ${fg(theme.text.secondary)(promptText)}  ${fg(theme.text.muted)(`${stats.filesChanged}f `)}${fg(theme.feedback.success)(`+${stats.addedLines}`)} ${fg(theme.feedback.error)(`-${stats.removedLines}`)}`,
              width: "100%",
              height: 1,
              truncate: true
            })
          )
        } else {
          container.add(
            new TextRenderable(renderer, {
              content: isSelected
                ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(turnTag))} ${fg(theme.text.primary)(promptText)}  ${fg(theme.text.muted)("(conversation only)")}`
                : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(turnTag)} ${fg(theme.text.secondary)(promptText)}  ${fg(theme.text.subtle)("(conversation only)")}`,
              width: "100%",
              height: 1,
              truncate: true
            })
          )
        }
      }

      container.add(
        new TextRenderable(renderer, {
          content: t`  ${fg(theme.text.subtle)("○ Current (latest session state)")}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    container.add(
      new TextRenderable(renderer, {
        content: formatModalActionHints(STEP_1_HINTS),
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    return
  }

  // Step 2: Action Picker + Diff Summary
  const selectedItem = state.items[state.selectedTurnIndex]
  if (selectedItem) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Target: ")}${bold(fg(theme.text.primary)(`turn-${selectedItem.snapshot.turn}`))}${fg(theme.text.secondary)(` — "${selectedItem.snapshot.promptPreview || "(no prompt)"}"`)}`,
        width: "100%",
        wrapMode: "word"
      })
    )

    if (state.showFilePreview && selectedItem.diffStats.files.length > 0) {
      const changedFiles = selectedItem.diffStats.files.filter((f) => f.status !== "unchanged")
      const previewBox = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        border: true,
        borderStyle: "single",
        borderColor: theme.border.subtle,
        paddingLeft: 1,
        paddingRight: 1
      })
      previewBox.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)("Changes since turn"))}  ${fg(theme.text.muted)(`${selectedItem.diffStats.filesChanged} file${selectedItem.diffStats.filesChanged === 1 ? "" : "s"} `)}${fg(theme.feedback.success)(`+${selectedItem.diffStats.addedLines}`)} ${fg(theme.feedback.error)(`-${selectedItem.diffStats.removedLines}`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      for (const file of changedFiles.slice(0, 8)) {
        const badge = formatFileStatusGlyph(file.status)
        previewBox.add(
          new TextRenderable(renderer, {
            content: t`  ${bold(fg(theme.feedback.warning)(badge))} ${fg(theme.text.secondary)(file.displayPath)}  ${fg(theme.feedback.success)(`+${file.addedLines}`)} ${fg(theme.feedback.error)(`-${file.removedLines}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
      if (changedFiles.length > 8) {
        previewBox.add(
          new TextRenderable(renderer, {
            content: `  … (+${changedFiles.length - 8} more files)`,
            fg: theme.text.muted,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
      container.add(previewBox)
    }
  }

  for (let i = 0; i < state.actionOptions.length; i += 1) {
    const opt = state.actionOptions[i]!
    const isSelected = i === state.selectedActionIndex
    const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const keyPart = `[${opt.index}] `
    const labelColor = opt.disabled
      ? theme.text.subtle
      : isSelected
        ? theme.text.primary
        : theme.text.secondary

    container.add(
      new TextRenderable(renderer, {
        content: isSelected
          ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.accent)(keyPart))}${bold(fg(labelColor)(opt.label))}`
          : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.muted)(keyPart)}${fg(labelColor)(opt.label)}`,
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

  if (state.summarizeNoteMode) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Summarize focus note: "))}${fg(theme.text.primary)(`${state.summarizeNoteBuffer}▌`)} ${fg(theme.text.muted)("(Enter to summarize · Esc cancel)")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice ?? formatModalActionHints(STEP_2_HINTS),
        fg: state.notice ? theme.feedback.warning : theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
}
