import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { dropCursor } from "prosemirror-dropcursor"
import { gapCursor } from "prosemirror-gapcursor"
import { closeHistory } from "prosemirror-history"
import { Node as PMNode } from "prosemirror-model"
import { EditorState, TextSelection, type Transaction } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import {
  ComposerDispatchMode,
  detectComposerTrigger
} from "@openagentsinc/shared/composer.ts"
import {
  registerComposerHandle,
  type ComposerEditorEvent,
  type ComposerEditorHandle,
  type ComposerInlineChipSpec
} from "../editorPort.ts"
import { buildBaseEditorProps, createScrollVisibilityCache } from "./editorProps.ts"
import {
  chipSpecToPMNode,
  composerSchema,
  extractInlineChipsFromDoc,
  isDocEmpty,
  parsePlainTextToDoc,
  serializeDocToPrompt
} from "./schema.ts"
import { createInlineChipNodeViews, createInlineChipsPlugins } from "./plugins/chips.ts"
import { createCodeAndBashPlugin } from "./plugins/codeAndBash.ts"
import { createDictationPlugin, setDictationStateInView } from "./plugins/dictation.ts"
import {
  createBaseDirectionPlugin,
  createComposerHistoryPlugin,
  createDocEmptyAttributePlugin,
  createDynamicPlaceholderPlugin,
  createMixedDirectionArrowsPlugin,
  createTrailingParagraphPlugin,
  createUndoStopsPlugin,
  setDynamicPlaceholder
} from "./plugins/foundation.ts"
import {
  createGhostTextPlugin,
  dismissGhostTextInView,
  setGhostTextSuggestion
} from "./plugins/ghostText.ts"
import {
  createCaretInsideEmptyDocPlugin,
  createCollapseSelectionOnEmptyDocPlugin,
  createCompositionEdgeGuardPlugin,
  createListMarkerStandInPlugin,
  createReadOnlyKeepsFocusPlugin,
  setEditorReadOnly
} from "./plugins/imeAndFocus.ts"
import { createComposerKeymapPlugins, isSelectionAtStartOfFirstLine } from "./plugins/keyboardNav.ts"
import {
  createForgedLeafPlugin,
  createSmartPastePlugin,
  sanitizeDocJsonForgedLeaves
} from "./plugins/pastePipeline.ts"
import {
  clearDismissedTriggerInView,
  createSuggestionsPlugin,
  dismissActiveTriggerInView,
  getCaretAnchorRect
} from "./plugins/suggestions.ts"
import { createTypedEmphasisPlugin } from "./plugins/typedEmphasis.ts"
import { primitiveTextarea } from "../../../primitives/ControlPrimitives.ts"

/**
 * Direct Headless ProseMirror `effect/ui` `Mount` (`oa-composer/ProseMirror`):
 *
 * Zero React, zero Tiptap. Mounts a lean ProseMirror `EditorView` inside an `effect/ui`
 * `Mount.makeStream`, synchronizes reactive props via `changes`, registers a full
 * `ComposerEditorHandle`, and preserves 100% compatibility with `TestHost` `HtmlPlay`
 * virtual DOM tests (which do not execute `Mount` callbacks and drive `.on("input")` /
 * `.on("keydown")` / `.prop("value")` directly).
 */

