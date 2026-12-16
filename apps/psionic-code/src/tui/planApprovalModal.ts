/**
 * Layer 7 — Scrollable Markdown Plan Review & Approval Modal (`PlanApprovalModal`).
 *
 * Renders the session's active Markdown plan in a scrollable viewport above a
 * sticky footer offering:
 *   1. Clear context & auto-accept edits (`clear-context-auto-accept`)
 *   2. Keep context & auto-accept edits (`keep-context-auto-accept`)
 *   3. Manually approve edits (`manual-approve`)
 *   4. Type feedback to revise plan (`feedback`)
 *
 * Supports `PgUp`/`PgDn`/`Ctrl+U`/`Ctrl+D`/`Home`/`End` preview scrolling,
 * `Ctrl+G` `$EDITOR` live-reload callback (sync or async + disk reload),
 * `Shift+Tab` fast-accept, and inline revision feedback back to the model.
 * Built on `modalPrimitives.ts` (`ModalOverlayDescriptor`).
 */
import fs from "node:fs"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { PlanAllowedPrompt } from "../chat/planStore.ts"
import type {
  PlanApprovalDecision,
  PlanApprovalOptionId,
  PlanApprovalRequest
} from "../tools/planTools.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export interface PlanApprovalChoice {
  readonly index: 1 | 2 | 3 | 4
  readonly id: Exclude<PlanApprovalOptionId, "cancel">
  readonly label: string
  readonly description: string
}

export interface PlanApprovalModalState {
  readonly sessionId: string
  readonly planPath: string
  readonly title?: string | undefined
  readonly planContent: string
  readonly planLines: ReadonlyArray<string>
  readonly allowedPrompts: ReadonlyArray<PlanAllowedPrompt>
  readonly revisionCount: number
  readonly contextUsedPercent?: number | undefined
  readonly scrollOffset: number
  readonly viewportLines: number
  readonly selectedOptionIndex: number
  readonly choices: ReadonlyArray<PlanApprovalChoice>
  readonly feedbackMode: boolean
  readonly feedbackBuffer: string
  readonly editorReloadCount: number
  readonly notice?: string | undefined
}

export interface CreatePlanApprovalModalOptions {
  readonly request: PlanApprovalRequest
  readonly viewportLines?: number | undefined
  readonly onOpenInEditor?:
    | ((planPath: string, currentContent: string) => string | undefined | Promise<string | undefined>)
    | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((decision: PlanApprovalDecision) => void) | undefined
}

export function buildPlanApprovalChoices(
  contextUsedPercent?: number
): ReadonlyArray<PlanApprovalChoice> {
  const ctxSuffix =
    contextUsedPercent !== undefined && Number.isFinite(contextUsedPercent)
      ? ` (${Math.max(0, Math.min(100, Math.round(contextUsedPercent)))}% used)`
      : ""
  return [
    {
      index: 1,
      id: "clear-context-auto-accept",
      label: `Yes, clear context${ctxSuffix} and auto-accept edits`,
      description: "Start fresh context with this plan and enable acceptEdits mode"
    },
    {
      index: 2,
      id: "keep-context-auto-accept",
      label: "Yes, keep context and auto-accept edits",
      description: "Preserve current conversation context and enable acceptEdits mode"
    },
    {
      index: 3,
      id: "manual-approve",
      label: "Yes, manually approve edits",
      description: "Approve plan and prompt before each file edit or command"
    },
    {
      index: 4,
      id: "feedback",
      label: "Feedback — revise this plan",
      description: "Stay in Plan Mode and send revision instructions to the model"
    }
  ]
}

function splitPlanLines(content: string): ReadonlyArray<string> {
  if (content.length === 0) return ["(empty plan)"]
  return content.replace(/\r\n/g, "\n").split("\n")
}

export function createPlanApprovalModalState(
  options: CreatePlanApprovalModalOptions
): PlanApprovalModalState {
  const lines = splitPlanLines(options.request.planContent)
  const viewportLines = Math.max(4, options.viewportLines ?? 16)
  return {
    sessionId: options.request.sessionId,
    planPath: options.request.planPath,
    ...(options.request.title ? { title: options.request.title } : {}),
    planContent: options.request.planContent,
    planLines: lines,
    allowedPrompts: options.request.allowedPrompts,
    revisionCount: options.request.revisionCount,
    ...(options.request.contextUsedPercent !== undefined
      ? { contextUsedPercent: options.request.contextUsedPercent }
      : {}),
    scrollOffset: 0,
    viewportLines,
    selectedOptionIndex: 0,
    choices: buildPlanApprovalChoices(options.request.contextUsedPercent),
    feedbackMode: false,
    feedbackBuffer: "",
    editorReloadCount: 0,
    notice: undefined
  }
}

