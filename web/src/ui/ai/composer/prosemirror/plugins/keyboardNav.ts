import { baseKeymap, chainCommands, exitCode, toggleMark } from "prosemirror-commands"
import { closeHistory, redo, undo } from "prosemirror-history"
import {
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule
} from "prosemirror-inputrules"
import { keymap } from "prosemirror-keymap"
import { liftListItem, splitListItem } from "prosemirror-schema-list"
import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type Command,
  type EditorState
} from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { composerSchema, isInlineChipNode } from "../schema.ts"
import { baseDirectionPluginKey } from "./foundation.ts"

/**
 * Keyboard Navigation, Block Escape & Markdown Input Rules Pack:
 * - `PTagShiftEnterCreate`: closing ```` ``` ```` `Enter` fence exit, `Shift-Enter` / `Alt-Enter`
 *   with `closeHistory` + `scrollIntoView()`, bare `Enter` deferred to host submit.
 * - `CodeBlockKeyboardNav`, `InlineCodeKeyboardNav`, `HeadingKeyboardNav`, `StrikeKeyboardNav`.
 * - `listBackspace`: lifts single-child last `listItem`.
 * - `linkBoundary`: strips `link` from `storedMarks` at leading edge of a link mark.
 * - `caretBeforeChip`: clean selection/arrow handling adjacent to atomic inline chips.
 * - `emphasisChords`: `Mod-i` italic, `Mod-b` bold (only with non-empty selection so empty
 *   `Cmd+B` never conflicts with sidebar toggle).
 */

