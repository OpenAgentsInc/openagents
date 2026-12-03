import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { autosizeValueSignature, syncTextareaHeight } from "../../autoResizeTextarea.ts"
import { shouldAutoAttachPastedText } from "@openagentsinc/shared/composer.ts"
import {
  registerComposerHandle,
  type ComposerEditorEvent,
  type ComposerEditorHandle,
  type ComposerInlineChipSpec
} from "./editorPort.ts"
import {
  extractSupportedFilesFromDataTransfer,
  isTabularPaste,
  parseVsCodeEditorData,
  shouldWrapSingleLineCodeInSentence,
  stripHiddenCharacters
} from "./pasteSanitizer.ts"
import { primitiveTextarea } from "../../primitives/ControlPrimitives.ts"

/**
 * Lightweight <textarea> adapter satisfying `ComposerEditorPort`.
 *
 * Used for Mobile, Bare, or explicit `editorEngine: "textarea"` mounts.
 * Incorporates all Phase 1 engine-agnostic upgrades:
 * - Synchronous `data-doc-empty` & `data-doc-placeholder` attributes for zero-re-render CSS `:has()`
 * - `readOnlyKeepsFocus` (`aria-readonly="true"` + blocks `beforeinput` without losing focus)
 * - `hiddenCharactersPaste` spoof-char stripper + notice emission
 * - `vscode-editor-data` single-line inline-code wrap & multi-line clean plain paste
 * - `pasteTableAsPlainText` clean tabular paste
 * - Auto-resize via `syncTextareaHeight` + ResizeObserver
 */