export const AttachProseMirrorEditor = Mount.makeStream(
  "oa-composer/ProseMirror",
  {
    args: {
      handleKey: Schema.String,
      prompt: Schema.String,
      promptSyncVersion: Schema.Number,
      placeholder: Schema.String,
      ariaLabel: Schema.String,
      readOnly: Schema.Boolean,
      autoFocus: Schema.Boolean,
      running: Schema.Boolean,
      dispatchMode: ComposerDispatchMode,
      isEditingQueued: Schema.Boolean,
      mentionPopoverOpen: Schema.Boolean,
      hasPromptHistory: Schema.Boolean,
      historyActive: Schema.Boolean,
      activeGhostSuggestion: Schema.NullOr(Schema.String),
      ghostSuggestionCount: Schema.Number,
      isDictating: Schema.Boolean,
      voicePartial: Schema.String
    }
  },
  (hostNode: HTMLElement, initialArgs, changes) =>
    Stream.callback<ComposerEditorEvent>((queue) =>
      Effect.gen(function*() {
        if (typeof document === "undefined") {
          return
        }

        let disposed = false
        let currentArgs = initialArgs
        let bypassInlineUntil = 0
        let dragDepth = 0

        // Reconcile any early keystrokes typed into the progressive-enhancement fallback textarea
        // before mount, and transfer `data-testid` onto the live ProseMirror surface.
        const fallbackTextarea =
          hostNode.parentElement?.querySelector<HTMLTextAreaElement>(
            "textarea.oa-composer-pm-fallback"
          ) ?? null
        const hadPreMountFocus =
          fallbackTextarea !== null && document.activeElement === fallbackTextarea
        const preMountDraft = fallbackTextarea?.value ?? ""
        const preMountSelStart = fallbackTextarea?.selectionStart ?? preMountDraft.length
        const preMountSelEnd = fallbackTextarea?.selectionEnd ?? preMountSelStart
        const usedPreMountDraft =
          preMountDraft.length > 0 && preMountDraft !== initialArgs.prompt
        const initialPrompt = usedPreMountDraft ? preMountDraft : initialArgs.prompt
        const fallbackTestId = fallbackTextarea?.getAttribute("data-testid") ?? null
        if (fallbackTextarea && fallbackTestId) {
          fallbackTextarea.removeAttribute("data-testid")
          fallbackTextarea.setAttribute("aria-hidden", "true")
          fallbackTextarea.setAttribute("tabindex", "-1")
        }

        const scrollCache = createScrollVisibilityCache()

        const replaceDocFromPlainText = (view: EditorView, text: string, programmatic = true) => {
          const nextDoc = parsePlainTextToDoc(text)
          const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)
          const endPos = Math.max(1, tr.doc.content.size - 1)
          const selTr = tr.setSelection(TextSelection.near(tr.doc.resolve(endPos), -1))
          view.dispatch(
            closeHistory(
              programmatic ? selTr.setMeta("oaProgrammaticSync", true) : selTr
            )
          )
        }

        const consumeInlinePasteBypass = (): boolean => {
          const active = Date.now() <= bypassInlineUntil
          bypassInlineUntil = 0
          return active
        }

        const handleHostKeyDown = (view: EditorView, event: KeyboardEvent): boolean => {
          const mod = event.metaKey || event.ctrlKey
          const key = event.key

          // Ghost-text prompt suggestions: Tab accepts, Alt+] cycles, Esc dismisses
          if (
            currentArgs.activeGhostSuggestion !== null &&
            !currentArgs.mentionPopoverOpen
          ) {
            if (!mod && !event.altKey && !event.shiftKey && key === "Tab") {
              event.preventDefault()
              Queue.offerUnsafe(queue, {
                _tag: "GhostAccept",
                text: currentArgs.activeGhostSuggestion
              })
              return true
            }
            if (
              event.altKey &&
              !mod &&
              currentArgs.ghostSuggestionCount > 1 &&
              (key === "]" || key === "\u2018")
            ) {
              event.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "GhostCycle" })
              return true
            }
          }

          // Mod+Shift+V arms inline paste bypass for large text
          if (mod && event.shiftKey && key.toLowerCase() === "v") {
            bypassInlineUntil = Date.now() + 800
            Queue.offerUnsafe(queue, { _tag: "ArmedInlinePasteBypass" })
            return false
          }

          // Mod+S: Prompt Stash
          if (mod && !event.altKey && !event.shiftKey && key.toLowerCase() === "s") {
            event.preventDefault()
            Queue.offerUnsafe(queue, { _tag: "StashShortcut" })
            return true
          }

          // Alt+ArrowUp: edit most-recently-queued item
          if (event.altKey && !mod && key === "ArrowUp") {
            event.preventDefault()
            Queue.offerUnsafe(queue, { _tag: "EditLatestQueued" })
            return true
          }

          // Mention / slash popover keyboard navigation
          if (currentArgs.mentionPopoverOpen) {
            if (key === "ArrowDown") {
              event.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "TriggerNav", direction: "down" })
              return true
            }
            if (key === "ArrowUp") {
              event.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "TriggerNav", direction: "up" })
              return true
            }
            if ((key === "Enter" && !event.shiftKey) || key === "Tab") {
              event.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "TriggerNav", direction: "pick" })
              return true
            }
            if (key === "Escape") {
              event.preventDefault()
              const promptNow = serializeDocToPrompt(view.state.doc)
              const trigger = detectComposerTrigger(promptNow)
              if (trigger) {
                dismissActiveTriggerInView(view, trigger.rangeStart + 1)
                Queue.offerUnsafe(queue, {
                  _tag: "TriggerDismissed",
                  triggerFrom: trigger.rangeStart
                })
              } else {
                Queue.offerUnsafe(queue, { _tag: "TriggerNav", direction: "dismiss" })
              }
              return true
            }
          }

          // Empty-composer ArrowUp / ArrowDown prompt history recall
          if (!mod && !event.altKey && !event.shiftKey) {
            if (
              key === "ArrowUp" &&
              currentArgs.hasPromptHistory &&
              (isDocEmpty(view.state.doc) ||
                (currentArgs.historyActive && isSelectionAtStartOfFirstLine(view.state)))
            ) {
              event.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "HistoryStep", direction: "backward" })
              return true
            }
            if (key === "ArrowDown" && currentArgs.historyActive) {
              event.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "HistoryStep", direction: "forward" })
              return true
            }
          }

          // Submit on Enter (outside codeBlock and when Shift is not held)
          if (
            key === "Enter" &&
            !event.shiftKey &&
            !event.altKey &&
            view.state.selection.$from.parent.type.name !== "codeBlock"
          ) {
            event.preventDefault()
            if (currentArgs.isEditingQueued) {
              Queue.offerUnsafe(queue, {
                _tag: "SubmitRequested",
                ...(mod ? { overrideAction: "steer" as const } : {})
              })
              return true
            }
            if (currentArgs.running) {
              const opposite: ComposerDispatchMode =
                currentArgs.dispatchMode === "queue" ? "steer" : "queue"
              Queue.offerUnsafe(queue, {
                _tag: "SubmitRequested",
                overrideAction: mod ? opposite : currentArgs.dispatchMode
              })
              return true
            }
            Queue.offerUnsafe(queue, { _tag: "SubmitRequested" })
            return true
          }

          // Escape coordination
          if (key === "Escape") {
            event.preventDefault()
            if (currentArgs.activeGhostSuggestion !== null) {
              dismissGhostTextInView(view)
            }
            Queue.offerUnsafe(queue, { _tag: "EscapePressed" })
            return true
          }

          return false
        }

        // Exact plugin assembly order matching Claude Desktop's precedence contract:
        // 1. Forged-leaf security (p=1000) & Foundation DOM/direction/history(500)
        // 2. IME / Caret / Focus / ReadOnly stabilization
        // 3. Smart Paste 12-layer pipeline + drop/gap cursors
        // 4. Inline atomic chips (two-stage Backspace), Suggestions, Ghost Text, Code/Bash, Dictation
        // 5. Keymaps, Markdown InputRules, Non-Destructive Typed Emphasis
        const plugins = [
          createForgedLeafPlugin(),
          createDocEmptyAttributePlugin(hostNode),
          createDynamicPlaceholderPlugin(initialArgs.placeholder),
          createTrailingParagraphPlugin(),
          createBaseDirectionPlugin(),
          createMixedDirectionArrowsPlugin(),
          createComposerHistoryPlugin(),
          createUndoStopsPlugin(),
          createCaretInsideEmptyDocPlugin(),
          createCollapseSelectionOnEmptyDocPlugin(),
          createCompositionEdgeGuardPlugin(),
          createReadOnlyKeepsFocusPlugin(initialArgs.readOnly),
          createListMarkerStandInPlugin(),
          createSmartPastePlugin({
            isReadOnly: () => currentArgs.readOnly,
            isInlinePasteBypassArmed: () => Date.now() <= bypassInlineUntil,
            consumeInlinePasteBypass,
            onPasteFiles: (files) => Queue.offerUnsafe(queue, { _tag: "PasteFiles", files }),
            onLargePaste: (text, bypassInline) =>
              Queue.offerUnsafe(queue, { _tag: "LargePaste", text, bypassInline }),
            onHiddenCharsStripped: (count) =>
              Queue.offerUnsafe(queue, { _tag: "HiddenCharsStripped", count })
          }),
          dropCursor({ width: 2, color: "currentColor" }),
          gapCursor(),
          ...createInlineChipsPlugins((chipId) => {
            Queue.offerUnsafe(queue, { _tag: "InlineChipRemoved", chipId })
          }),
          createSuggestionsPlugin(),
          createGhostTextPlugin(initialArgs.activeGhostSuggestion),
          createCodeAndBashPlugin(),
          createDictationPlugin(initialArgs.isDictating, initialArgs.voicePartial),
          ...createComposerKeymapPlugins({
            isMenuOpen: () => currentArgs.mentionPopoverOpen,
            onHostKeyDown: handleHostKeyDown
          }),
          createTypedEmphasisPlugin()
        ]

        const initialDoc = parsePlainTextToDoc(initialPrompt)
        const offsetToDocPos = (doc: typeof initialDoc, charOffset: number): number => {
          const maxPos = Math.max(1, doc.content.size - 1)
          if (charOffset <= 0) return 1
          let remaining = charOffset
          let resolvedPos = maxPos
          let found = false
          doc.descendants((node, pos) => {
            if (found) return false
            if (node.isText && node.text) {
              if (remaining <= node.text.length) {
                resolvedPos = pos + remaining
                found = true
                return false
              }
              remaining -= node.text.length
            } else if (node.isBlock && pos > 0) {
              // Account for newline between blocks
              if (remaining <= 1) {
                resolvedPos = pos + 1
                found = true
                return false
              }
              remaining -= 1
            }
            return true
          })
          return Math.max(1, Math.min(maxPos, resolvedPos))
        }
        const initialSelection =
          initialPrompt.length === 0
            ? undefined
            : usedPreMountDraft
              ? TextSelection.create(
                  initialDoc,
                  offsetToDocPos(initialDoc, preMountSelStart),
                  offsetToDocPos(initialDoc, preMountSelEnd)
                )
              : TextSelection.atEnd(initialDoc)
        const state = EditorState.create({
          schema: composerSchema,
          doc: initialDoc,
          ...(initialSelection !== undefined ? { selection: initialSelection } : {}),
          plugins
        })

        let viewRef: EditorView | null = null
        const baseProps = buildBaseEditorProps({
          ariaLabel: initialArgs.ariaLabel,
          readOnly: initialArgs.readOnly,
          testId: fallbackTestId,
          getStoredMarks: () =>
            viewRef
              ? (viewRef.state.storedMarks ?? viewRef.state.selection.$from.marks())
              : null,
          scrollCache
        })

        // Clear any placeholder SSR child before mounting EditorView
        hostNode.innerHTML = ""
        hostNode.setAttribute("data-pm-mounted", "true")

        const view = new EditorView(hostNode, {
          state,
          ...baseProps,
          editable: () => !currentArgs.readOnly,
          nodeViews: createInlineChipNodeViews((chipId) => {
            Queue.offerUnsafe(queue, { _tag: "InlineChipRemoved", chipId })
          }),
          dispatchTransaction: (tr: Transaction) => {
            if (disposed || view.isDestroyed) return
            const nextState = view.state.apply(tr)
            view.updateState(nextState)
            if (tr.docChanged && !tr.getMeta("oaProgrammaticSync")) {
              const serialized = serializeDocToPrompt(nextState.doc)
              Queue.offerUnsafe(queue, {
                _tag: "DocChanged",
                value: serialized,
                isEmpty: isDocEmpty(nextState.doc)
              })
            }
          }
        })
        viewRef = view
        if (fallbackTestId) {
          view.dom.setAttribute("data-testid", fallbackTestId)
        }
        scrollCache.attach(view.dom)

        // Prevent bubbling synthetic keydown/input from ProseMirror back to the fallback host handler,
        // while letting unhandled Cmd/Ctrl shortcuts (e.g. Cmd+K, Cmd+B, Cmd+N, Cmd+,) bubble to document.
        const stopMountedKeyDown = (ev: KeyboardEvent) => {
          if (ev.target === hostNode) return
          if ((ev.metaKey || ev.ctrlKey) && !ev.defaultPrevented) {
            const k = ev.key.toLowerCase()
            if (k !== "enter" && !(ev.shiftKey && k === "v")) {
              return
            }
          }
          ev.stopPropagation()
        }
        const stopMountedInput = (ev: Event) => {
          if (ev.target !== hostNode) {
            ev.stopPropagation()
          }
        }
        view.dom.addEventListener("keydown", stopMountedKeyDown)
        view.dom.addEventListener("input", stopMountedInput)

        // Clicking any non-interactive blank area inside the composer card (including below the text
        // or in the empty footer space) must focus the ProseMirror input rather than blurring or
        // focusing the outer wrapper.
        const composerCard = hostNode.closest<HTMLElement>(".oa-composer-host")
        const INTERACTIVE_SELECTOR =
          'button, a, label, input, select, textarea, [role="button"], [role="option"], [role="dialog"], [role="listbox"], .oa-composer-popover'
        const onComposerCardMouseDown = (ev: MouseEvent) => {
          if (ev.button !== 0 || disposed || view.isDestroyed || currentArgs.readOnly) return
          const target = ev.target instanceof HTMLElement ? ev.target : null
          if (!target) return
          if (view.dom.contains(target)) return
          if (target.closest(INTERACTIVE_SELECTOR)) return
          ev.preventDefault()
          const endPos = Math.max(1, view.state.doc.content.size - 1)
          const tr = view.state.tr.setSelection(
            TextSelection.near(view.state.doc.resolve(endPos), -1)
          )
          view.dispatch(tr)
          view.focus()
        }
        composerCard?.addEventListener("mousedown", onComposerCardMouseDown)

        // Expose `.value` getter/setter on both `view.dom` and `hostNode` so BrowserHost
        // `HtmlLocator.value`, `type`, and direct DOM tests read/write the ProseMirror doc natively
        const defineValueProp = (target: HTMLElement) => {
          try {
            Object.defineProperty(target, "value", {
              configurable: true,
              get: () => serializeDocToPrompt(view.state.doc),
              set: (next: unknown) => {
                if (typeof next !== "string") return
                if (next === serializeDocToPrompt(view.state.doc)) return
                replaceDocFromPlainText(view, next, false)
              }
            })
          } catch {
            // Ignore if non-configurable in strict DOM mocks
          }
        }
        defineValueProp(view.dom)
        defineValueProp(hostNode)

        const hasDraggedFiles = (ev: DragEvent): boolean => {
          const types = ev.dataTransfer?.types
          if (!types) return false
          for (let i = 0; i < types.length; i += 1) {
            if (types[i] === "Files") return true
          }
          return false
        }
        const onDragEnter = (ev: DragEvent) => {
          if (!hasDraggedFiles(ev)) return
          ev.preventDefault()
          dragDepth += 1
          if (dragDepth === 1) {
            Queue.offerUnsafe(queue, { _tag: "DraggingChanged", dragging: true })
          }
        }
        const onDragLeave = (ev: DragEvent) => {
          if (!hasDraggedFiles(ev)) return
          dragDepth = Math.max(0, dragDepth - 1)
          if (dragDepth === 0) {
            Queue.offerUnsafe(queue, { _tag: "DraggingChanged", dragging: false })
          }
        }
        const onDropReset = () => {
          if (dragDepth > 0) {
            dragDepth = 0
            Queue.offerUnsafe(queue, { _tag: "DraggingChanged", dragging: false })
          }
        }
        hostNode.addEventListener("dragenter", onDragEnter)
        hostNode.addEventListener("dragleave", onDragLeave)
        hostNode.addEventListener("drop", onDropReset)

        const handle: ComposerEditorHandle = {
          engine: "prosemirror",
          focus: () => view.focus(),
          blur: () => {
            if (view.dom instanceof HTMLElement) view.dom.blur()
          },
          hasFocus: () => view.hasFocus(),
          setEditable: (editable) => {
            currentArgs = { ...currentArgs, readOnly: !editable }
            setEditorReadOnly(view, !editable)
            view.setProps({ editable: () => editable })
          },
          setPlaceholder: (text) => setDynamicPlaceholder(view, text),
          getSerializedPrompt: () => serializeDocToPrompt(view.state.doc),
          getDraftSnapshot: () => ({
            prompt: serializeDocToPrompt(view.state.doc),
            inlineChips: extractInlineChipsFromDoc(view.state.doc),
            docJson: view.state.doc.toJSON()
          }),
          restoreDraftSnapshot: (snapshot) => {
            if (snapshot.docJson && typeof snapshot.docJson === "object") {
              try {
                const safeJson = sanitizeDocJsonForgedLeaves(snapshot.docJson)
                const restored = PMNode.fromJSON(composerSchema, safeJson)
                const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, restored.content)
                const endPos = Math.max(1, tr.doc.content.size - 1)
                view.dispatch(
                  closeHistory(tr.setSelection(TextSelection.near(tr.doc.resolve(endPos), -1)))
                )
                return
              } catch {
                // Fall back to plain text restoration
              }
            }
            replaceDocFromPlainText(view, snapshot.prompt)
          },
          setPromptText: (text) => {
            replaceDocFromPlainText(view, text)
          },
          clear: () => {
            clearDismissedTriggerInView(view)
            replaceDocFromPlainText(view, "")
          },
          insertChip: (chip: ComposerInlineChipSpec, range) => {
            const pmNode = chipSpecToPMNode(chip)
            const spaceNode = composerSchema.text(" ")
            let tr = view.state.tr
            if (range) {
              const clampedFrom = Math.max(1, Math.min(view.state.doc.content.size - 1, range.from))
              const clampedTo = Math.max(clampedFrom, Math.min(view.state.doc.content.size - 1, range.to))
              tr = tr.replaceWith(clampedFrom, clampedTo, [pmNode, spaceNode])
            } else {
              tr = tr.replaceSelectionWith(pmNode, false).insertText(" ")
            }
            view.dispatch(closeHistory(tr).scrollIntoView())
            view.focus()
            return true
          },
          replaceRange: (from, to, textOrChip) => {
            const clampedFrom = Math.max(1, Math.min(view.state.doc.content.size - 1, from))
            const clampedTo = Math.max(clampedFrom, Math.min(view.state.doc.content.size - 1, to))
            const tr =
              typeof textOrChip === "string"
                ? view.state.tr.insertText(textOrChip, clampedFrom, clampedTo)
                : view.state.tr.replaceWith(clampedFrom, clampedTo, [
                    chipSpecToPMNode(textOrChip),
                    composerSchema.text(" ")
                  ])
            view.dispatch(closeHistory(tr).scrollIntoView())
            return true
          },
          setGhostSuggestion: (text) => setGhostTextSuggestion(view, text),
          setDictationPartial: (text) =>
            setDictationStateInView(view, text !== null, text ?? ""),
          getTriggerAnchorRect: () => getCaretAnchorRect(view)
        }

        const unregisterHandle = registerComposerHandle(initialArgs.handleKey, handle)

        if (usedPreMountDraft) {
          Queue.offerUnsafe(queue, {
            _tag: "DocChanged",
            value: serializeDocToPrompt(view.state.doc),
            isEmpty: isDocEmpty(view.state.doc)
          })
        }

        if (hadPreMountFocus) {
          view.focus()
        } else if (initialArgs.autoFocus) {
          const focusIfIdle = () => {
            if (disposed || view.isDestroyed || currentArgs.readOnly) return
            const active = document.activeElement
            const activeTag = active?.tagName
            const activeIsOtherInput =
              active !== null &&
              active !== view.dom &&
              !view.dom.contains(active) &&
              (activeTag === "INPUT" ||
                activeTag === "TEXTAREA" ||
                activeTag === "SELECT" ||
                (active instanceof HTMLElement && active.isContentEditable))
            if (!activeIsOtherInput) {
              view.focus()
            }
          }
          queueMicrotask(focusIfIdle)
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(focusIfIdle)
          }
        }

        // Reactive args sync via `changes` Stream (no plugin teardown!)
        yield* Effect.forkScoped(
          Stream.runForEach(changes, (nextArgs) =>
            Effect.sync(() => {
              if (disposed || view.isDestroyed) return
              const prevArgs = currentArgs
              currentArgs = nextArgs

              if (nextArgs.placeholder !== prevArgs.placeholder) {
                setDynamicPlaceholder(view, nextArgs.placeholder)
              }
              if (nextArgs.readOnly !== prevArgs.readOnly) {
                setEditorReadOnly(view, nextArgs.readOnly)
                view.setProps({ editable: () => !nextArgs.readOnly })
              }
              if (nextArgs.activeGhostSuggestion !== prevArgs.activeGhostSuggestion) {
                setGhostTextSuggestion(view, nextArgs.activeGhostSuggestion)
              }
              if (
                nextArgs.isDictating !== prevArgs.isDictating ||
                nextArgs.voicePartial !== prevArgs.voicePartial
              ) {
                setDictationStateInView(view, nextArgs.isDictating, nextArgs.voicePartial)
              }
              // Sync programmatic prompt changes ONLY when promptSyncVersion advances
              // (submit clear, history recall, stash restore, prefill, suggestion accept),
              // never clobbering live ProseMirror state, IME compositions, or inline atomic chips.
              if (
                nextArgs.promptSyncVersion !== prevArgs.promptSyncVersion &&
                nextArgs.prompt !== serializeDocToPrompt(view.state.doc)
              ) {
                replaceDocFromPlainText(view, nextArgs.prompt)
              }
            })
          )
        )

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true
            unregisterHandle()
            scrollCache.dispose()
            view.dom.removeEventListener("keydown", stopMountedKeyDown)
            view.dom.removeEventListener("input", stopMountedInput)
            composerCard?.removeEventListener("mousedown", onComposerCardMouseDown)
            hostNode.removeEventListener("dragenter", onDragEnter)
            hostNode.removeEventListener("dragleave", onDragLeave)
            hostNode.removeEventListener("drop", onDropReset)
            hostNode.removeAttribute("data-pm-mounted")
            if (fallbackTextarea && fallbackTestId) {
              fallbackTextarea.setAttribute("data-testid", fallbackTestId)
              fallbackTextarea.removeAttribute("aria-hidden")
              fallbackTextarea.removeAttribute("tabindex")
              view.dom.removeAttribute("data-testid")
            }
            view.destroy()
          })
        )
      })
    )
)

