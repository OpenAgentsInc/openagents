/**
 * Layer 7 — Ephemeral `/btw` Side-Question Overlay (`R2-15`).
 *
 * Streams a one-off answer against current session context using
 * `ChatSession.runEphemeralSideQuery()` (or any injected streaming callback)
 * without mutating main conversation history, token counters, or transcript state.
 *
 * Features:
 * - Immediate streaming start when invoked as `/btw <question>`, or inline prompt
 *   input when invoked as bare `/btw`
 * - Streaming answer + optional collapsible reasoning display (`t`)
 * - One-key clipboard copy (`c`) via unified clipboard
 * - Scrollable answer body (`↑`/`↓`, `PgUp`/`PgDn`)
 * - Clean abort & dismiss (`Esc` / `Enter`) with guaranteed `AbortController` cleanup
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import type { ChatProviderError, ChatTurnEvent } from "../chat/provider.ts"
import { formatElapsedSeconds } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import { copyToClipboardUnified } from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"
import { createUiEffectRunner, type UiEffectRunner } from "./uiEffectRunner.ts"

export type BtwModalPhase = "input" | "streaming" | "done" | "error" | "aborted"

export interface BtwSideQueryCallbacks {
  readonly signal: AbortSignal
  readonly onDelta: (text: string) => void
  readonly onReasoningDelta?: ((text: string) => void) | undefined
}

/**
 * Callback executing an ephemeral side question without mutating main session history.
 * May stream chunks via `onDelta` and/or return the final answer string.
 */
export type BtwSideQueryRunner = (
  question: string,
  callbacks: BtwSideQueryCallbacks
) => Promise<string | void>

/**
 * Signature matching `ChatSession.runEphemeralSideQuery`.
 */
export type EphemeralSideQueryStreamFn = (
  question: string,
  options?: { readonly signal?: AbortSignal | undefined }
) => Stream.Stream<ChatTurnEvent, ChatProviderError>

/**
 * Wrap `ChatSession.runEphemeralSideQuery` into a `BtwSideQueryRunner` suitable
 * for `BtwModalController`. Never touches session history.
 */
export function createBtwStreamRunner(
  runEphemeralSideQuery: EphemeralSideQueryStreamFn,
  effectRunner?: Pick<UiEffectRunner, "run"> | undefined
): BtwSideQueryRunner {
  const runner = effectRunner ?? createUiEffectRunner()
  return async (question, { signal, onDelta, onReasoningDelta }) => {
    let accumulated = ""
    let finalDoneText: string | undefined
    const stream = runEphemeralSideQuery(question, { signal })
    await runner.run(
      "btw.sideQuery",
      Stream.runForEach(stream, (event) =>
        Effect.sync(() => {
          if (signal.aborted) return
          if (event._tag === "Delta" && event.text.length > 0) {
            accumulated += event.text
            onDelta(event.text)
          } else if (event._tag === "ReasoningDelta" && event.text.length > 0) {
            onReasoningDelta?.(event.text)
          } else if (event._tag === "Done") {
            finalDoneText = event.text
          }
        })
      )
    )
    if (accumulated.length === 0 && finalDoneText && finalDoneText.length > 0) {
      onDelta(finalDoneText)
      return finalDoneText
    }
    return accumulated
  }
}

export interface BtwModalResult {
  readonly action: "dismiss"
  readonly question: string
  readonly answer: string
  readonly phase: BtwModalPhase
  readonly aborted: boolean
  readonly copied: boolean
}

export interface BtwModalState {
  readonly phase: BtwModalPhase
  readonly question: string
  readonly answer: string
  readonly reasoning: string
  readonly showReasoning: boolean
  readonly scrollOffset: number
  readonly viewportLines: number
  readonly startedAtMs?: number | undefined
  readonly completedAtMs?: number | undefined
  readonly copied: boolean
  readonly error?: string | undefined
  readonly notice?: string | undefined
}

export interface CreateBtwModalOptions {
  readonly initialQuestion?: string | undefined
  readonly runQuery: BtwSideQueryRunner
  /** When true (default) and `initialQuestion` is non-empty, starts streaming immediately. */
  readonly autoStart?: boolean | undefined
  readonly viewportLines?: number | undefined
  readonly now?: (() => number) | undefined
  readonly copyText?: ((text: string) => boolean) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: BtwModalResult) => void) | undefined
}

const BTW_INPUT_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Enter", label: "ask", emphasized: true },
  { key: "Ctrl+U", label: "clear" },
  { key: "Esc", label: "dismiss" }
]

