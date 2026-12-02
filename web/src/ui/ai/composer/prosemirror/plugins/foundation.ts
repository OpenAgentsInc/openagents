import { closeHistory, history } from "prosemirror-history"
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view"
import { composerSchema, isDocEmpty, isDocSingleEmptyParagraph } from "../schema.ts"

/**
 * Foundation ProseMirror plugin pack:
 * - `docEmptyAttributePlugin`: writes `data-doc-empty` and `data-doc-placeholder`
 *   directly on `.ProseMirror` + outer `[data-oa-editor]` for zero-re-render CSS `:has()`.
 * - `dynamicPlaceholderPlugin`: mutable placeholder text via transaction meta (zero teardown).
 * - `trailingParagraphPlugin`: always ensures an editable trailing `<p>` after code/lists.
 * - `baseDirectionPlugin` + `mixedDirectionArrowsPlugin`: RTL/LTR detection & visual stepping.
 * - `undoStopsPlugin` + `history({ depth: 500 })`: logical undo chunks via `closeHistory`.
 */

const RTL_CHAR_RE = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/
const LTR_CHAR_RE = /[A-Za-z\u00C0-\u02B8\u0300-\u0590]/

export const detectBaseDirection = (text: string): "rtl" | "ltr" => {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (RTL_CHAR_RE.test(ch)) return "rtl"
    if (LTR_CHAR_RE.test(ch)) return "ltr"
  }
  return "ltr"
}

export const docEmptyPluginKey = new PluginKey<{ readonly empty: boolean; readonly placeholder: boolean }>(
  "oa/docEmptyAttribute"
)

export const createDocEmptyAttributePlugin = (hostEl?: HTMLElement | null): Plugin => {
  const syncHost = (empty: boolean, placeholder: boolean) => {
    if (!hostEl) return
    hostEl.setAttribute("data-doc-empty", empty ? "true" : "false")
    hostEl.setAttribute("data-doc-placeholder", placeholder ? "true" : "false")
  }

  return new Plugin({
    key: docEmptyPluginKey,
    state: {
      init: (_cfg, state) => {
        const empty = isDocEmpty(state.doc)
        const placeholder = isDocSingleEmptyParagraph(state.doc)
        syncHost(empty, placeholder)
        return { empty, placeholder }
      },
      apply: (tr, prev, _oldState, newState) => {
        if (!tr.docChanged) return prev
        const empty = isDocEmpty(newState.doc)
        const placeholder = isDocSingleEmptyParagraph(newState.doc)
        syncHost(empty, placeholder)
        return { empty, placeholder }
      }
    },
    props: {
      attributes: (state) => {
        const st = docEmptyPluginKey.getState(state)
        const empty = st ? st.empty : isDocEmpty(state.doc)
        const placeholder = st ? st.placeholder : isDocSingleEmptyParagraph(state.doc)
        return {
          "data-doc-empty": empty ? "true" : "false",
          "data-doc-placeholder": placeholder ? "true" : "false"
        }
      }
    }
  })
}

export const placeholderPluginKey = new PluginKey<string>("oa/dynamicPlaceholder")

export const setDynamicPlaceholder = (view: EditorView, text: string): void => {
  const current = placeholderPluginKey.getState(view.state)
  if (current === text) return
  view.dispatch(view.state.tr.setMeta(placeholderPluginKey, text).setMeta("addToHistory", false))
}

export const createDynamicPlaceholderPlugin = (initialPlaceholder: string): Plugin =>
  new Plugin<string>({
    key: placeholderPluginKey,
    state: {
      init: () => initialPlaceholder,
      apply: (tr, prev) => {
        const next = tr.getMeta(placeholderPluginKey)
        return typeof next === "string" ? next : prev
      }
    },
    props: {
      decorations: (state: EditorState) => {
        const text = placeholderPluginKey.getState(state) ?? ""
        if (text.length === 0 || !isDocSingleEmptyParagraph(state.doc)) {
          return DecorationSet.empty
        }
        const first = state.doc.firstChild
        if (!first) return DecorationSet.empty
        return DecorationSet.create(state.doc, [
          Decoration.node(0, first.nodeSize, {
            class: "is-editor-empty",
            "data-placeholder": text
          })
        ])
      }
    }
  })