export const AttachTextareaEditorPort = Mount.makeStream(
  "oa-composer/TextareaEditorPort",
  {
    args: {
      handleKey: Schema.String,
      readOnly: Schema.Boolean,
      placeholder: Schema.String
    }
  },
  (node: HTMLTextAreaElement, initialArgs, changes) =>
    Stream.callback<ComposerEditorEvent>((queue) =>
      Effect.gen(function*() {
        let disposed = false
        let isReadOnly = initialArgs.readOnly
        let placeholderText = initialArgs.placeholder
        let bypassInlineUntil = 0
        let rafId = 0
        let lastWidth = Math.round(node.clientWidth)

        const syncEmptyAttrs = () => {
          const empty = node.value.length === 0
          node.setAttribute("data-doc-empty", empty ? "true" : "false")
          node.setAttribute("data-doc-placeholder", empty && placeholderText.length > 0 ? "true" : "false")
        }

        const syncHeight = () => {
          if (disposed) return
          syncTextareaHeight(node)
          syncEmptyAttrs()
        }

        const scheduleHeight = () => {
          if (disposed) return
          if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
            syncHeight()
            return
          }
          if (rafId !== 0) window.cancelAnimationFrame(rafId)
          rafId = window.requestAnimationFrame(() => {
            rafId = 0
            syncHeight()
          })
        }

        const applyReadOnly = (nextReadOnly: boolean) => {
          isReadOnly = nextReadOnly
          if (nextReadOnly) {
            node.setAttribute("aria-readonly", "true")
            node.setAttribute("tabindex", "0")
            node.setAttribute("data-read-only", "true")
          } else {
            node.removeAttribute("aria-readonly")
            node.removeAttribute("data-read-only")
          }
        }

        const emitPromptValue = (nextValue: string) => {
          node.value = nextValue
          syncHeight()
          Queue.offerUnsafe(queue, {
            _tag: "DocChanged",
            value: nextValue,
            isEmpty: nextValue.length === 0
          })
        }

        const insertAtSelection = (inserted: string) => {
          const start = node.selectionStart ?? node.value.length
          const end = node.selectionEnd ?? node.value.length
          const next = `${node.value.slice(0, start)}${inserted}${node.value.slice(end)}`
          const caret = start + inserted.length
          emitPromptValue(next)
          try {
            node.setSelectionRange(caret, caret)
          } catch {
            // Ignore in headless/non-focusable environments
          }
        }

        const onInput = () => {
          syncHeight()
        }

        const onBeforeInput = (ev: Event) => {
          if (isReadOnly) {
            ev.preventDefault()
          }
        }

        const onKeyDown = (ev: KeyboardEvent) => {
          if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === "v") {
            bypassInlineUntil = Date.now() + 800
            Queue.offerUnsafe(queue, { _tag: "ArmedInlinePasteBypass" })
          }
        }

        const onPaste = (ev: ClipboardEvent) => {
          if (isReadOnly) {
            ev.preventDefault()
            return
          }
          const files = extractSupportedFilesFromDataTransfer(ev.clipboardData)
          if (files.length > 0) {
            ev.preventDefault()
            ev.stopPropagation()
            Queue.offerUnsafe(queue, { _tag: "PasteFiles", files })
            return
          }
          const rawPlain = ev.clipboardData?.getData("text/plain") ?? ""
          if (rawPlain.length === 0) return

          const html = ev.clipboardData?.getData("text/html") ?? ""
          const vsCodeMeta = parseVsCodeEditorData(ev.clipboardData?.getData("vscode-editor-data"))
          const sanitized = stripHiddenCharacters(rawPlain)
          if (sanitized.removedCount > 0) {
            Queue.offerUnsafe(queue, {
              _tag: "HiddenCharsStripped",
              count: sanitized.removedCount
            })
          }

          const bypass = Date.now() <= bypassInlineUntil
          bypassInlineUntil = 0
          if (shouldAutoAttachPastedText(sanitized.text, false)) {
            ev.preventDefault()
            ev.stopPropagation()
            Queue.offerUnsafe(queue, {
              _tag: "LargePaste",
              text: sanitized.text,
              bypassInline: bypass
            })
            return
          }

          const start = node.selectionStart ?? node.value.length
          const end = node.selectionEnd ?? node.value.length
          const beforeCursor = node.value.slice(0, start)
          const afterCursor = node.value.slice(end)
          const lineStart = beforeCursor.lastIndexOf("\n") + 1
          const lineEndRel = afterCursor.indexOf("\n")
          const textBeforeOnLine = beforeCursor.slice(lineStart)
          const textAfterOnLine = lineEndRel >= 0 ? afterCursor.slice(0, lineEndRel) : afterCursor
          const isReplacingEntireParagraph =
            textBeforeOnLine.trim().length === 0 && textAfterOnLine.trim().length === 0

          if (
            shouldWrapSingleLineCodeInSentence({
              plainText: sanitized.text,
              vsCodeMeta,
              textBeforeCursor: textBeforeOnLine,
              textAfterCursor: textAfterOnLine,
              isReplacingEntireParagraph,
              isInsideCode: false
            })
          ) {
            ev.preventDefault()
            ev.stopPropagation()
            insertAtSelection(`\`${sanitized.text}\``)
            return
          }

          if (
            sanitized.removedCount > 0 ||
            sanitized.normalizedSeparators ||
            isTabularPaste(html, sanitized.text) ||
            vsCodeMeta !== null
          ) {
            ev.preventDefault()
            ev.stopPropagation()
            insertAtSelection(sanitized.text)
          }
        }

        const handle: ComposerEditorHandle = {
          engine: "textarea",
          focus: () => node.focus(),
          blur: () => node.blur(),
          hasFocus: () =>
            typeof document !== "undefined" && document.activeElement === node,
          setEditable: (editable) => applyReadOnly(!editable),
          setPlaceholder: (text) => {
            placeholderText = text
            node.placeholder = text
            syncEmptyAttrs()
          },
          getSerializedPrompt: () => node.value,
          getDraftSnapshot: () => ({
            prompt: node.value,
            inlineChips: []
          }),
          restoreDraftSnapshot: (snapshot) => {
            emitPromptValue(snapshot.prompt)
          },
          setPromptText: (text) => {
            emitPromptValue(text)
          },
          clear: () => {
            emitPromptValue("")
          },
          insertChip: (chip: ComposerInlineChipSpec, range) => {
            const token =
              chip.renderedText ??
              (chip.nodeKind === "skillChip" ? `/${chip.label.replace(/^\/+/, "")} ` : `@${chip.label} `)
            if (range) {
              const next = `${node.value.slice(0, range.from)}${token}${node.value.slice(range.to)}`
              emitPromptValue(next)
            } else {
              insertAtSelection(token)
            }
            return true
          },
          replaceRange: (from, to, textOrChip) => {
            const replacement =
              typeof textOrChip === "string"
                ? textOrChip
                : (textOrChip.renderedText ??
                  (textOrChip.nodeKind === "skillChip"
                    ? `/${textOrChip.label.replace(/^\/+/, "")} `
                    : `@${textOrChip.label} `))
            const next = `${node.value.slice(0, from)}${replacement}${node.value.slice(to)}`
            emitPromptValue(next)
            return true
          },
          setGhostSuggestion: () => undefined,
          setDictationPartial: () => undefined,
          getTriggerAnchorRect: () => {
            const rect = node.getBoundingClientRect()
            return {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height
            }
          }
        }

        const unregisterHandle = registerComposerHandle(initialArgs.handleKey, handle)
        applyReadOnly(initialArgs.readOnly)
        syncHeight()

        node.addEventListener("input", onInput)
        node.addEventListener("beforeinput", onBeforeInput)
        node.addEventListener("keydown", onKeyDown, true)
        node.addEventListener("paste", onPaste)

        const mutationObserver =
          typeof MutationObserver !== "undefined"
            ? new MutationObserver(() => scheduleHeight())
            : null
        mutationObserver?.observe(node, {
          attributes: true,
          attributeFilter: ["data-autosize-sig", "data-autosize-min-rows", "data-autosize-max-rows"]
        })

        const resizeObserver =
          typeof ResizeObserver !== "undefined"
            ? new ResizeObserver(() => {
                const width = Math.round(node.clientWidth)
                if (width !== lastWidth) {
                  lastWidth = width
                  scheduleHeight()
                }
              })
            : null
        resizeObserver?.observe(node)

        yield* Effect.forkScoped(
          Stream.runForEach(changes, (nextArgs) =>
            Effect.sync(() => {
              if (disposed) return
              placeholderText = nextArgs.placeholder
              applyReadOnly(nextArgs.readOnly)
              syncHeight()
            })
          )
        )

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true
            unregisterHandle()
            if (rafId !== 0 && typeof window !== "undefined") {
              window.cancelAnimationFrame(rafId)
            }
            node.removeEventListener("input", onInput)
            node.removeEventListener("beforeinput", onBeforeInput)
            node.removeEventListener("keydown", onKeyDown, true)
            node.removeEventListener("paste", onPaste)
            mutationObserver?.disconnect()
            resizeObserver?.disconnect()
          })
        )
      })
    )
)