const BTW_STREAMING_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓", label: "scroll" },
  { key: "c", label: "copy" },
  { key: "Esc", label: "abort & close", emphasized: true }
]

const BTW_DONE_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "c", label: "copy", emphasized: true },
  { key: "n", label: "new question" },
  { key: "t", label: "reasoning" },
  { key: "↑↓", label: "scroll" },
  { key: "Enter/Esc", label: "dismiss" }
]

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const name = (err as { readonly name?: unknown }).name
  if (name === "AbortError") return true
  const msg = (err as { readonly message?: unknown }).message
  return typeof msg === "string" && msg.toLowerCase().includes("abort")
}

export function createBtwModalState(options: {
  readonly initialQuestion?: string | undefined
  readonly viewportLines?: number | undefined
}): BtwModalState {
  const question = (options.initialQuestion ?? "").trim()
  return {
    phase: "input",
    question,
    answer: "",
    reasoning: "",
    showReasoning: false,
    scrollOffset: 0,
    viewportLines: Math.max(4, options.viewportLines ?? 14),
    startedAtMs: undefined,
    completedAtMs: undefined,
    copied: false,
    error: undefined,
    notice: undefined
  }
}

export class BtwModalController {
  private state: BtwModalState
  private readonly runQuery: BtwSideQueryRunner
  private readonly now: () => number
  private readonly copyTextImpl: (text: string) => boolean
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: BtwModalResult) => void) | undefined
  private abortController: AbortController | undefined
  private activeRunId = 0
  private activePromise: Promise<void> | undefined
  private disposed = false

  constructor(options: CreateBtwModalOptions) {
    this.runQuery = options.runQuery
    this.now = options.now ?? Date.now
    this.copyTextImpl = options.copyText ?? ((text) => copyToClipboardUnified(text).ok)
    this.onChange = options.onChange
    this.onClose = options.onClose
    this.state = createBtwModalState({
      initialQuestion: options.initialQuestion,
      viewportLines: options.viewportLines
    })
    if ((options.autoStart ?? true) && this.state.question.length > 0) {
      void this.start(this.state.question)
    }
  }

  getState(): BtwModalState {
    return this.state
  }

  getActivePromise(): Promise<void> | undefined {
    return this.activePromise
  }

  /**
   * Launch an ephemeral side-question stream. Aborts any prior in-flight query.
   */
  start(questionOverride?: string): Promise<void> {
    const question = (questionOverride ?? this.state.question).trim()
    if (question.length === 0) {
      this.state = {
        ...this.state,
        phase: "input",
        notice: "Enter a question first"
      }
      this.onChange?.()
      return Promise.resolve()
    }

    this.abortInFlight()
    this.activeRunId += 1
    const runId = this.activeRunId
    const controller = new AbortController()
    this.abortController = controller
    const startedAt = this.now()

    this.state = {
      ...this.state,
      phase: "streaming",
      question,
      answer: "",
      reasoning: "",
      scrollOffset: 0,
      startedAtMs: startedAt,
      completedAtMs: undefined,
      copied: false,
      error: undefined,
      notice: undefined
    }
    this.onChange?.()

    const run = (async (): Promise<void> => {
      let receivedDelta = false
      try {
        const returned = await this.runQuery(question, {
          signal: controller.signal,
          onDelta: (chunk) => {
            if (this.disposed || runId !== this.activeRunId || controller.signal.aborted) return
            if (chunk.length === 0) return
            receivedDelta = true
            this.state = {
              ...this.state,
              answer: `${this.state.answer}${chunk}`
            }
            this.onChange?.()
          },
          onReasoningDelta: (chunk) => {
            if (this.disposed || runId !== this.activeRunId || controller.signal.aborted) return
            if (chunk.length === 0) return
            this.state = {
              ...this.state,
              reasoning: `${this.state.reasoning}${chunk}`
            }
            this.onChange?.()
          }
        })

        if (this.disposed || runId !== this.activeRunId) return

        if (controller.signal.aborted) {
          this.state = {
            ...this.state,
            phase: "aborted",
            completedAtMs: this.now(),
            notice: "Cancelled"
          }
          this.onChange?.()
          return
        }

        const finalAnswer =
          !receivedDelta && typeof returned === "string" && returned.length > 0
            ? returned
            : this.state.answer

        this.state = {
          ...this.state,
          phase: "done",
          answer: finalAnswer,
          completedAtMs: this.now(),
          error: undefined
        }
        this.onChange?.()
      } catch (err) {
        if (this.disposed || runId !== this.activeRunId) return
        if (controller.signal.aborted || isAbortError(err)) {
          this.state = {
            ...this.state,
            phase: "aborted",
            completedAtMs: this.now(),
            notice: "Cancelled"
          }
        } else {
          const message = err instanceof Error ? err.message : String(err)
          this.state = {
            ...this.state,
            phase: "error",
            completedAtMs: this.now(),
            error: message,
            notice: `Side query failed: ${message}`
          }
        }
        this.onChange?.()
      } finally {
        if (this.abortController === controller) {
          this.abortController = undefined
        }
      }
    })()

    this.activePromise = run
    return run
  }

  private abortInFlight(): boolean {
    if (!this.abortController) return false
    const ctrl = this.abortController
    this.abortController = undefined
    if (!ctrl.signal.aborted) {
      ctrl.abort()
      return true
    }
    return false
  }

  abort(): boolean {
    const aborted = this.abortInFlight()
    if (aborted && this.state.phase === "streaming") {
      this.state = {
        ...this.state,
        phase: "aborted",
        completedAtMs: this.now(),
        notice: "Cancelled"
      }
      this.onChange?.()
    }
    return aborted
  }

  dispose(): void {
    this.disposed = true
    this.abortInFlight()
  }

  copyAnswer(): boolean {
    const text = this.state.answer.trim()
    if (text.length === 0) {
      this.state = { ...this.state, notice: "Nothing to copy yet" }
      this.onChange?.()
      return false
    }
    const ok = this.copyTextImpl(text)
    this.state = {
      ...this.state,
      copied: ok || this.state.copied,
      notice: ok ? "Copied answer to clipboard" : "Clipboard copy unavailable"
    }
    this.onChange?.()
    return ok
  }

  resize(_cols: number, rows: number): void {
    this.state = {
      ...this.state,
      viewportLines: Math.max(4, Math.min(28, Math.floor(rows) - 9))
    }
    this.onChange?.()
  }

  private dismiss(): ModalKeyResult<BtwModalResult> {
    const wasStreaming = this.state.phase === "streaming"
    const aborted = this.abortInFlight() || this.state.phase === "aborted"
    if (wasStreaming) {
      this.state = {
        ...this.state,
        phase: "aborted",
        completedAtMs: this.now()
      }
    }
    const result: BtwModalResult = {
      action: "dismiss",
      question: this.state.question,
      answer: this.state.answer,
      phase: this.state.phase,
      aborted,
      copied: this.state.copied
    }
    this.onClose?.(result)
    return { handled: true, close: true, result }
  }

  private scrollBy(delta: number): void {
    const totalLines = Math.max(1, this.state.answer.split(/\r?\n/).length)
    const maxOffset = Math.max(0, totalLines - this.state.viewportLines)
    const next = Math.max(0, Math.min(maxOffset, this.state.scrollOffset + delta))
    this.state = { ...this.state, scrollOffset: next }
    this.onChange?.()
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<BtwModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return this.dismiss()
    }

    if (name === "escape") {
      return this.dismiss()
    }

    // Input phase: compose ephemeral question
    if (this.state.phase === "input") {
      if (name === "return" || name === "kpenter") {
        if (this.state.question.trim().length === 0) {
          return this.dismiss()
        }
        void this.start(this.state.question)
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = { ...this.state, question: "", notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        if (this.state.question.length > 0) {
          this.state = {
            ...this.state,
            question: this.state.question.slice(0, -1),
            notice: undefined
          }
          this.onChange?.()
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " " && seq <= "~") {
        this.state = {
          ...this.state,
          question: `${this.state.question}${seq}`,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Streaming / Done / Error / Aborted phases
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.scrollBy(-1)
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.scrollBy(1)
      return { handled: true, redraw: true }
    }
    if (name === "pageup") {
      this.scrollBy(-this.state.viewportLines)
      return { handled: true, redraw: true }
    }
    if (name === "pagedown") {
      this.scrollBy(this.state.viewportLines)
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "c") {
      this.copyAnswer()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "t" && this.state.reasoning.length > 0) {
      this.state = { ...this.state, showReasoning: !this.state.showReasoning }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (this.state.phase !== "streaming") {
      if (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && seq === "q")) {
        return this.dismiss()
      }
      if (!key.ctrl && !key.meta && seq === "n") {
        this.state = {
          ...this.state,
          phase: "input",
          question: "",
          answer: "",
          reasoning: "",
          scrollOffset: 0,
          copied: false,
          error: undefined,
          notice: undefined
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
    }

    return { handled: true, redraw: false }
  }
}

export function createBtwModalDescriptor(
  options: CreateBtwModalOptions
): {
  readonly controller: BtwModalController
  readonly descriptor: ModalOverlayDescriptor<BtwModalState, BtwModalResult>
} {
  const controller = new BtwModalController(options)
  const descriptor: ModalOverlayDescriptor<BtwModalState, BtwModalResult> = {
    id: "btw-modal",
    kind: "btw",
    title: "Side Question (/btw)",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onClose: () => controller.dispose(),
    onResize: (cols, rows) => controller.resize(cols, rows)
  }
  return { controller, descriptor }
}

/**
 * Render the ephemeral `/btw` side-question overlay into `container`.
 */
export function renderBtwModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: BtwModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const borderColor =
    state.phase === "error"
      ? theme.feedback.error
      : state.phase === "streaming"
        ? theme.text.accent
        : theme.border.promptActive

  container.border = true
  container.borderStyle = "single"
  container.borderColor = borderColor
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const elapsedMs =
    state.startedAtMs !== undefined
      ? Math.max(0, (state.completedAtMs ?? Date.now()) - state.startedAtMs)
      : 0
  const statusBadge =
    state.phase === "streaming"
      ? `streaming… ${formatElapsedSeconds(elapsedMs)}`
      : state.phase === "done"
        ? `done (${formatElapsedSeconds(elapsedMs)})`
        : state.phase === "error"
          ? "error"
          : state.phase === "aborted"
            ? "cancelled"
            : "ephemeral · not saved to history"

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("/btw"))} ${fg(theme.text.muted)(`· ${statusBadge}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.phase === "input") {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Ask side question: ")}${bold(fg(theme.text.primary)(`${state.question}▌`))}`,
        width: "100%",
        marginTop: 1,
        wrapMode: "word"
      })
    )
    container.add(
      new TextRenderable(renderer, {
        content: "Reads current conversation context with tools disabled; never mutates session history.",
        fg: theme.text.subtle,
        width: "100%",
        wrapMode: "word"
      })
    )
  } else {
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.secondary)("Q: "))}${fg(theme.text.primary)(state.question)}`,
        width: "100%",
        marginTop: 1,
        wrapMode: "word"
      })
    )

    if (state.showReasoning && state.reasoning.length > 0) {
      container.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.subtle)(`· ${state.reasoning}`)}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    }

    if (state.error) {
      container.add(
        new TextRenderable(renderer, {
          content: state.error,
          fg: theme.feedback.error,
          width: "100%",
          marginTop: 1,
          wrapMode: "word"
        })
      )
    } else if (state.answer.length === 0 && state.phase === "streaming") {
      container.add(
        new TextRenderable(renderer, {
          content: "Thinking…",
          fg: theme.text.muted,
          width: "100%",
          marginTop: 1
        })
      )
    } else {
      const answerLines = state.answer.split(/\r?\n/)
      const slice = answerLines.slice(
        state.scrollOffset,
        state.scrollOffset + state.viewportLines
      )
      const bodyBox = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        border: true,
        borderStyle: "single",
        borderColor: theme.border.subtle,
        paddingLeft: 1,
        paddingRight: 1,
        marginTop: 1
      })
      for (const line of slice) {
        bodyBox.add(
          new TextRenderable(renderer, {
            content: line.length > 0 ? line : " ",
            fg: theme.text.primary,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
      if (answerLines.length > state.viewportLines) {
        const end = Math.min(answerLines.length, state.scrollOffset + state.viewportLines)
        bodyBox.add(
          new TextRenderable(renderer, {
            content: `Lines ${state.scrollOffset + 1}–${end} of ${answerLines.length}`,
            fg: theme.text.subtle,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
      container.add(bodyBox)
    }
  }

  const hints =
    state.phase === "input"
      ? BTW_INPUT_HINTS
      : state.phase === "streaming"
        ? BTW_STREAMING_HINTS
        : BTW_DONE_HINTS

  container.add(
    new TextRenderable(renderer, {
      content: state.notice ?? formatModalActionHints(hints),
      fg: state.copied
        ? theme.feedback.success
        : state.error
          ? theme.feedback.error
          : state.notice
            ? theme.text.accent
            : theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
