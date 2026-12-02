import { Plugin, PluginKey } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view"

/**
 * Voice Dictation Streaming Decoration Plugin (`dictation` pattern):
 *
 * While `voiceState === "dictating"`, renders the live streaming partial transcript
 * inline at the caret as `span[data-dictation="true"]` followed by an animated
 * trailing cursor widget (`{ side: 1 }`).
 */

export interface DictationPluginState {
  readonly active: boolean
  readonly partial: string
}

export const dictationPluginKey = new PluginKey<DictationPluginState>("oa/dictation")

export const setDictationStateInView = (
  view: EditorView,
  active: boolean,
  partial: string
): void => {
  const prev = dictationPluginKey.getState(view.state)
  if (prev && prev.active === active && prev.partial === partial) return
  view.dispatch(
    view.state.tr
      .setMeta(dictationPluginKey, { active, partial })
      .setMeta("addToHistory", false)
  )
}

export const createDictationPlugin = (
  initialActive = false,
  initialPartial = ""
): Plugin =>
  new Plugin<DictationPluginState>({
    key: dictationPluginKey,
    state: {
      init: () => ({ active: initialActive, partial: initialPartial }),
      apply: (tr, prev) => {
        const next = tr.getMeta(dictationPluginKey) as DictationPluginState | undefined
        return next ?? prev
      }
    },
    props: {
      decorations: (state) => {
        const st = dictationPluginKey.getState(state)
        if (!st || !st.active) return DecorationSet.empty
        const pos = state.selection.to
        const partial = st.partial
        return DecorationSet.create(state.doc, [
          Decoration.widget(
            pos,
            () => {
              const wrap = document.createElement("span")
              wrap.className = "oa-pm-dictation-stream"
              wrap.setAttribute("data-dictation", "true")
              wrap.setAttribute("aria-live", "polite")
              if (partial.length > 0) {
                const textSpan = document.createElement("span")
                textSpan.className = "oa-pm-dictation-partial"
                textSpan.textContent = partial
                wrap.appendChild(textSpan)
              }
              const caret = document.createElement("span")
              caret.className = "oa-pm-dictation-cursor"
              caret.setAttribute("aria-hidden", "true")
              wrap.appendChild(caret)
              return wrap
            },
            { side: 1 }
          )
        ])
      }
    }
  })
