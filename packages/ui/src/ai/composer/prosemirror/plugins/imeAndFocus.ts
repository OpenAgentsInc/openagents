import { Plugin, PluginKey, TextSelection } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view"
import { isDocSingleEmptyParagraph } from "../schema.ts"

/**
 * Browser IME, Caret & Focus Stabilization Pack:
 * - `caretInsideEmptyDocPlugin`: Chromium/Electron fix collapsing DOM selection onto pos 1
 *   when focusing a single empty textblock so the blinking caret never vanishes.
 * - `collapseSelectionOnEmptyDocPlugin`: ensures empty docs never retain a stale range selection.
 * - `compositionEdgeGuardPlugin`: Chromium IME guard inserting a temporary `\u200B` anchor at
 *   mark/node boundaries (`$from.textOffset === 0`) and stripping it 25 ms after `compositionend`.
 * - `readOnlyCompositionEndPlugin`: gracefully clears composition state if `editable` flips false.
 * - `readOnlyKeepsFocusPlugin`: retains `tabindex="0"` + `aria-readonly="true"` and blocks
 *   `beforeinput` instead of blurring focus to `document.body`.
 * - `listMarkerStandInPlugin`: macOS Chromium Korean Hangul stand-in widget (`\u200B`) so list
 *   input rules never swallow the first Hangul glyph.
 */

const HANGUL_RE = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/

const isDesktopChromium = (): boolean => {
  if (typeof navigator === "undefined") return false
  return /Chrome\/\d/.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent)
}

export const caretInsideEmptyDocPluginKey = new PluginKey("oa/caretInsideEmptyDoc")

export const createCaretInsideEmptyDocPlugin = (): Plugin =>
  new Plugin({
    key: caretInsideEmptyDocPluginKey,
    props: {
      handleDOMEvents: {
        focus: (view) => {
          if (!isDesktopChromium()) return false
          if (!isDocSingleEmptyParagraph(view.state.doc)) return false
          if (typeof window === "undefined" || typeof window.getSelection !== "function") return false
          try {
            const domPos = view.domAtPos(1)
            const sel = window.getSelection()
            if (sel) {
              sel.collapse(domPos.node, domPos.offset)
            }
          } catch {
            // Safe no-op if DOM range unavailable
          }
          return false
        }
      }
    }
  })

export const collapseSelectionOnEmptyDocPluginKey = new PluginKey("oa/collapseSelectionOnEmptyDoc")

export const createCollapseSelectionOnEmptyDocPlugin = (): Plugin =>
  new Plugin({
    key: collapseSelectionOnEmptyDocPluginKey,
    appendTransaction: (_trs, _oldState, newState) => {
      if (!isDocSingleEmptyParagraph(newState.doc)) return null
      if (newState.selection.empty) return null
      return newState.tr
        .setSelection(TextSelection.create(newState.doc, 1))
        .setMeta("addToHistory", false)
    }
  })

export const compositionEdgeGuardPluginKey = new PluginKey<number | null>("oa/compositionEdgeGuard")

export const createCompositionEdgeGuardPlugin = (): Plugin => {
  let cleanupTimer: ReturnType<typeof setTimeout> | null = null

  return new Plugin<number | null>({
    key: compositionEdgeGuardPluginKey,
    state: {
      init: () => null,
      apply: (tr, prev) => {
        const meta = tr.getMeta(compositionEdgeGuardPluginKey)
        if (meta === null) return null
        if (typeof meta === "number") return meta
        if (prev !== null && tr.docChanged) {
          const mapped = tr.mapping.mapResult(prev)
          return mapped.deleted ? null : mapped.pos
        }
        return prev
      }
    },
    props: {
      handleDOMEvents: {
        compositionstart: (view) => {
          const { selection } = view.state
          if (!selection.empty) return false
          const { $from } = selection
          if ($from.textOffset !== 0) return false
          const before = $from.nodeBefore
          if (!before) return false
          const activeMarks = view.state.storedMarks ?? $from.marks()
          const marksDiffer =
            before.marks.length !== activeMarks.length ||
            before.marks.some((m) => !m.isInSet(activeMarks))
          if (!marksDiffer) return false
          const pos = $from.pos
          const tr = view.state.tr
            .insertText("\u200B", pos, pos)
            .setMeta(compositionEdgeGuardPluginKey, pos)
            .setMeta("addToHistory", false)
          view.dispatch(tr)
          return false
        },
        compositionend: (view) => {
          if (cleanupTimer !== null) clearTimeout(cleanupTimer)
          cleanupTimer = setTimeout(() => {
            cleanupTimer = null
            if (view.isDestroyed) return
            const guardPos = compositionEdgeGuardPluginKey.getState(view.state)
            if (guardPos === null || guardPos === undefined) return
            if (guardPos >= 0 && guardPos + 1 <= view.state.doc.content.size) {
              const ch = view.state.doc.textBetween(guardPos, guardPos + 1)
              if (ch === "\u200B") {
                view.dispatch(
                  view.state.tr
                    .delete(guardPos, guardPos + 1)
                    .setMeta(compositionEdgeGuardPluginKey, null)
                    .setMeta("addToHistory", false)
                )
                return
              }
            }
            view.dispatch(
              view.state.tr
                .setMeta(compositionEdgeGuardPluginKey, null)
                .setMeta("addToHistory", false)
            )
          }, 25)
          return false
        }
      }
    },
    view: () => ({
      destroy: () => {
        if (cleanupTimer !== null) {
          clearTimeout(cleanupTimer)
          cleanupTimer = null
        }
      }
    })
  })
}

