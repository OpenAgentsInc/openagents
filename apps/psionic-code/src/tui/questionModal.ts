/**
 * Layer 7 — Tabbed 1–4 Interactive `QuestionModal` for `ask_user_question`.
 *
 * Features:
 * - Tabbed navigation (`Tab`/`Shift+Tab`, `←`/`→`) across 1–4 question tabs + final
 *   `Submit` review tab (`TabbedModalFrame` from `modalPrimitives.ts`)
 * - Single-select radio (`●`/`○`) and multi-select checkboxes (`☑`/`☐`, `Space` toggle)
 * - Automatic 50/50 Markdown `PreviewBox` when any option on the active question carries `markdown`
 * - Inline `"Other"` free-text entry + `Ctrl+G` `$EDITOR` live-reload callback
 * - Final review / submit tab with `"Submit answers"` and `"Chat about this"` actions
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
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequest,
  AskUserQuestionResponse
} from "../tools/askUserQuestionTool.ts"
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

export const QUESTION_OTHER_LABEL = "Other" as const
export const SUBMIT_TAB_ID = "submit" as const

export type QuestionTabId = `q_${number}` | typeof SUBMIT_TAB_ID

export interface QuestionDraftAnswer {
  readonly selectedOptionIndices: ReadonlyArray<number>
  readonly otherSelected: boolean
  readonly customText: string
  readonly cursorIndex: number
}

export interface QuestionModalState {
  readonly questions: ReadonlyArray<AskUserQuestionItem>
  readonly tabs: ReadonlyArray<ModalTabSpec<QuestionTabId>>
  readonly activeTabId: QuestionTabId
  readonly drafts: ReadonlyArray<QuestionDraftAnswer>
  readonly otherInputMode: boolean
  readonly otherInputBuffer: string
  readonly previewScrollOffset: number
  readonly previewViewportLines: number
  readonly submitSelectedIndex: number
  readonly notice?: string | undefined
}

export interface CreateQuestionModalOptions {
  readonly request: AskUserQuestionRequest
  readonly previewViewportLines?: number | undefined
  readonly onOpenInEditor?:
    | ((currentText: string, question: AskUserQuestionItem) => string | undefined | Promise<string | undefined>)
    | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((response: AskUserQuestionResponse) => void) | undefined
}

export function getQuestionIndexForTab(tabId: QuestionTabId): number | undefined {
  if (tabId === SUBMIT_TAB_ID) return undefined
  const match = /^q_(\d+)$/.exec(tabId)
  if (!match || !match[1]) return undefined
  return Number.parseInt(match[1], 10)
}

export function isDraftAnswered(draft: QuestionDraftAnswer): boolean {
  if (draft.selectedOptionIndices.length > 0) return true
  return draft.otherSelected && draft.customText.trim().length > 0
}

export function questionHasMarkdownPreview(question: AskUserQuestionItem | undefined): boolean {
  if (!question) return false
  return question.options.some((opt) => typeof opt.markdown === "string" && opt.markdown.trim().length > 0)
}

export function buildQuestionTabs(
  questions: ReadonlyArray<AskUserQuestionItem>,
  drafts: ReadonlyArray<QuestionDraftAnswer>
): ReadonlyArray<ModalTabSpec<QuestionTabId>> {
  const tabs: Array<ModalTabSpec<QuestionTabId>> = questions.map((q, idx) => {
    const draft = drafts[idx]
    const answered = draft ? isDraftAnswered(draft) : false
    return {
      id: `q_${idx}` as QuestionTabId,
      label: q.header,
      badge: answered ? "✓" : "○"
    }
  })
  const answeredCount = drafts.filter(isDraftAnswered).length
  tabs.push({
    id: SUBMIT_TAB_ID,
    label: "Submit",
    badge: `${answeredCount}/${questions.length}`
  })
  return tabs
}

export function formatDraftAnswer(
  question: AskUserQuestionItem,
  draft: QuestionDraftAnswer
): AskUserQuestionAnswer {
  const selectedLabels: Array<string> = []
  for (const idx of draft.selectedOptionIndices) {
    const opt = question.options[idx]
    if (opt) selectedLabels.push(opt.label)
  }
  const trimmedCustom = draft.customText.trim()
  const includeOther = draft.otherSelected && trimmedCustom.length > 0
  if (includeOther) {
    selectedLabels.push(QUESTION_OTHER_LABEL)
  }
  const valueParts = [
    ...selectedLabels.filter((l) => l !== QUESTION_OTHER_LABEL),
    ...(includeOther ? [trimmedCustom] : [])
  ]
  return {
    question: question.question,
    header: question.header,
    selectedLabels,
    ...(includeOther ? { customText: trimmedCustom } : {}),
    value: valueParts.join(", ")
  }
}

export function createQuestionModalState(
  options: CreateQuestionModalOptions
): QuestionModalState {
  const questions = options.request.questions.slice(0, 4)
  const drafts: ReadonlyArray<QuestionDraftAnswer> = questions.map(() => ({
    selectedOptionIndices: [],
    otherSelected: false,
    customText: "",
    cursorIndex: 0
  }))
  const tabs = buildQuestionTabs(questions, drafts)
  return {
    questions,
    tabs,
    activeTabId: questions.length > 0 ? "q_0" : SUBMIT_TAB_ID,
    drafts,
    otherInputMode: false,
    otherInputBuffer: "",
    previewScrollOffset: 0,
    previewViewportLines: Math.max(4, options.previewViewportLines ?? 12),
    submitSelectedIndex: 0,
    notice: undefined
  }
}

export class QuestionModalController {
  private state: QuestionModalState
  private readonly onOpenInEditor?:
    | ((currentText: string, question: AskUserQuestionItem) => string | undefined | Promise<string | undefined>)
    | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((response: AskUserQuestionResponse) => void) | undefined

  constructor(options: CreateQuestionModalOptions) {
    this.state = createQuestionModalState(options)
    this.onOpenInEditor = options.onOpenInEditor
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): QuestionModalState {
    return this.state
  }

  getTabbedFrame(): TabbedModalFrame<QuestionTabId> {
    const qIdx = getQuestionIndexForTab(this.state.activeTabId)
    const activeQ = qIdx !== undefined ? this.state.questions[qIdx] : undefined
    return {
      title: activeQ ? activeQ.question : "Review & Submit Answers",
      subtitle: activeQ
        ? activeQ.multiSelect
          ? "Multi-select (Space to toggle)"
          : "Single choice"
        : "Confirm selections before sending to the model",
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: this.state.activeTabId === SUBMIT_TAB_ID ? SUBMIT_TAB_HINTS : QUESTION_TAB_HINTS,
      scrollOffset: this.state.previewScrollOffset
    }
  }

  getActiveQuestion(): {
    readonly index: number
    readonly question: AskUserQuestionItem
    readonly draft: QuestionDraftAnswer
  } | undefined {
    const idx = getQuestionIndexForTab(this.state.activeTabId)
    if (idx === undefined) return undefined
    const question = this.state.questions[idx]
    const draft = this.state.drafts[idx]
    if (!question || !draft) return undefined
    return { index: idx, question, draft }
  }

  getHighlightedMarkdownPreview(): string | undefined {
    const active = this.getActiveQuestion()
    if (!active) return undefined
    const opt = active.question.options[active.draft.cursorIndex]
    return opt?.markdown
  }

  private updateDraft(
    qIdx: number,
    updater: (draft: QuestionDraftAnswer) => QuestionDraftAnswer,
    extra?: Partial<Pick<QuestionModalState, "activeTabId" | "otherInputMode" | "otherInputBuffer" | "previewScrollOffset" | "notice">>
  ): void {
    const nextDrafts = this.state.drafts.map((d, i) => (i === qIdx ? updater(d) : d))
    const nextTabs = buildQuestionTabs(this.state.questions, nextDrafts)
    this.state = {
      ...this.state,
      drafts: nextDrafts,
      tabs: nextTabs,
      ...(extra ?? {})
    }
    this.onChange?.()
  }

  private switchTab(nextTabId: QuestionTabId): void {
    this.state = {
      ...this.state,
      activeTabId: nextTabId,
      otherInputMode: false,
      otherInputBuffer: "",
      previewScrollOffset: 0,
      notice: undefined
    }
    this.onChange?.()
  }

  private advanceFromQuestion(qIdx: number): void {
    if (qIdx + 1 < this.state.questions.length) {
      this.switchTab(`q_${qIdx + 1}` as QuestionTabId)
    } else {
      this.switchTab(SUBMIT_TAB_ID)
    }
  }

  private applyCustomOtherText(qIdx: number, rawText: string, advanceIfSingle: boolean): void {
    const activeQ = this.state.questions[qIdx]
    if (!activeQ) return
    const trimmed = rawText.trim()
    this.updateDraft(
      qIdx,
      (draft) => {
        if (trimmed.length === 0) {
          return {
            ...draft,
            otherSelected: false,
            customText: ""
          }
        }
        return {
          ...draft,
          selectedOptionIndices: activeQ.multiSelect ? draft.selectedOptionIndices : [],
          otherSelected: true,
          customText: trimmed
        }
      },
      {
        otherInputMode: false,
        otherInputBuffer: "",
        notice: undefined
      }
    )
    if (advanceIfSingle && !activeQ.multiSelect && trimmed.length > 0) {
      this.advanceFromQuestion(qIdx)
    }
  }

  /**
   * Invoke the `Ctrl+G` `$EDITOR` callback for the active question's `"Other"` text.
   */
  triggerOtherExternalEditor(): void {
    const active = this.getActiveQuestion()
    if (!active) return
    const currentText = this.state.otherInputMode
      ? this.state.otherInputBuffer
      : active.draft.customText

    if (!this.onOpenInEditor) {
      this.state = {
        ...this.state,
        otherInputMode: true,
        otherInputBuffer: currentText,
        notice: "No $EDITOR handler configured — type your custom answer inline."
      }
      this.onChange?.()
      return
    }

    const qIdx = active.index
    try {
      const res = this.onOpenInEditor(currentText, active.question)
      if (res && typeof (res as Promise<string | undefined>).then === "function") {
        void (res as Promise<string | undefined>).then(
          (edited) => {
            if (typeof edited === "string") {
              this.applyCustomOtherText(qIdx, edited, false)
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
      } else if (typeof res === "string") {
        this.applyCustomOtherText(qIdx, res, false)
      }
    } catch (err) {
      this.state = {
        ...this.state,
        notice: `$EDITOR failed: ${err instanceof Error ? err.message : String(err)}`
      }
      this.onChange?.()
    }
  }

  private buildSubmittedResponse(): AskUserQuestionResponse {
    const details: Array<AskUserQuestionAnswer> = []
    const answers: Record<string, string> = {}
    for (let i = 0; i < this.state.questions.length; i += 1) {
      const q = this.state.questions[i]!
      const draft = this.state.drafts[i]!
      const formatted = formatDraftAnswer(q, draft)
      details.push(formatted)
      answers[q.question] = formatted.value
    }
    return {
      status: "submitted",
      answers,
      details
    }
  }

  private finish(response: AskUserQuestionResponse): ModalKeyResult<AskUserQuestionResponse> {
    this.onResolve?.(response)
    return { handled: true, close: true, result: response }
  }

  private trySubmit(): ModalKeyResult<AskUserQuestionResponse> {
    const unansweredIdx = this.state.drafts.findIndex((d) => !isDraftAnswered(d))
    if (unansweredIdx >= 0) {
      const missingQ = this.state.questions[unansweredIdx]!
      this.state = {
        ...this.state,
        activeTabId: `q_${unansweredIdx}` as QuestionTabId,
        notice: `Please answer '${missingQ.header}' before submitting.`
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    return this.finish(this.buildSubmittedResponse())
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<AskUserQuestionResponse> {
    if (key.ctrl && key.name === "c") {
      return this.finish({ status: "cancelled", answers: {}, details: [] })
    }

    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    const active = this.getActiveQuestion()

    // `Ctrl+G`: external `$EDITOR` for `"Other"` text on any question tab
    if (key.ctrl && !key.meta && name.toLowerCase() === "g" && active) {
      this.triggerOtherExternalEditor()
      return { handled: true, redraw: true }
    }

    // Inline `"Other"` free-text input mode
    if (this.state.otherInputMode && active) {
      if (name === "escape") {
        this.state = {
          ...this.state,
          otherInputMode: false,
          otherInputBuffer: "",
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.applyCustomOtherText(active.index, this.state.otherInputBuffer, true)
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          otherInputBuffer: this.state.otherInputBuffer.slice(0, -1)
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          otherInputBuffer: this.state.otherInputBuffer + seq
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Tab navigation (`Tab`, `Shift+Tab`, `←`, `→`)
    if (name === "tab" && !key.ctrl && !key.meta) {
      const next = cycleModalTab(this.state.tabs, this.state.activeTabId, key.shift ? -1 : 1)
      this.switchTab(next)
      return { handled: true, redraw: true }
    }
    if (name === "left" && !key.ctrl && !key.meta) {
      const next = cycleModalTab(this.state.tabs, this.state.activeTabId, -1)
      this.switchTab(next)
      return { handled: true, redraw: true }
    }
    if (name === "right" && !key.ctrl && !key.meta) {
      const next = cycleModalTab(this.state.tabs, this.state.activeTabId, 1)
      this.switchTab(next)
      return { handled: true, redraw: true }
    }

    if (name === "escape") {
      return this.finish({ status: "cancelled", answers: {}, details: [] })
    }

    // Final Submit / Review Tab
    if (this.state.activeTabId === SUBMIT_TAB_ID) {
      if (name === "up" || name === "down" || (!key.ctrl && !key.meta && (seq === "j" || seq === "k"))) {
        this.state = {
          ...this.state,
          submitSelectedIndex: this.state.submitSelectedIndex === 0 ? 1 : 0,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.toLowerCase() === "c") {
        return this.finish({ status: "chat", answers: {}, details: [] })
      }
      if (name === "return" || name === "kpenter") {
        if (this.state.submitSelectedIndex === 0) {
          return this.trySubmit()
        }
        return this.finish({ status: "chat", answers: {}, details: [] })
      }
      return { handled: true, redraw: false }
    }

    // Active Question Tab (`q_0` .. `q_3`)
    if (!active) return { handled: true, redraw: false }

    const { index: qIdx, question, draft } = active
    const otherIndex = question.options.length // Virtual last row is `"Other"`
    const rowCount = question.options.length + 1

    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      const nextCursor = (draft.cursorIndex - 1 + rowCount) % rowCount
      this.updateDraft(qIdx, (d) => ({ ...d, cursorIndex: nextCursor }), {
        previewScrollOffset: 0,
        notice: undefined
      })
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      const nextCursor = (draft.cursorIndex + 1) % rowCount
      this.updateDraft(qIdx, (d) => ({ ...d, cursorIndex: nextCursor }), {
        previewScrollOffset: 0,
        notice: undefined
      })
      return { handled: true, redraw: true }
    }

    // PreviewBox scrolling (`PgUp` / `PgDn`)
    if (name === "pageup" || name === "pagedown") {
      const md = this.getHighlightedMarkdownPreview() ?? ""
      const totalLines = md.length > 0 ? md.split("\n").length : 0
      const maxScroll = Math.max(0, totalLines - this.state.previewViewportLines)
      const delta = name === "pageup" ? -4 : 4
      const nextOffset = Math.max(0, Math.min(maxScroll, this.state.previewScrollOffset + delta))
      this.state = { ...this.state, previewScrollOffset: nextOffset }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // `Space`: toggle checkbox (multi-select) or select radio / edit Other
    if (name === "space" || seq === " ") {
      if (draft.cursorIndex === otherIndex) {
        this.state = {
          ...this.state,
          otherInputMode: true,
          otherInputBuffer: draft.customText,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (question.multiSelect) {
        this.updateDraft(qIdx, (d) => {
          const exists = d.selectedOptionIndices.includes(d.cursorIndex)
          const nextIndices = exists
            ? d.selectedOptionIndices.filter((i) => i !== d.cursorIndex)
            : [...d.selectedOptionIndices, d.cursorIndex].sort((a, b) => a - b)
          return { ...d, selectedOptionIndices: nextIndices }
        })
      } else {
        this.updateDraft(qIdx, (d) => ({
          ...d,
          selectedOptionIndices: [d.cursorIndex],
          otherSelected: false
        }))
      }
      return { handled: true, redraw: true }
    }

    // Explicit digit shortcuts `1`-`9` for quick option selection
    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (/^[1-9]$/.test(digit)) {
      const targetIdx = Number.parseInt(digit, 10) - 1
      if (targetIdx < question.options.length) {
        if (question.multiSelect) {
          this.updateDraft(qIdx, (d) => {
            const exists = d.selectedOptionIndices.includes(targetIdx)
            const nextIndices = exists
              ? d.selectedOptionIndices.filter((i) => i !== targetIdx)
              : [...d.selectedOptionIndices, targetIdx].sort((a, b) => a - b)
            return { ...d, cursorIndex: targetIdx, selectedOptionIndices: nextIndices }
          })
        } else {
          this.updateDraft(qIdx, (d) => ({
            ...d,
            cursorIndex: targetIdx,
            selectedOptionIndices: [targetIdx],
            otherSelected: false
          }))
          this.advanceFromQuestion(qIdx)
        }
        return { handled: true, redraw: true }
      }
      if (targetIdx === otherIndex) {
        this.updateDraft(qIdx, (d) => ({ ...d, cursorIndex: otherIndex }), {
          otherInputMode: true,
          otherInputBuffer: draft.customText,
          notice: undefined
        })
        return { handled: true, redraw: true }
      }
    }

    if (name === "return" || name === "kpenter") {
      if (draft.cursorIndex === otherIndex) {
        this.state = {
          ...this.state,
          otherInputMode: true,
          otherInputBuffer: draft.customText,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (question.multiSelect) {
        // In multi-select: if user already selected >= 1 option, Enter advances to next tab;
        // otherwise select the highlighted option first so Enter feels intuitive.
        if (!isDraftAnswered(draft)) {
          this.updateDraft(qIdx, (d) => ({
            ...d,
            selectedOptionIndices: [d.cursorIndex]
          }))
        }
        this.advanceFromQuestion(qIdx)
        return { handled: true, redraw: true }
      }
      // Single-select radio: select highlighted option and advance to next tab / Submit
      this.updateDraft(qIdx, (d) => ({
        ...d,
        selectedOptionIndices: [d.cursorIndex],
        otherSelected: false
      }))
      this.advanceFromQuestion(qIdx)
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(id = "ask-user-question-modal"): ModalOverlayDescriptor<
    QuestionModalState,
    AskUserQuestionResponse
  > {
    return {
      id,
      kind: "question-modal",
      title: "Questions",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onResize: (_cols, rows) => {
        this.state = {
          ...this.state,
          previewViewportLines: Math.max(4, rows - 10)
        }
        this.onChange?.()
      },
      onClose: (result) => {
        if (result) {
          this.onResolve?.(result)
        }
      }
    }
  }
}

export function createQuestionModalDescriptor(
  options: CreateQuestionModalOptions & { readonly id?: string | undefined }
): {
  readonly controller: QuestionModalController
  readonly descriptor: ModalOverlayDescriptor<QuestionModalState, AskUserQuestionResponse>
} {
  const controller = new QuestionModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

const QUESTION_TAB_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "select" },
  { key: "Space", label: "toggle" },
  { key: "Tab/←→", label: "tabs" },
  { key: "Ctrl+G", label: "$EDITOR" },
  { key: "Enter", label: "next", emphasized: true },
  { key: "Esc", label: "cancel" }
]

const SUBMIT_TAB_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "choose" },
  { key: "Enter", label: "submit", emphasized: true },
  { key: "Tab/←→", label: "edit answers" },
  { key: "c", label: "chat about this" },
  { key: "Esc", label: "cancel" }
]

/**
 * Render the tabbed OpenTUI `<QuestionModal>` (including 50/50 Markdown `PreviewBox`,
 * radio/multi-select options, inline `"Other"` input, and final `Submit` review tab).
 */
export function renderQuestionModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: QuestionModalState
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

  // Tab Header Bar
  const tabHeaderParts = state.tabs.map((tab) => {
    const isActive = tab.id === state.activeTabId
    const badge = tab.badge ? ` ${tab.badge}` : ""
    return isActive ? `[${tab.label}${badge}]` : ` ${tab.label}${badge} `
  })
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(tabHeaderParts.join(" · ")))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.activeTabId === SUBMIT_TAB_ID) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)("Review your answers"))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    for (let i = 0; i < state.questions.length; i += 1) {
      const q = state.questions[i]!
      const draft = state.drafts[i]!
      const answered = isDraftAnswered(draft)
      const formatted = formatDraftAnswer(q, draft)
      container.add(
        new TextRenderable(renderer, {
          content: answered
            ? t`  ${fg(theme.feedback.success)("✓")} ${bold(fg(theme.text.primary)(`${q.header}:`))} ${fg(theme.text.secondary)(formatted.value)}`
            : t`  ${fg(theme.feedback.warning)("!")} ${bold(fg(theme.text.primary)(`${q.header}:`))} ${fg(theme.feedback.warning)("(unanswered)")}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    }

    const actions = ["Submit answers", "Chat about this instead"] as const
    for (let i = 0; i < actions.length; i += 1) {
      const isSelected = i === state.submitSelectedIndex
      const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      container.add(
        new TextRenderable(renderer, {
          content: isSelected
            ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(actions[i]!))}`
            : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(actions[i]!)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    container.add(
      new TextRenderable(renderer, {
        content: state.notice ?? formatModalActionHints(SUBMIT_TAB_HINTS),
        fg: state.notice ? theme.feedback.warning : theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    return
  }

  const qIdx = getQuestionIndexForTab(state.activeTabId)
  const question = qIdx !== undefined ? state.questions[qIdx] : undefined
  const draft = qIdx !== undefined ? state.drafts[qIdx] : undefined
  if (!question || !draft) return

  const modeBadge = question.multiSelect ? "Multi-select" : "Single choice"
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(question.question))} ${fg(theme.text.muted)(`(${modeBadge})`)}`,
      width: "100%",
      wrapMode: "word"
    })
  )

  const hasPreview = questionHasMarkdownPreview(question)
  const optionsPane = new BoxRenderable(renderer, {
    width: hasPreview ? "50%" : "100%",
    flexDirection: "column",
    paddingRight: hasPreview ? 1 : 0
  })

  for (let i = 0; i < question.options.length; i += 1) {
    const opt = question.options[i]!
    const isFocused = i === draft.cursorIndex
    const isSelected = draft.selectedOptionIndices.includes(i)
    const pointer = isFocused ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const glyph = question.multiSelect
      ? isSelected
        ? "[×]"
        : "[ ]"
      : isSelected
        ? "●"
        : "○"
    optionsPane.add(
      new TextRenderable(renderer, {
        content: isFocused
          ? t`${fg(theme.text.accent)(pointer)}${bold(fg(isSelected ? theme.feedback.success : theme.text.accent)(glyph))} ${bold(fg(theme.text.primary)(opt.label))}`
          : t`${fg(theme.text.muted)(pointer)}${fg(isSelected ? theme.feedback.success : theme.text.muted)(glyph)} ${fg(theme.text.secondary)(opt.label)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    if (opt.description) {
      optionsPane.add(
        new TextRenderable(renderer, {
          content: `    ${opt.description}`,
          fg: theme.text.muted,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  }

  // Inline `"Other"` free-text row
  const otherIdx = question.options.length
  const otherFocused = draft.cursorIndex === otherIdx
  const otherPointer = otherFocused ? `${PSIONIC_GLYPHS.pointer} ` : "  "
  const otherGlyph = question.multiSelect
    ? draft.otherSelected
      ? "[×]"
      : "[ ]"
    : draft.otherSelected
      ? "●"
      : "○"
  const otherPreview =
    draft.customText.trim().length > 0 ? `: ${draft.customText.trim()}` : " (type custom answer)"
  optionsPane.add(
    new TextRenderable(renderer, {
      content: otherFocused
        ? t`${fg(theme.text.accent)(otherPointer)}${bold(fg(draft.otherSelected ? theme.feedback.success : theme.text.accent)(otherGlyph))} ${bold(fg(theme.text.primary)(QUESTION_OTHER_LABEL))}${fg(theme.text.secondary)(otherPreview)}`
        : t`${fg(theme.text.muted)(otherPointer)}${fg(draft.otherSelected ? theme.feedback.success : theme.text.muted)(otherGlyph)} ${fg(theme.text.secondary)(`${QUESTION_OTHER_LABEL}${otherPreview}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (hasPreview) {
    const splitRow = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      alignItems: "flex-start"
    })
    splitRow.add(optionsPane)

    const previewBox = new BoxRenderable(renderer, {
      width: "50%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1
    })
    const highlightedOpt = question.options[draft.cursorIndex]
    const mdText = highlightedOpt?.markdown ?? ""
    previewBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.muted)(highlightedOpt ? `Preview · ${highlightedOpt.label}` : "Preview"))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    if (mdText.trim().length > 0) {
      const mdLines = mdText.replace(/\r\n/g, "\n").split("\n")
      const visible = mdLines.slice(
        state.previewScrollOffset,
        state.previewScrollOffset + state.previewViewportLines
      )
      for (const line of visible) {
        previewBox.add(
          new TextRenderable(renderer, {
            content: line.length > 0 ? line : " ",
            fg: /^#{1,3}\s+/.test(line) ? theme.syntax.heading : theme.text.secondary,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
    } else {
      previewBox.add(
        new TextRenderable(renderer, {
          content: "(no preview for this option)",
          fg: theme.text.subtle,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    splitRow.add(previewBox)
    container.add(splitRow)
  } else {
    container.add(optionsPane)
  }

  if (state.otherInputMode) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Other: "))}${fg(theme.text.primary)(`${state.otherInputBuffer}▌`)} ${fg(theme.text.muted)("(Enter save · Ctrl+G $EDITOR · Esc cancel)")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice ?? formatModalActionHints(QUESTION_TAB_HINTS),
        fg: state.notice ? theme.feedback.warning : theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
}