export interface RenderTextareaEditorOpts<Msg> {
  readonly prompt: string
  readonly computedRows: number
  readonly placeholder: string
  readonly ariaLabel: string
  readonly testId: string
  readonly autoFocus: boolean
  readonly readOnly: boolean
  readonly onInput: (value: string) => Msg
  readonly onKeyDown: (ev: {
    readonly key: string
    readonly shift: boolean
    readonly ctrl: boolean
    readonly alt: boolean
    readonly meta: boolean
    readonly composing: boolean
  }) => Msg | undefined
  readonly onPortEvent: (ev: ComposerEditorEvent) => Msg
}

export const renderTextareaEditor = <Msg>(
  h: Html.H<Msg>,
  opts: RenderTextareaEditorOpts<Msg>
) => {
  const isEmpty = opts.prompt.length === 0
  return primitiveTextarea(h)
    .key("composer-textarea")
    .class("oa-composer-textarea")
    .attrs({
      rows: String(opts.computedRows),
      placeholder: opts.placeholder,
      "aria-label": opts.ariaLabel,
      "aria-readonly": opts.readOnly ? "true" : undefined,
      "data-testid": opts.testId,
      "data-oa-editor": "textarea",
      "data-doc-empty": isEmpty ? "true" : "false",
      "data-doc-placeholder": isEmpty && opts.placeholder.length > 0 ? "true" : "false",
      "data-read-only": opts.readOnly ? "true" : undefined,
      "data-autosize-sig": autosizeValueSignature(opts.prompt),
      "data-autosize-min-rows": "1",
      "data-autosize-max-rows": "8",
      autofocus: opts.autoFocus ? "" : undefined
    })
    .value(opts.prompt)
    .onMount(
      AttachTextareaEditorPort({
        handleKey: opts.testId,
        readOnly: opts.readOnly,
        placeholder: opts.placeholder
      }).pipe(Mount.map((ev) => opts.onPortEvent(ev)))
    )
    .on("input", ({ value }) => opts.onInput(value))
    .on("keydown", (ev) => opts.onKeyDown(ev), { preventDefault: true })
}