export class PlanApprovalModalController {
  private state: PlanApprovalModalState
  private readonly onOpenInEditor?:
    | ((planPath: string, currentContent: string) => string | undefined | Promise<string | undefined>)
    | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((decision: PlanApprovalDecision) => void) | undefined

  constructor(options: CreatePlanApprovalModalOptions) {
    this.state = createPlanApprovalModalState(options)
    this.onOpenInEditor = options.onOpenInEditor
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): PlanApprovalModalState {
    return this.state
  }

  private getMaxScrollOffset(linesCount: number = this.state.planLines.length): number {
    return Math.max(0, linesCount - this.state.viewportLines)
  }

  scrollBy(delta: number): void {
    const maxOffset = this.getMaxScrollOffset()
    const next = Math.max(0, Math.min(maxOffset, this.state.scrollOffset + delta))
    if (next !== this.state.scrollOffset) {
      this.state = { ...this.state, scrollOffset: next }
      this.onChange?.()
    }
  }

  setViewportLines(lines: number): void {
    const safe = Math.max(4, Math.floor(lines))
    const maxOffset = Math.max(0, this.state.planLines.length - safe)
    this.state = {
      ...this.state,
      viewportLines: safe,
      scrollOffset: Math.min(this.state.scrollOffset, maxOffset)
    }
    this.onChange?.()
  }

  /**
   * Apply updated Markdown plan content (e.g. returned from `$EDITOR` via `Ctrl+G`)
   * without closing the modal, clamping scroll offset cleanly.
   */
  reloadPlanContent(nextContent: string, notice = "Reloaded plan from $EDITOR"): void {
    const nextLines = splitPlanLines(nextContent)
    const maxOffset = this.getMaxScrollOffset(nextLines.length)
    this.state = {
      ...this.state,
      planContent: nextContent,
      planLines: nextLines,
      scrollOffset: Math.min(this.state.scrollOffset, maxOffset),
      editorReloadCount: this.state.editorReloadCount + 1,
      notice
    }
    this.onChange?.()
  }

  /**
   * Re-read `planPath` directly from disk and live-reload the modal viewport.
   */
  reloadFromDisk(): boolean {
    if (!fs.existsSync(this.state.planPath)) return false
    try {
      const content = fs.readFileSync(this.state.planPath, "utf8")
      this.reloadPlanContent(content, "Reloaded plan from disk")
      return true
    } catch {
      return false
    }
  }

  /**
   * Trigger the `Ctrl+G` `$EDITOR` live-reload callback (supporting both sync and async callbacks).
   */
  triggerExternalEditor(): void {
    if (!this.onOpenInEditor) {
      // Fallback: attempt live reload from disk if user edited externally
      if (!this.reloadFromDisk()) {
        this.state = {
          ...this.state,
          notice: `Edit plan at ${this.state.planPath} (no $EDITOR handler wired)`
        }
        this.onChange?.()
      }
      return
    }

    try {
      const result = this.onOpenInEditor(this.state.planPath, this.state.planContent)
      if (result && typeof (result as Promise<string | undefined>).then === "function") {
        void (result as Promise<string | undefined>).then(
          (updated) => {
            if (typeof updated === "string") {
              this.reloadPlanContent(updated)
            } else {
              this.reloadFromDisk()
            }
          },
          (err) => {
            this.state = {
              ...this.state,
              notice: `$EDITOR failed: ${err instanceof Error ? err.message : String(err)}`
            }
            this.onChange?.()
          }
        )
      } else if (typeof result === "string") {
        this.reloadPlanContent(result)
      } else {
        this.reloadFromDisk()
      }
    } catch (err) {
      this.state = {
        ...this.state,
        notice: `$EDITOR failed: ${err instanceof Error ? err.message : String(err)}`
      }
      this.onChange?.()
    }
  }

  private buildDecision(
    option: PlanApprovalOptionId,
    feedback?: string
  ): PlanApprovalDecision {
    const trimmedFeedback = feedback?.trim()
    const fbField =
      trimmedFeedback && trimmedFeedback.length > 0 ? { feedback: trimmedFeedback } : {}
    const planContentField = { updatedPlanContent: this.state.planContent }

    switch (option) {
      case "clear-context-auto-accept":
        return {
          approved: true,
          option,
          clearContext: true,
          nextPermissionMode: "acceptEdits",
          ...fbField,
          ...planContentField
        }
      case "keep-context-auto-accept":
        return {
          approved: true,
          option,
          clearContext: false,
          nextPermissionMode: "acceptEdits",
          ...fbField,
          ...planContentField
        }
      case "manual-approve":
        return {
          approved: true,
          option,
          clearContext: false,
          nextPermissionMode: "manual",
          ...fbField,
          ...planContentField
        }
      case "feedback":
        return {
          approved: false,
          option,
          clearContext: false,
          ...fbField,
          ...planContentField
        }
      case "cancel":
        return {
          approved: false,
          option,
          clearContext: false,
          ...planContentField
        }
    }
  }