export const trailingParagraphPluginKey = new PluginKey("oa/trailingParagraph")

export const createTrailingParagraphPlugin = (): Plugin =>
  new Plugin({
    key: trailingParagraphPluginKey,
    appendTransaction: (transactions, _oldState, newState) => {
      if (!transactions.some((tr) => tr.docChanged)) return null
      const last = newState.doc.lastChild
      if (!last || last.type === composerSchema.nodes["paragraph"]) return null
      const tr = newState.tr.insert(
        newState.doc.content.size,
        composerSchema.nodes["paragraph"]!.create()
      )
      return tr.setMeta("addToHistory", false)
    }
  })

export const baseDirectionPluginKey = new PluginKey<"rtl" | "ltr">("oa/baseDirection")

export const createBaseDirectionPlugin = (): Plugin =>
  new Plugin<"rtl" | "ltr">({
    key: baseDirectionPluginKey,
    state: {
      init: (_cfg, state) => detectBaseDirection(state.doc.textContent),
      apply: (tr, prev, _old, next) => (tr.docChanged ? detectBaseDirection(next.doc.textContent) : prev)
    },
    props: {
      attributes: (state) => ({
        dir: baseDirectionPluginKey.getState(state) ?? "ltr"
      })
    }
  })

export const mixedDirectionArrowsPluginKey = new PluginKey("oa/mixedDirectionArrows")

export const createMixedDirectionArrowsPlugin = (): Plugin =>
  new Plugin({
    key: mixedDirectionArrowsPluginKey,
    props: {
      handleKeyDown: (view, event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false
        const dir = baseDirectionPluginKey.getState(view.state) ?? "ltr"
        if (dir !== "rtl") return false
        const { selection } = view.state
        if (!selection.empty) return false
        // In RTL base direction, ArrowLeft moves logically forward and ArrowRight backward
        const delta = event.key === "ArrowLeft" ? 1 : -1
        const nextPos = selection.from + delta
        if (nextPos < 0 || nextPos > view.state.doc.content.size) return false
        const $pos = view.state.doc.resolve(nextPos)
        if (!$pos.parent.isTextblock) return false
        view.dispatch(view.state.tr.setSelection(TextSelection.near($pos, delta)))
        return true
      }
    }
  })

export const undoStopsPluginKey = new PluginKey("oa/undoStops")

/**
 * Inserts explicit history barriers (`closeHistory`) when transitioning into whitespace
 * or after programmatic/paste steps so `Cmd+Z` undoes logical phrases rather than entire drafts.
 */
export const createUndoStopsPlugin = (): Plugin =>
  new Plugin({
    key: undoStopsPluginKey,
    appendTransaction: (transactions, oldState, newState) => {
      if (!transactions.some((tr) => tr.docChanged)) return null
      if (transactions.some((tr) => tr.getMeta("addToHistory") === false || tr.getMeta("history$"))) {
        return null
      }
      const { $from } = newState.selection
      if (!$from.parent.isTextblock || $from.parentOffset === 0) return null
      const oldLen = oldState.doc.content.size
      const newLen = newState.doc.content.size
      if (newLen !== oldLen + 1) return null
      const charBefore = $from.parent.textBetween($from.parentOffset - 1, $from.parentOffset)
      const prevChar =
        $from.parentOffset >= 2
          ? $from.parent.textBetween($from.parentOffset - 2, $from.parentOffset - 1)
          : ""
      if (/\s/.test(charBefore) && prevChar.length > 0 && !/\s/.test(prevChar)) {
        return closeHistory(newState.tr)
      }
      return null
    }
  })

export const createComposerHistoryPlugin = (): Plugin => history({ depth: 500 })

export const applyCloseHistory = (tr: Transaction): Transaction => closeHistory(tr)
