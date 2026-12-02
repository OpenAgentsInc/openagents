import { Plugin, PluginKey } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view"
import { isDocSingleEmptyParagraph } from "../schema.ts"

/**
 * Inline ACP Prompt-Suggestion Ghost Text Plugin (`ccdGhostText` pattern):
 *
 * Renders an inline `Decoration.widget(pos, () => span[aria-hidden=true], { side: 1 })`
 * directly at the caret inside ProseMirror when the doc is empty (or matching a prefix)
 * and a suggestion is active.
 * - `Tab` accepts the ghost suggestion
 * - `Alt+]` cycles through suggestions
 * - `Escape` dispatches `tr.setMeta(ghostTextPluginKey, { type: "dismiss" })`
 */

export interface GhostTextPluginState {
  readonly text: string | null
  readonly dismissed: boolean
}

export const ghostTextPluginKey = new PluginKey<GhostTextPluginState>("oa/ghostText")

export const setGhostTextSuggestion = (view: EditorView, text: string | null): void => {
  const prev = ghostTextPluginKey.getState(view.state)
  if (prev && prev.text === text && !prev.dismissed) return
  view.dispatch(
    view.state.tr
      .setMeta(ghostTextPluginKey, { type: "set", text })
      .setMeta("addToHistory", false)
  )
}

export const dismissGhostTextInView = (view: EditorView): void => {
  view.dispatch(
    view.state.tr.setMeta(ghostTextPluginKey, { type: "dismiss" }).setMeta("addToHistory", false)
  )
}

export const createGhostTextPlugin = (initialText: string | null = null): Plugin =>
  new Plugin<GhostTextPluginState>({
    key: ghostTextPluginKey,
    state: {
      init: () => ({ text: initialText, dismissed: false }),
      apply: (tr, prev) => {
        const meta = tr.getMeta(ghostTextPluginKey) as
          | { readonly type: "set"; readonly text: string | null }
          | { readonly type: "dismiss" }
          | undefined
        if (meta?.type === "dismiss") {
          return { text: prev.text, dismissed: true }
        }
        if (meta?.type === "set") {
          return { text: meta.text, dismissed: false }
        }
        if (tr.docChanged && prev.dismissed && isDocSingleEmptyParagraph(tr.doc)) {
          return { text: prev.text, dismissed: false }
        }
        return prev
      }
    },
    props: {
      decorations: (state) => {
        const st = ghostTextPluginKey.getState(state)
        if (!st || st.dismissed || !st.text || st.text.length === 0) {
          return DecorationSet.empty
        }
        if (!state.selection.empty || !isDocSingleEmptyParagraph(state.doc)) {
          return DecorationSet.empty
        }
        const pos = state.selection.from
        const suggestionText = st.text
        return DecorationSet.create(state.doc, [
          Decoration.widget(
            pos,
            () => {
              const span = document.createElement("span")
              span.className = "oa-pm-ghost-text"
              span.setAttribute("aria-hidden", "true")
              span.setAttribute("data-prompt-suggestion-ghost", "true")
              span.setAttribute("data-testid", "oa-pm-ghost-text")
              span.textContent = suggestionText
              return span
            },
            { side: 1 }
          )
        ])
      }
    }
  })
