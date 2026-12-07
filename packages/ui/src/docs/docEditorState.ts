/**
 * The doc editor's state: schema, typing shortcuts, keys and the collab
 * helpers. Nothing here touches the DOM, so the tests run it in Node.
 *
 * Contract: docs/team-docs/README.md. The schema is shared with the server.
 */
import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab"
import { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark } from "prosemirror-commands"
import { history, redo, undo } from "prosemirror-history"
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from "prosemirror-inputrules"
import { keymap } from "prosemirror-keymap"
import { Fragment, type Node as ProseMirrorNode, type NodeType } from "prosemirror-model"
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list"
import {
  EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Command,
  type Transaction
} from "prosemirror-state"
import { insertPoint, Step } from "prosemirror-transform"
import { parseTeamDocJson, teamDocSchema } from "@openagentsinc/shared/team-doc-schema.ts"
import {
  EMPTY_TEAM_DOC_JSON,
  TEAM_DOC_RESET_STEP,
  type TeamDocStepsSince
} from "@openagentsinc/shared/team-docs.ts"

const need = (name: string): NodeType => {
  const type = teamDocSchema.nodes[name]
  if (type === undefined) throw new Error(`team doc schema has no ${name}`)
  return type
}
const paragraph = need("paragraph")
const heading = need("heading")
const blockquote = need("blockquote")
const codeBlock = need("code_block")
const horizontalRule = need("horizontal_rule")
const bulletList = need("bullet_list")
const orderedList = need("ordered_list")
const listItem = need("list_item")
const image = need("image")
const hardBreak = need("hard_break")
const strong = teamDocSchema.marks["strong"]!
const em = teamDocSchema.marks["em"]!
const code = teamDocSchema.marks["code"]!
const link = teamDocSchema.marks["link"]!

/** Set on every transaction that applies other people's steps. */
export const DOC_REMOTE_META = "oaDocRemote"

/** Whether this person may change the doc. Toggle with `setDocCanWrite`. */
export const docWriteKey = new PluginKey<boolean>("oaDocCanWrite")

export const docCanWrite = (state: EditorState): boolean => docWriteKey.getState(state) === true

export const setDocCanWrite = (state: EditorState, canWrite: boolean): Transaction =>
  state.tr.setMeta(docWriteKey, canWrite).setMeta("addToHistory", false)

/** Only links a browser can open safely. Anything else has no target. */
export const safeDocHref = (href: unknown): string | null => {
  if (typeof href !== "string") return null
  const clean = href.trim()
  return /^(https?:\/\/|mailto:)/i.test(clean) ? clean : null
}

// ---------------------------------------------------------------------------
// Typing shortcuts
// ---------------------------------------------------------------------------

/** `---` on its own line becomes a rule with an empty paragraph after it. */
const ruleInputRule = new InputRule(/^---$/, (state, _match, start) => {
  const $start = state.doc.resolve(start)
  if ($start.parent.type !== paragraph) return null
  const container = $start.node(-1)
  const index = $start.index(-1)
  const replacement = Fragment.from([horizontalRule.create(), paragraph.create()])
  if (!container.canReplace(index, index + 1, replacement)) return null
  const from = $start.before()
  const tr = state.tr.replaceWith(from, $start.after(), replacement)
  return tr.setSelection(TextSelection.create(tr.doc, from + 2))
})

