import { Plugin, PluginKey, type EditorState } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import type { ComposerAnchorRect } from "../../editorPort.ts"

/**
 * Suggestion Trigger Tracking & Caret Anchoring Plugin:
 *
 * - Tracks `dismissedTriggerFrom` (mapped through `tr.mapping.mapResult` on every edit!)
 *   so pressing `Escape` dismisses an `@` / `/` / `#` / `:` popover and **keeps it closed**
 *   while typing further characters after that trigger until the user deletes the trigger
 *   character or types a new trigger.
 * - Detects active trigger boundaries (`@`, `/`, `#`, `:`) directly at the caret and computes
 *   the viewport anchor rect via `view.coordsAtPos(from)` for `@floating-ui/dom`.
 */

export interface SuggestionDismissState {
  readonly dismissedTriggerFrom: number | null
}

export const suggestionsPluginKey = new PluginKey<SuggestionDismissState>("oa/suggestions")

export const dismissActiveTriggerInView = (view: EditorView, triggerFrom: number): void => {
  view.dispatch(
    view.state.tr
      .setMeta(suggestionsPluginKey, { dismissedTriggerFrom: triggerFrom })
      .setMeta("addToHistory", false)
  )
}

export const clearDismissedTriggerInView = (view: EditorView): void => {
  const prev = suggestionsPluginKey.getState(view.state)
  if (!prev || prev.dismissedTriggerFrom === null) return
  view.dispatch(
    view.state.tr
      .setMeta(suggestionsPluginKey, { dismissedTriggerFrom: null })
      .setMeta("addToHistory", false)
  )
}

export const isTriggerDismissedAt = (state: EditorState, triggerFrom: number): boolean => {
  const st = suggestionsPluginKey.getState(state)
  return st !== undefined && st.dismissedTriggerFrom === triggerFrom
}

export const detectEmojiShortcodeAtCaret = (
  textBeforeCaret: string
): { readonly query: string; readonly fromOffset: number } | null => {
  const m = /(?:^|\s):([a-z0-9_+-]{2,24})$/i.exec(textBeforeCaret)
  if (!m) return null
  const colonIdx = textBeforeCaret.lastIndexOf(":")
  if (colonIdx < 0) return null
  return {
    query: m[1]!.toLowerCase(),
    fromOffset: colonIdx
  }
}

export const getCaretAnchorRect = (view: EditorView): ComposerAnchorRect | null => {
  try {
    const pos = view.state.selection.from
    const coords = view.coordsAtPos(pos)
    return {
      left: coords.left,
      top: coords.top,
      right: coords.right,
      bottom: coords.bottom,
      width: Math.max(1, coords.right - coords.left),
      height: Math.max(16, coords.bottom - coords.top)
    }
  } catch {
    const rect = view.dom.getBoundingClientRect()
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

export const createSuggestionsPlugin = (): Plugin =>
  new Plugin<SuggestionDismissState>({
    key: suggestionsPluginKey,
    state: {
      init: () => ({ dismissedTriggerFrom: null }),
      apply: (tr, prev) => {
        const meta = tr.getMeta(suggestionsPluginKey) as SuggestionDismissState | undefined
        if (meta && typeof meta === "object" && "dismissedTriggerFrom" in meta) {
          return { dismissedTriggerFrom: meta.dismissedTriggerFrom }
        }
        if (prev.dismissedTriggerFrom === null) return prev
        if (!tr.docChanged) return prev
        const mapped = tr.mapping.mapResult(prev.dismissedTriggerFrom)
        if (mapped.deleted) {
          return { dismissedTriggerFrom: null }
        }
        // If the trigger character itself at mapped.pos was deleted/changed, clear dismissal
        if (mapped.pos < 0 || mapped.pos + 1 > tr.doc.content.size) {
          return { dismissedTriggerFrom: null }
        }
        const ch = tr.doc.textBetween(mapped.pos, mapped.pos + 1)
        if (ch !== "@" && ch !== "/" && ch !== "#" && ch !== ":") {
          return { dismissedTriggerFrom: null }
        }
        return { dismissedTriggerFrom: mapped.pos }
      }
    }
  })