export interface RenderProseMirrorEditorOpts<Msg> {
  readonly prompt: string
  readonly promptSyncVersion: number
  readonly placeholder: string
  readonly ariaLabel: string
  readonly testId: string
  readonly autoFocus: boolean
  readonly readOnly: boolean
  readonly running: boolean
  readonly dispatchMode: ComposerDispatchMode
  readonly isEditingQueued: boolean
  readonly mentionPopoverOpen: boolean
  readonly hasPromptHistory: boolean
  readonly historyActive: boolean
  readonly activeGhostSuggestion: string | null
  readonly ghostSuggestionCount: number
  readonly isDictating: boolean
  readonly voicePartial: string
  readonly onFallbackInput: (value: string) => Msg
  readonly onFallbackKeyDown: (ev: {
    readonly key: string
    readonly shift: boolean
    readonly ctrl: boolean
    readonly alt: boolean
    readonly meta: boolean
    readonly composing: boolean
  }) => Msg | undefined
  readonly onPortEvent: (ev: ComposerEditorEvent) => Msg
}

export const renderProseMirrorEditor = <Msg>(
  h: Html.H<Msg>,
  opts: RenderProseMirrorEditorOpts<Msg>
) => {
  const isEmpty = opts.prompt.length === 0
  return h.div
    .key("composer-prosemirror-wrap")
    .class("oa-composer-pm-wrap")
    .attrs({
      "data-oa-pm-wrap": "true",
      "data-doc-empty": isEmpty ? "true" : "false"
    })
    .children(
      // Live Direct Headless ProseMirror surface (mounted synchronously in browsers via effect/ui Mount)
      h.div
        .key("composer-prosemirror-host")
        .class("oa-composer-pm-host")
        .attrs({
          "data-oa-editor": "prosemirror",
          "data-doc-empty": isEmpty ? "true" : "false",
          "data-doc-placeholder": isEmpty && opts.placeholder.length > 0 ? "true" : "false",
          "data-read-only": opts.readOnly ? "true" : undefined
        })
        .onMount(
          AttachProseMirrorEditor({
            handleKey: opts.testId,
            prompt: opts.prompt,
            promptSyncVersion: opts.promptSyncVersion,
            placeholder: opts.placeholder,
            ariaLabel: opts.ariaLabel,
            readOnly: opts.readOnly,
            autoFocus: opts.autoFocus,
            running: opts.running,
            dispatchMode: opts.dispatchMode,
            isEditingQueued: opts.isEditingQueued,
            mentionPopoverOpen: opts.mentionPopoverOpen,
            hasPromptHistory: opts.hasPromptHistory,
            historyActive: opts.historyActive,
            activeGhostSuggestion: opts.activeGhostSuggestion,
            ghostSuggestionCount: opts.ghostSuggestionCount,
            isDictating: opts.isDictating,
            voicePartial: opts.voicePartial
          }).pipe(Mount.map((ev) => opts.onPortEvent(ev)))
        ),
      // Progressive-enhancement / SSR / TestHost stand-in textarea (hidden immediately via CSS
      // when `[data-pm-mounted="true"]` mounts, transferring any pre-mount keystrokes into PM)
      primitiveTextarea(h)
        .key("composer-prosemirror-fallback")
        .class("oa-composer-textarea oa-composer-pm-fallback")
        .attrs({
          rows: "1",
          placeholder: opts.placeholder,
          "aria-label": opts.ariaLabel,
          "aria-readonly": opts.readOnly ? "true" : undefined,
          "data-testid": opts.testId,
          "data-oa-editor": "prosemirror",
          "data-doc-empty": isEmpty ? "true" : "false",
          "data-doc-placeholder": isEmpty && opts.placeholder.length > 0 ? "true" : "false",
          "data-read-only": opts.readOnly ? "true" : undefined,
          autofocus: opts.autoFocus ? "" : undefined
        })
        .value(opts.prompt)
        .on("input", ({ value }) => opts.onFallbackInput(value))
        .on("keydown", (ev) => opts.onFallbackKeyDown(ev), { preventDefault: true })
    )
}