export const docInputRules = (): Plugin =>
  inputRules({
    rules: [
      textblockTypeInputRule(/^(#{1,3})\s$/, heading, (match) => ({ level: (match[1] ?? "#").length })),
      wrappingInputRule(/^\s*([-+*])\s$/, bulletList),
      wrappingInputRule(
        /^(\d+)\.\s$/,
        orderedList,
        (match) => ({ order: Number(match[1]) }),
        (match, node) => node.childCount + Number(node.attrs["order"]) === Number(match[1])
      ),
      wrappingInputRule(/^\s*>\s$/, blockquote),
      textblockTypeInputRule(/^```$/, codeBlock),
      ruleInputRule
    ]
  })

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Backspace at the start of a list item takes the item out of the list. */
const backspaceInList: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parentOffset !== 0 || $from.depth < 2) return false
  if ($from.node(-1).type !== listItem || $from.index(-1) !== 0) return false
  return liftListItem(listItem)(state, dispatch)
}

/** Backspace at the start of a heading or an empty code block makes it a paragraph. */
const backspaceToParagraph: Command = (state, dispatch) => {
  const { $from, empty } = state.selection
  if (!empty || $from.parentOffset !== 0) return false
  const parent = $from.parent
  if (parent.type === heading || (parent.type === codeBlock && parent.content.size === 0)) {
    return setBlockType(paragraph)(state, dispatch)
  }
  return false
}

const insertHardBreak: Command = (state, dispatch) => {
  if (state.selection.$from.parent.type.spec.code) return false
  dispatch?.(state.tr.replaceSelectionWith(hardBreak.create()).scrollIntoView())
  return true
}

export const docKeymap = (): Plugin =>
  keymap({
    "Mod-z": undo,
    "Shift-Mod-z": redo,
    "Mod-y": redo,
    "Mod-b": toggleMark(strong),
    "Mod-i": toggleMark(em),
    "Mod-e": toggleMark(code),
    Enter: splitListItem(listItem),
    Tab: sinkListItem(listItem),
    "Shift-Tab": liftListItem(listItem),
    Backspace: chainCommands(backspaceInList, backspaceToParagraph),
    "Shift-Enter": chainCommands(exitCode, insertHardBreak),
    "Mod-Enter": chainCommands(exitCode, insertHardBreak)
  })

// ---------------------------------------------------------------------------
// Plugins that guard the document
// ---------------------------------------------------------------------------

/** Refuses local changes while the person can only read. Remote steps still apply. */
const writeGuard = (canWrite: boolean): Plugin =>
  new Plugin<boolean>({
    key: docWriteKey,
    state: {
      init: () => canWrite,
      apply: (tr, value) => {
        const next = tr.getMeta(docWriteKey)
        return typeof next === "boolean" ? next : value
      }
    },
    filterTransaction: (tr, state) =>
      !tr.docChanged || tr.getMeta(DOC_REMOTE_META) === true || docCanWrite(state),
    props: {
      editable: (state) => docCanWrite(state)
    }
  })

/** Keeps a paragraph after a trailing image, rule or code block, so there is a place to type. */
const trailingParagraph = (): Plugin =>
  new Plugin({
    appendTransaction: (transactions, _old, state) => {
      const local = transactions.some((tr) => tr.docChanged && tr.getMeta(DOC_REMOTE_META) !== true)
      if (!local || !docCanWrite(state)) return null
      const last = state.doc.lastChild
      if (last === null || last.type === paragraph || last.type === heading) return null
      return state.tr.insert(state.doc.content.size, paragraph.create())
    }
  })

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface DocEditorStateOptions {
  /** ProseMirror JSON of the document, as stored. */
  readonly docJson: string
  /** The version `docJson` is at. */
  readonly version: number
  /** Names this editor's steps. Unique per open editor. */
  readonly clientId: string
  readonly canWrite: boolean
  /** Plugins of the view layer: node views, paste, the selection menu. */
  readonly plugins?: ReadonlyArray<Plugin> | undefined
}

const parseOrEmpty = (docJson: string): ProseMirrorNode => {
  try {
    return parseTeamDocJson(docJson)
  } catch {
    return parseTeamDocJson(EMPTY_TEAM_DOC_JSON)
  }
}

export const createDocEditorState = (options: DocEditorStateOptions): EditorState =>
  EditorState.create({
    schema: teamDocSchema,
    doc: parseOrEmpty(options.docJson),
    plugins: [
      writeGuard(options.canWrite),
      ...(options.plugins ?? []),
      docInputRules(),
      docKeymap(),
      keymap(baseKeymap),
      history(),
      trailingParagraph(),
      collab({ version: options.version, clientID: options.clientId })
    ]
  })

// ---------------------------------------------------------------------------
// Collab
// ---------------------------------------------------------------------------

export const docVersion = (state: EditorState): number => getVersion(state)

export interface DocSendable {
  /** The version these steps are based on. */
  readonly version: number
  readonly steps: ReadonlyArray<string>
  readonly clientId: string
}

/** The steps this editor made that the server has not confirmed, or null. */
export const docSendable = (state: EditorState): DocSendable | null => {
  const sendable = sendableSteps(state)
  if (sendable === null || sendable.steps.length === 0) return null
  return {
    version: sendable.version,
    steps: sendable.steps.map((step) => JSON.stringify(step.toJSON())),
    clientId: String(sendable.clientID)
  }
}

export type DocReceiveResult =
  /** Nothing new for this editor. */
  | { readonly _tag: "none" }
  | { readonly _tag: "applied"; readonly tr: Transaction }
  /** The content was replaced, or the steps don't continue from here: load the doc again. */
  | { readonly _tag: "reload" }

/**
 * Turns a batch from `stepsSince` into a transaction. Steps this editor
 * already has are skipped, so a batch may overlap what came before.
 */
export const receiveDocSteps = (state: EditorState, batch: TeamDocStepsSince): DocReceiveResult => {
  const current = getVersion(state)
  const fresh = batch.steps.filter((step) => step.version > current).sort((a, b) => a.version - b.version)
  if (fresh.length === 0) return batch.version > current ? { _tag: "reload" } : { _tag: "none" }
  if (fresh[0]?.version !== current + 1) return { _tag: "reload" }
  if (fresh.some((step, index) => step.stepJson === TEAM_DOC_RESET_STEP || step.version !== current + 1 + index)) {
    return { _tag: "reload" }
  }
  try {
    const steps = fresh.map((step) => Step.fromJSON(teamDocSchema, JSON.parse(step.stepJson)))
    const tr = receiveTransaction(state, steps, fresh.map((step) => step.clientId), {
      mapSelectionBackward: true
    })
    return { _tag: "applied", tr: tr.setMeta(DOC_REMOTE_META, true) }
  } catch {
    return { _tag: "reload" }
  }
}

// ---------------------------------------------------------------------------
// Commands the view layer and the tests share
// ---------------------------------------------------------------------------

/** Puts an image at `pos`, or at the selection. */
export const insertDocImage = (
  state: EditorState,
  attrs: { readonly imageId: string; readonly alt?: string | undefined },
  pos?: number | undefined
): Transaction => {
  const node = image.create({ imageId: attrs.imageId, alt: attrs.alt ?? "" })
  if (pos === undefined) return state.tr.replaceSelectionWith(node).scrollIntoView()
  const clamped = Math.max(0, Math.min(state.doc.content.size, pos))
  const $pos = state.doc.resolve(clamped)
  // An empty paragraph gives way to the image.
  if ($pos.parent.type === paragraph && $pos.parent.content.size === 0 && $pos.depth > 0) {
    const container = $pos.node(-1)
    const index = $pos.index(-1)
    if (container.canReplaceWith(index, index + 1, image)) {
      return state.tr.replaceWith($pos.before(), $pos.after(), node).scrollIntoView()
    }
  }
  const point = insertPoint(state.doc, clamped, image)
  return state.tr.insert(point ?? state.doc.content.size, node).scrollIntoView()
}

/** A pasted web address links the selection, or lands as a link. Null for anything else. */
export const linkPasteTransaction = (state: EditorState, text: string): Transaction | null => {
  const url = text.trim()
  if (!/^https?:\/\/\S+$/i.test(url)) return null
  if (state.selection.$from.parent.type.spec.code) return null
  const mark = link.create({ href: url })
  if (state.selection.empty) {
    return state.tr.replaceSelectionWith(teamDocSchema.text(url, [mark]), false).scrollIntoView()
  }
  const { from, to } = state.selection
  return state.tr.addMark(from, to, mark)
}

export type DocMarkName = "strong" | "em" | "code"

export const toggleDocMark = (name: DocMarkName): Command =>
  toggleMark(name === "strong" ? strong : name === "em" ? em : code)

/** Whether the whole selection, or the typing position, carries the mark. */
export const docMarkActive = (state: EditorState, name: DocMarkName | "link"): boolean => {
  const type = name === "strong" ? strong : name === "em" ? em : name === "code" ? code : link
  const { from, to, empty, $from } = state.selection
  if (empty) return type.isInSet(state.storedMarks ?? $from.marks()) !== undefined
  return state.doc.rangeHasMark(from, to, type)
}

/** Links the selection to `href`, or removes its link when `href` is null. */
export const setDocLink = (href: string | null): Command => (state, dispatch) => {
  const { from, to, empty } = state.selection
  if (empty) return false
  const safe = href === null ? null : safeDocHref(/^[a-z][a-z0-9+.-]*:/i.test(href.trim()) ? href : `https://${href.trim()}`)
  if (href !== null && safe === null) return false
  const tr = state.tr.removeMark(from, to, link)
  dispatch?.(safe === null ? tr : tr.addMark(from, to, link.create({ href: safe })))
  return true
}

/** The plain text of a doc, for a story or a search. */
export const docPlainText = (state: EditorState): string =>
  state.doc.textBetween(0, state.doc.content.size, "\n", " ")