export const readOnlyPluginKey = new PluginKey<boolean>("oa/readOnlyKeepsFocus")

export const setEditorReadOnly = (view: EditorView, readOnly: boolean): void => {
  const prev = readOnlyPluginKey.getState(view.state) ?? false
  if (prev === readOnly) return
  view.dispatch(view.state.tr.setMeta(readOnlyPluginKey, readOnly).setMeta("addToHistory", false))
}

export const createReadOnlyKeepsFocusPlugin = (initialReadOnly = false): Plugin =>
  new Plugin<boolean>({
    key: readOnlyPluginKey,
    state: {
      init: () => initialReadOnly,
      apply: (tr, prev) => {
        const next = tr.getMeta(readOnlyPluginKey)
        return typeof next === "boolean" ? next : prev
      }
    },
    props: {
      attributes: (state) => {
        const ro = readOnlyPluginKey.getState(state) ?? false
        return ro
          ? {
              tabindex: "0",
              "aria-readonly": "true",
              "data-read-only": "true"
            }
          : {
              tabindex: "0"
            }
      },
      handleDOMEvents: {
        beforeinput: (view, event) => {
          if (readOnlyPluginKey.getState(view.state)) {
            event.preventDefault()
            return true
          }
          return false
        },
        compositionend: (view) => {
          if (readOnlyPluginKey.getState(view.state)) {
            // Mirror `readOnlyCompositionEnd`: flush stale selection on microtask so dead IME never wedges
            queueMicrotask(() => {
              if (!view.isDestroyed) {
                view.dispatch(view.state.tr.setMeta("addToHistory", false))
              }
            })
          }
          return false
        }
      }
    }
  })

export const listMarkerStandInPluginKey = new PluginKey<{ readonly pos: number; readonly len: number } | null>(
  "oa/listMarkerStandIn"
)

export const createListMarkerStandInPlugin = (): Plugin =>
  new Plugin<{ readonly pos: number; readonly len: number } | null>({
    key: listMarkerStandInPluginKey,
    state: {
      init: () => null,
      apply: (tr, prev) => {
        const meta = tr.getMeta(listMarkerStandInPluginKey)
        if (meta === null) return null
        if (meta && typeof meta === "object" && "pos" in meta) {
          return meta as { readonly pos: number; readonly len: number }
        }
        if (tr.docChanged) return null
        return prev
      }
    },
    props: {
      handleDOMEvents: {
        beforeinput: (view, event) => {
          const inputEv = event as InputEvent
          const data = typeof inputEv.data === "string" ? inputEv.data : ""
          if (data.length < 2 || !HANGUL_RE.test(data)) return false
          const { $from } = view.state.selection
          let insideListItem = false
          for (let d = $from.depth; d > 0; d -= 1) {
            if ($from.node(d).type.name === "listItem") {
              insideListItem = true
              break
            }
          }
          if (!insideListItem || $from.parentOffset !== 0) return false
          view.dispatch(
            view.state.tr
              .setMeta(listMarkerStandInPluginKey, { pos: $from.pos, len: data.length })
              .setMeta("addToHistory", false)
          )
          return false
        }
      },
      decorations: (state) => {
        const standIn = listMarkerStandInPluginKey.getState(state)
        if (!standIn || standIn.pos < 0 || standIn.pos > state.doc.content.size) {
          return DecorationSet.empty
        }
        return DecorationSet.create(state.doc, [
          Decoration.widget(
            standIn.pos,
            () => {
              const span = document.createElement("span")
              span.setAttribute("aria-hidden", "true")
              span.className = "oa-pm-list-standin"
              span.textContent = "\u200B".repeat(Math.max(1, standIn.len - 1))
              return span
            },
            { side: -1 }
          )
        ])
      }
    }
  })