  private finish(
    option: PlanApprovalOptionId,
    feedback?: string
  ): ModalKeyResult<PlanApprovalDecision> {
    const decision = this.buildDecision(option, feedback)
    this.onResolve?.(decision)
    return { handled: true, close: true, result: decision }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<PlanApprovalDecision> {
    if (key.ctrl && key.name === "c") {
      return this.finish("cancel")
    }

    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    // `Ctrl+G` opens plan in `$EDITOR` and live-reloads (works from any mode)
    if (key.ctrl && !key.meta && name.toLowerCase() === "g") {
      this.triggerExternalEditor()
      return { handled: true, redraw: true }
    }

    // Inline revision feedback input mode
    if (this.state.feedbackMode) {
      if (name === "escape") {
        this.state = {
          ...this.state,
          feedbackMode: false,
          feedbackBuffer: "",
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        const fb = this.state.feedbackBuffer.trim()
        if (fb.length === 0) {
          this.state = {
            ...this.state,
            notice: "Type revision feedback before pressing Enter (or Esc to go back)."
          }
          this.onChange?.()
          return { handled: true, redraw: true }
        }
        return this.finish("feedback", fb)
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          feedbackBuffer: this.state.feedbackBuffer.slice(0, -1)
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          feedbackBuffer: this.state.feedbackBuffer + seq
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // `Shift+Tab` fast-accept (keep context & auto-accept edits)
    if (name === "tab" && key.shift && !key.ctrl && !key.meta) {
      return this.finish("keep-context-auto-accept")
    }

    // Scrollable Markdown preview navigation
    if (name === "pageup" || (key.ctrl && name.toLowerCase() === "u")) {
      this.scrollBy(-Math.max(1, Math.floor(this.state.viewportLines / 2)))
      return { handled: true, redraw: true }
    }
    if (name === "pagedown" || (key.ctrl && name.toLowerCase() === "d")) {
      this.scrollBy(Math.max(1, Math.floor(this.state.viewportLines / 2)))
      return { handled: true, redraw: true }
    }
    if (name === "home") {
      this.scrollBy(-this.state.planLines.length)
      return { handled: true, redraw: true }
    }
    if (name === "end") {
      this.scrollBy(this.state.planLines.length)
      return { handled: true, redraw: true }
    }
    if ((name === "up" && key.shift) || (!key.ctrl && !key.meta && seq === "k")) {
      this.scrollBy(-1)
      return { handled: true, redraw: true }
    }
    if ((name === "down" && key.shift) || (!key.ctrl && !key.meta && seq === "j")) {
      this.scrollBy(1)
      return { handled: true, redraw: true }
    }

    // Sticky footer choice navigation (`Up` / `Down`)
    const count = this.state.choices.length
    if (name === "up" && !key.shift && !key.ctrl && !key.meta && count > 0) {
      this.state = {
        ...this.state,
        selectedOptionIndex: (this.state.selectedOptionIndex - 1 + count) % count,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (name === "down" && !key.shift && !key.ctrl && !key.meta && count > 0) {
      this.state = {
        ...this.state,
        selectedOptionIndex: (this.state.selectedOptionIndex + 1) % count,
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Explicit digit shortcuts `1`-`4`
    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (digit === "1") return this.finish("clear-context-auto-accept")
    if (digit === "2") return this.finish("keep-context-auto-accept")
    if (digit === "3") return this.finish("manual-approve")
    if (digit === "4" || (!key.ctrl && !key.meta && seq.toLowerCase() === "f")) {
      this.state = {
        ...this.state,
        selectedOptionIndex: 3,
        feedbackMode: true,
        feedbackBuffer: "",
        notice: undefined
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "kpenter") {
      const choice = this.state.choices[this.state.selectedOptionIndex] ?? this.state.choices[0]
      if (!choice) return this.finish("cancel")
      if (choice.id === "feedback") {
        this.state = {
          ...this.state,
          feedbackMode: true,
          feedbackBuffer: "",
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return this.finish(choice.id)
    }

    if (name === "escape") {
      return this.finish("cancel")
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(id = "plan-approval-modal"): ModalOverlayDescriptor<
    PlanApprovalModalState,
    PlanApprovalDecision
  > {
    return {
      id,
      kind: "plan-approval-modal",
      title: "Review Implementation Plan",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onResize: (_cols, rows) => {
        // Reserve ~11 rows for header + sticky footer choices + hints
        this.setViewportLines(Math.max(5, rows - 13))
      },
      onClose: (result) => {
        if (result) {
          this.onResolve?.(result)
        }
      }
    }
  }
}

export function createPlanApprovalModalDescriptor(
  options: CreatePlanApprovalModalOptions & { readonly id?: string | undefined }
): {
  readonly controller: PlanApprovalModalController
  readonly descriptor: ModalOverlayDescriptor<PlanApprovalModalState, PlanApprovalDecision>
} {
  const controller = new PlanApprovalModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

const PLAN_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/1-4", label: "choose" },
  { key: "PgUp/PgDn", label: "scroll plan" },
  { key: "Shift+Tab", label: "auto-accept" },
  { key: "Ctrl+G", label: "$EDITOR", emphasized: true },
  { key: "Esc", label: "cancel" }
]

/**
 * Render the scrollable Markdown `<PlanApprovalModal>` with a pinned sticky footer.
 */
export function renderPlanApprovalModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: PlanApprovalModalState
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

  // Top Header
  const totalLines = state.planLines.length
  const visibleEnd = Math.min(totalLines, state.scrollOffset + state.viewportLines)
  const scrollBadge =
    totalLines > state.viewportLines
      ? `Lines ${state.scrollOffset + 1}-${visibleEnd} of ${totalLines}`
      : `${totalLines} line${totalLines === 1 ? "" : "s"}`
  const revBadge = state.revisionCount > 0 ? ` · rev ${state.revisionCount + 1}` : ""
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Plan Review"))} ${fg(theme.text.muted)(`· ${state.planPath} (${scrollBadge}${revBadge})`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Scrollable Markdown Preview Pane
  const bodyBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })

  const visibleSlice = state.planLines.slice(
    state.scrollOffset,
    state.scrollOffset + state.viewportLines
  )
  let inCodeFence = false
  // Track code-fence parity prior to scrollOffset so syntax tinting stays accurate
  for (let i = 0; i < state.scrollOffset; i += 1) {
    if (/^\s*```/.test(state.planLines[i] ?? "")) {
      inCodeFence = !inCodeFence
    }
  }

  for (const rawLine of visibleSlice) {
    if (/^\s*```/.test(rawLine)) {
      inCodeFence = !inCodeFence
      bodyBox.add(
        new TextRenderable(renderer, {
          content: rawLine,
          fg: theme.text.subtle,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      continue
    }
    if (inCodeFence) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: rawLine,
          fg: theme.syntax.code,
          width: "100%",
          wrapMode: "word"
        })
      )
      continue
    }
    if (/^#{1,3}\s+/.test(rawLine)) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.syntax.heading)(rawLine.replace(/^#{1,3}\s+/, "")))}`,
          width: "100%",
          wrapMode: "word"
        })
      )
      continue
    }
    if (/^\s*[-*+]\s+/.test(rawLine) || /^\s*\d+\.\s+/.test(rawLine)) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: rawLine,
          fg: theme.text.primary,
          width: "100%",
          wrapMode: "word"
        })
      )
      continue
    }
    bodyBox.add(
      new TextRenderable(renderer, {
        content: rawLine.length > 0 ? rawLine : " ",
        fg: theme.text.secondary,
        width: "100%",
        wrapMode: "word"
      })
    )
  }
  container.add(bodyBox)

  // Optional Allowed Prompts Summary
  if (state.allowedPrompts.length > 0) {
    const permSummary = state.allowedPrompts
      .slice(0, 3)
      .map((p) => `${p.tool}(${p.prompt})`)
      .join(", ")
    const extra = state.allowedPrompts.length > 3 ? ` +${state.allowedPrompts.length - 3} more` : ""
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Requested permissions: ")}${fg(theme.text.secondary)(`${permSummary}${extra}`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  // Sticky Footer: Choices + Feedback + Action Hints
  const footerBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    paddingTop: 0
  })

  for (let i = 0; i < state.choices.length; i += 1) {
    const choice = state.choices[i]!
    const isSelected = i === state.selectedOptionIndex
    const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const keyPart = `[${choice.index}] `
    footerBox.add(
      new TextRenderable(renderer, {
        content: isSelected
          ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.accent)(keyPart))}${bold(fg(theme.text.primary)(choice.label))}`
          : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.muted)(keyPart)}${fg(theme.text.secondary)(choice.label)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  if (state.feedbackMode) {
    footerBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Plan feedback: "))}${fg(theme.text.primary)(`${state.feedbackBuffer}▌`)} ${fg(theme.text.muted)("(Enter to submit · Esc back)")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else {
    footerBox.add(
      new TextRenderable(renderer, {
        content: state.notice ?? formatModalActionHints(PLAN_MODAL_HINTS),
        fg: state.notice ? theme.feedback.info : theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  container.add(footerBox)
}