const CLOSING_CODE_FENCE_RE = /(^|\n)```[ \t]*$/

export const tryExitCodeFenceOnEnter: Command = (state, dispatch) => {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parent.type !== composerSchema.nodes["codeBlock"]) return false
  if ($from.parentOffset !== $from.parent.content.size) return false
  const text = $from.parent.textContent
  const match = CLOSING_CODE_FENCE_RE.exec(text)
  if (!match) return false

  if (dispatch) {
    const stripLen = match[0].length
    const blockStart = $from.start()
    const deleteFrom = blockStart + text.length - stripLen
    const deleteTo = blockStart + text.length
    let tr = state.tr.delete(deleteFrom, deleteTo)
    const afterCodeBlock = tr.mapping.map($from.after())
    tr = tr.insert(afterCodeBlock, composerSchema.nodes["paragraph"]!.create())
    tr = tr.setSelection(TextSelection.create(tr.doc, afterCodeBlock + 1))
    tr = closeHistory(tr).scrollIntoView()
    dispatch(tr)
  }
  return true
}

const insertNewlineWithHistoryStop: Command = (state, dispatch, view) => {
  if (tryExitCodeFenceOnEnter(state, dispatch, view)) return true
  const { $from } = state.selection
  if ($from.parent.type === composerSchema.nodes["codeBlock"]) {
    if (dispatch) {
      dispatch(closeHistory(state.tr.insertText("\n")).scrollIntoView())
    }
    return true
  }
  const splitList = splitListItem(composerSchema.nodes["listItem"]!)
  if (splitList(state, (tr) => dispatch?.(closeHistory(tr).scrollIntoView()))) {
    return true
  }
  if (dispatch) {
    const tr = state.tr.split($from.pos)
    dispatch(closeHistory(tr).scrollIntoView())
  }
  return true
}

const escapeAboveLeadingBlock = (blockName: "codeBlock" | "heading"): Command => (state, dispatch) => {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parent.type.name !== blockName) return false
  if ($from.before() !== 0 || $from.parentOffset !== 0) return false
  if (dispatch) {
    const tr = state.tr.insert(0, composerSchema.nodes["paragraph"]!.create())
    dispatch(tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView())
  }
  return true
}

const escapeBelowTrailingHeading: Command = (state, dispatch) => {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parent.type.name !== "heading") return false
  if ($from.after() !== state.doc.content.size || $from.parentOffset !== $from.parent.content.size) {
    return false
  }
  if (dispatch) {
    const insertAt = state.doc.content.size
    const tr = state.tr.insert(insertAt, composerSchema.nodes["paragraph"]!.create())
    dispatch(tr.setSelection(TextSelection.create(tr.doc, insertAt + 1)).scrollIntoView())
  }
  return true
}

const exitMarkAtBoundary = (markName: "code" | "strike", visualDir: "left" | "right"): Command => (
  state,
  dispatch
) => {
  const { selection } = state
  if (!selection.empty) return false
  const markType = composerSchema.marks[markName]
  if (!markType) return false
  const { $from } = selection
  const baseDir = baseDirectionPluginKey.getState(state) ?? "ltr"
  const logicalForward =
    (baseDir === "ltr" && visualDir === "right") || (baseDir === "rtl" && visualDir === "left")

  const marksHere = state.storedMarks ?? $from.marks()
  if (!markType.isInSet(marksHere)) return false

  if (logicalForward) {
    const atEndOfMark =
      $from.parentOffset === $from.parent.content.size ||
      ($from.nodeAfter !== null && !markType.isInSet($from.nodeAfter.marks))
    if (!atEndOfMark) return false
    if (dispatch) {
      dispatch(state.tr.removeStoredMark(markType))
    }
    return true
  }

  const atStartOfMark =
    $from.parentOffset === 0 ||
    ($from.nodeBefore !== null && !markType.isInSet($from.nodeBefore.marks))
  if (!atStartOfMark) return false
  if (dispatch) {
    dispatch(state.tr.removeStoredMark(markType))
  }
  return true
}

const handleInlineCodeArrowUpDown = (dir: "up" | "down"): Command => (state, dispatch) => {
  const { selection } = state
  if (!selection.empty) return false
  const codeMark = composerSchema.marks["code"]!
  const { $from } = selection
  if (!codeMark.isInSet(state.storedMarks ?? $from.marks())) return false
  if (dir === "up" && $from.before() === 0 && $from.parentOffset === 0) {
    if (dispatch) {
      const tr = state.tr
        .insert(0, composerSchema.nodes["paragraph"]!.create())
        .removeStoredMark(codeMark)
      dispatch(tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView())
    }
    return true
  }
  if (
    dir === "down" &&
    $from.after() === state.doc.content.size &&
    $from.parentOffset === $from.parent.content.size
  ) {
    if (dispatch) {
      const pos = state.doc.content.size
      const tr = state.tr
        .insert(pos, composerSchema.nodes["paragraph"]!.create())
        .removeStoredMark(codeMark)
      dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView())
    }
    return true
  }
  return false
}

const handleListBackspace: Command = (state, dispatch) => {
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parentOffset !== 0) return false
  const listItemType = composerSchema.nodes["listItem"]!
  let listItemDepth = -1
  for (let d = $from.depth; d > 0; d -= 1) {
    if ($from.node(d).type === listItemType) {
      listItemDepth = d
      break
    }
  }
  if (listItemDepth < 0) return false
  // Only lift when at start of a single-child non-nested list item or empty item
  const itemNode = $from.node(listItemDepth)
  if (itemNode.childCount === 1 && $from.index(listItemDepth) === 0) {
    return liftListItem(listItemType)(state, dispatch)
  }
  return false
}

const handleCaretBeforeChip: Command = (state, dispatch) => {
  const { selection } = state
  if (!(selection instanceof NodeSelection)) return false
  if (!isInlineChipNode(selection.node)) return false
  if (dispatch) {
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, selection.from)))
  }
  return true
}

export const linkBoundaryPluginKey = new PluginKey("oa/linkBoundary")

export const createLinkBoundaryPlugin = (): Plugin =>
  new Plugin({
    key: linkBoundaryPluginKey,
    appendTransaction: (_trs, _oldState, newState) => {
      const { selection } = newState
      if (!selection.empty) return null
      const linkMark = composerSchema.marks["link"]
      if (!linkMark) return null
      const { $from } = selection
      const active = newState.storedMarks ?? $from.marks()
      if (!linkMark.isInSet(active)) return null
      const before = $from.nodeBefore
      if (before && linkMark.isInSet(before.marks)) return null
      // Collapsed caret at leading edge of link mark -> strip link from storedMarks
      return newState.tr.removeStoredMark(linkMark).setMeta("addToHistory", false)
    }
  })

export interface ComposerKeymapHandlers {
  readonly isMenuOpen: () => boolean
  readonly onHostKeyDown: (view: EditorView, event: KeyboardEvent) => boolean
}

export const createComposerKeymapPlugins = (handlers: ComposerKeymapHandlers): ReadonlyArray<Plugin> => {
  const boldCommand: Command = (state, dispatch, view) => {
    // Deliberately skip Cmd+B on empty selection so it never steals sidebar toggle
    if (state.selection.empty) return false
    return toggleMark(composerSchema.marks["bold"]!)(state, dispatch, view)
  }

  const italicCommand: Command = toggleMark(composerSchema.marks["italic"]!)

  const composerKeymap = keymap({
    "Mod-z": undo,
    "Mod-y": redo,
    "Shift-Mod-z": redo,
    "Mod-b": boldCommand,
    "Mod-i": italicCommand,
    "Shift-Enter": insertNewlineWithHistoryStop,
    "Alt-Enter": insertNewlineWithHistoryStop,
    Enter: (state, dispatch, view) => {
      if (handlers.isMenuOpen()) return false
      if (tryExitCodeFenceOnEnter(state, dispatch, view)) return true
      // Inside a code block, bare Enter inserts newline; Shift/Mod+Enter exits/submits
      if (state.selection.$from.parent.type === composerSchema.nodes["codeBlock"]) {
        if (dispatch) {
          dispatch(state.tr.insertText("\n").scrollIntoView())
        }
        return true
      }
      // Bare Enter returns false so host handler submits prompt cleanly
      return false
    },
    "Mod-Enter": exitCode,
    ArrowUp: chainCommands(
      escapeAboveLeadingBlock("codeBlock"),
      escapeAboveLeadingBlock("heading"),
      handleInlineCodeArrowUpDown("up")
    ),
    ArrowDown: chainCommands(escapeBelowTrailingHeading, handleInlineCodeArrowUpDown("down")),
    ArrowLeft: chainCommands(
      handleCaretBeforeChip,
      exitMarkAtBoundary("code", "left"),
      exitMarkAtBoundary("strike", "left")
    ),
    ArrowRight: chainCommands(
      exitMarkAtBoundary("code", "right"),
      exitMarkAtBoundary("strike", "right")
    ),
    Backspace: handleListBackspace,
    "Mod-Backspace": handleListBackspace
  })

  const hostBridgePlugin = new Plugin({
    key: new PluginKey("oa/composerHostKeyBridge"),
    props: {
      handleKeyDown: (view, event) => {
        if (event.isComposing || event.keyCode === 229) return false
        return handlers.onHostKeyDown(view, event)
      }
    }
  })

  const mdInputRules = inputRules({
    rules: [
      // ```lang + space/enter -> codeBlock
      textblockTypeInputRule(/^```([A-Za-z0-9_+-]*)?\s$/, composerSchema.nodes["codeBlock"]!, (m) => ({
        language: m[1] || null
      })),
      // # / ## / ### + space -> heading
      textblockTypeInputRule(/^(#{1,3})\s$/, composerSchema.nodes["heading"]!, (m) => ({
        level: m[1]!.length
      })),
      // - or * + space -> bulletList
      wrappingInputRule(/^\s*([-*])\s$/, composerSchema.nodes["bulletList"]!),
      // 1. + space -> orderedList
      wrappingInputRule(
        /^\s*(\d+)\.\s$/,
        composerSchema.nodes["orderedList"]!,
        (m) => ({ order: Number(m[1]) || 1 }),
        (m, node) => node.childCount + Number(node.attrs["order"] ?? 1) === Number(m[1])
      )
    ]
  })

  return [
    hostBridgePlugin,
    composerKeymap,
    mdInputRules,
    keymap(baseKeymap),
    createLinkBoundaryPlugin()
  ]
}

export const isSelectionAtStartOfFirstLine = (state: EditorState): boolean => {
  const { $from, empty } = state.selection
  return empty && $from.pos <= 1
}
