import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { GlyphTileMark } from "./GlyphTile.ts"
import { type IconName, IconName as IconNameSchema } from "./Icon.ts"
import type { UiChild } from "./types.ts"
import { checkWordBudget, warnDarklitLimit } from "./WordBudget.ts"

/**
 * Connector tree navigation (docs/design/DESIGN-SYSTEM.md §5.7,
 * docs/design/COMPONENT-LIBRARY.md §4.20).
 *
 * Navigation grows from the Ring: roots, with children hanging from a 1px
 * connector. One branch is open at a time. The focused row is bright and
 * nothing else changes. The same list also renders as a rail of tile plus
 * label, and as tiles only.
 *
 * Limits: at most 5 roots, 6 children per level and 3 levels, with labels of
 * 1 or 2 words. The authoring types refuse more, and at run time extra nodes
 * are dropped with a development warning.
 */

export const CONNECTOR_TREE_MAX_ROOTS = 5
export const CONNECTOR_TREE_MAX_CHILDREN = 6
export const CONNECTOR_TREE_MAX_LEVELS = 3
export const CONNECTOR_TREE_LABEL_WORDS = 2

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

const leafFields = {
  id: Schema.String,
  /** 1 or 2 words. */
  label: Schema.String,
  /** The glyph shown in the rail and tile densities. */
  icon: Schema.optional(IconNameSchema),
  /**
   * The label is a name the person or the system gave, such as a thread or a
   * project. It isn't held to the word budget. It truncates on one line.
   */
  named: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean)
}

/** Level 3: never has children. */
export const ConnectorTreeLeaf = Schema.Struct(leafFields)
/** Level 2. */
export const ConnectorTreeBranch = Schema.Struct({
  ...leafFields,
  children: Schema.optional(Schema.Array(ConnectorTreeLeaf))
})
/** Level 1. */
export const ConnectorTreeRoot = Schema.Struct({
  ...leafFields,
  children: Schema.optional(Schema.Array(ConnectorTreeBranch))
})

type AtMost5<T> =
  | readonly []
  | readonly [T]
  | readonly [T, T]
  | readonly [T, T, T]
  | readonly [T, T, T, T]
  | readonly [T, T, T, T, T]
type AtMost6<T> = AtMost5<T> | readonly [T, T, T, T, T, T]

interface NodeBase {
  readonly id: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly named?: boolean | undefined
  readonly disabled?: boolean | undefined
}
/** Level 3. `children` is refused: the tree has 3 levels. */
export interface ConnectorTreeLeafNode extends NodeBase {
  readonly children?: never
}
export interface ConnectorTreeBranchNode extends NodeBase {
  readonly children?: AtMost6<ConnectorTreeLeafNode> | undefined
}
export interface ConnectorTreeRootNode extends NodeBase {
  readonly children?: AtMost6<ConnectorTreeBranchNode> | undefined
}
/** At most 5 roots, 6 children per level, 3 levels. */
export type ConnectorTreeNodes = AtMost5<ConnectorTreeRootNode>

/**
 * Types a tree literal against the limits. More than 5 roots, more than 6
 * children or a fourth level is a compile error.
 */
export const defineConnectorTree = <const Nodes extends ConnectorTreeNodes>(nodes: Nodes): Nodes => nodes

/** A node as the logic sees it: any level, with loosely typed children. */
export interface ConnectorTreeNode extends NodeBase {
  readonly children?: ReadonlyArray<ConnectorTreeNode> | undefined
}

/**
 * Applies the limits at run time. Extra roots, children and levels are
 * dropped, and each problem warns once in development.
 */
export const limitConnectorTree = (
  nodes: ReadonlyArray<ConnectorTreeNode>
): ReadonlyArray<ConnectorTreeNode> => {
  const limit = (
    list: ReadonlyArray<ConnectorTreeNode>,
    level: number,
    max: number,
    where: string
  ): ReadonlyArray<ConnectorTreeNode> => {
    if (list.length > max) {
      warnDarklitLimit(
        "ConnectorTree",
        `${where} has ${list.length} ${level === 1 ? "roots" : "children"}, the limit is ${max}. The rest are not shown.`
      )
    }
    return list.slice(0, max).map((node) => {
      if (node.named !== true) {
        checkWordBudget("ConnectorTree", "label", node.label, CONNECTOR_TREE_LABEL_WORDS)
      }
      const children = node.children ?? []
      if (children.length === 0) {
        const { children: _dropped, ...leaf } = node
        return leaf
      }
      if (level >= CONNECTOR_TREE_MAX_LEVELS) {
        warnDarklitLimit(
          "ConnectorTree",
          `"${node.label}" is at level ${level} and has children, the limit is ${CONNECTOR_TREE_MAX_LEVELS} levels. They are not shown.`
        )
        const { children: _dropped, ...leaf } = node
        return leaf
      }
      return {
        ...node,
        children: limit(children, level + 1, CONNECTOR_TREE_MAX_CHILDREN, `"${node.label}"`)
      }
    })
  }
  return limit(nodes, 1, CONNECTOR_TREE_MAX_ROOTS, "The tree")
}

// ---------------------------------------------------------------------------
// State and keyboard
// ---------------------------------------------------------------------------

export interface ConnectorTreeState {
  /** The row the keyboard is on. */
  readonly focusedId: string | null
  /** The one open branch, as ids from the root down. */
  readonly openPath: ReadonlyArray<string>
}

export interface ConnectorTreeRow {
  readonly id: string
  readonly label: string
  readonly icon: IconName | undefined
  readonly disabled: boolean
  readonly level: number
  readonly parentId: string | null
  readonly hasChildren: boolean
  readonly open: boolean
  readonly position: number
  readonly setSize: number
}

/** The rows on screen, in order: every root, and the children along the open path. */
export const connectorTreeRows = (
  nodes: ReadonlyArray<ConnectorTreeNode>,
  openPath: ReadonlyArray<string>
): ReadonlyArray<ConnectorTreeRow> => {
  const rows: Array<ConnectorTreeRow> = []
  const walk = (list: ReadonlyArray<ConnectorTreeNode>, level: number, parentId: string | null) => {
    list.forEach((node, index) => {
      const children = node.children ?? []
      const open = children.length > 0 && openPath[level - 1] === node.id
      rows.push({
        id: node.id,
        label: node.label,
        icon: node.icon,
        disabled: node.disabled === true,
        level,
        parentId,
        hasChildren: children.length > 0,
        open,
        position: index + 1,
        setSize: list.length
      })
      if (open) walk(children, level + 1, node.id)
    })
  }
  walk(nodes, 1, null)
  return rows
}

/** The ids from the root down to `id`, or `[]` when it is not in the tree. */
export const connectorTreePath = (
  nodes: ReadonlyArray<ConnectorTreeNode>,
  id: string
): ReadonlyArray<string> => {
  for (const node of nodes) {
    if (node.id === id) return [node.id]
    const below = connectorTreePath(node.children ?? [], id)
    if (below.length > 0) return [node.id, ...below]
  }
  return []
}

export interface ConnectorTreeStep {
  readonly state: ConnectorTreeState
  /** Set when the step chose a destination. */
  readonly selected?: string | undefined
}

const handledKeys = new Set([
  "ArrowDown",
  "ArrowUp",
  "ArrowRight",
  "ArrowLeft",
  "Home",
  "End",
  "Enter",
  " "
])

/** Whether the tree acts on a key. Other keys, such as Tab, keep their default. */
export const isConnectorTreeKey = (key: string): boolean => handledKeys.has(key)

const openTo = (
  nodes: ReadonlyArray<ConnectorTreeNode>,
  id: string
): ReadonlyArray<string> => connectorTreePath(nodes, id)

/** Opens or closes a branch, or selects a leaf. Opening one branch closes the others. */
export const connectorTreePress = (
  nodes: ReadonlyArray<ConnectorTreeNode>,
  state: ConnectorTreeState,
  id: string
): ConnectorTreeStep => {
  const row = connectorTreeRows(nodes, state.openPath).find((entry) => entry.id === id)
  if (row === undefined || row.disabled) return { state }
  if (!row.hasChildren) return { state: { ...state, focusedId: id }, selected: id }
  const path = openTo(nodes, id)
  return {
    state: {
      focusedId: id,
      openPath: row.open ? path.slice(0, -1) : path
    }
  }
}

/** Moves with the arrow keys: down and up move, right opens, left closes. */
export const connectorTreeKey = (
  nodes: ReadonlyArray<ConnectorTreeNode>,
  state: ConnectorTreeState,
  key: string
): ConnectorTreeStep => {
  const rows = connectorTreeRows(nodes, state.openPath)
  const enabled = rows.filter((row) => !row.disabled)
  const first = enabled[0]
  const last = enabled[enabled.length - 1]
  if (first === undefined || last === undefined) return { state }
  const at = rows.findIndex((row) => row.id === state.focusedId)
  const current = at >= 0 ? rows[at] : undefined
  const focus = (id: string): ConnectorTreeStep => ({ state: { ...state, focusedId: id } })
  if (current === undefined) {
    return key === "End" || key === "ArrowUp" ? focus(last.id) : focus(first.id)
  }
  switch (key) {
    case "ArrowDown": {
      const next = rows.slice(at + 1).find((row) => !row.disabled)
      return next === undefined ? { state } : focus(next.id)
    }
    case "ArrowUp": {
      const previous = rows.slice(0, at).reverse().find((row) => !row.disabled)
      return previous === undefined ? { state } : focus(previous.id)
    }
    case "Home":
      return focus(first.id)
    case "End":
      return focus(last.id)
    case "ArrowRight": {
      if (!current.hasChildren || current.disabled) return { state }
      if (!current.open) {
        return { state: { focusedId: current.id, openPath: openTo(nodes, current.id) } }
      }
      const child = rows.slice(at + 1).find((row) => row.parentId === current.id && !row.disabled)
      return child === undefined ? { state } : focus(child.id)
    }
    case "ArrowLeft": {
      if (current.open) {
        return {
          state: { focusedId: current.id, openPath: openTo(nodes, current.id).slice(0, -1) }
        }
      }
      return current.parentId === null ? { state } : focus(current.parentId)
    }
    case "Enter":
    case " ":
      return connectorTreePress(nodes, state, current.id)
    default:
      return { state }
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const ConnectorTreeDensity = Schema.Literals(["tree", "rail", "tiles"])
export type ConnectorTreeDensity = typeof ConnectorTreeDensity.Type

export const ConnectorTreeProps = Schema.Struct({
  /** The accessible name of the tree. */
  label: Schema.String,
  nodes: Schema.Array(ConnectorTreeRoot),
  /** The current place. Its branch starts open. */
  currentId: Schema.optional(Schema.String),
  /** `tree` (default), `rail` of tile plus label, or `tiles` only. */
  density: Schema.optional(ConnectorTreeDensity),
  testId: Schema.optional(Schema.String)
})
export type ConnectorTreeProps = typeof ConnectorTreeProps.Type

const ConnectorTreeModel = Schema.Struct({
  focusedId: Schema.NullOr(Schema.String),
  openPath: Schema.Array(Schema.String)
})

const ConnectorTreeMessage = UiSchema.TaggedEnum({
  PressedKey: { key: Schema.String },
  PressedRow: { id: Schema.String },
  FocusedTree: {}
})

export const ConnectorTreeEvents = UiSchema.TaggedEnum({
  Selected: { id: Schema.String }
})
export type ConnectorTreeEvents = typeof ConnectorTreeEvents.Type

export const ConnectorTree = Html.component({
  name: "ConnectorTree",
  props: ConnectorTreeProps,
  model: ConnectorTreeModel,
  message: ConnectorTreeMessage,
  events: ConnectorTreeEvents,
  restore: false
}).make({
  init: ($) => {
    const nodes = limitConnectorTree($.props.nodes)
    const path = $.props.currentId !== undefined ? connectorTreePath(nodes, $.props.currentId) : []
    // Open down to the current place, not the place itself when it is a leaf.
    const rows = connectorTreeRows(nodes, path)
    return {
      focusedId: null,
      openPath: path.filter((id) => rows.some((row) => row.id === id && row.hasChildren))
    }
  },
  update: {
    PressedKey: ($, { key }) => {
      const flat = ($.props.density ?? "tree") !== "tree"
      const nodes = limitConnectorTree($.props.nodes)
      const step = connectorTreeKey(
        flat ? nodes.map(({ children: _children, ...root }) => root) : nodes,
        $.model,
        // A rail runs across, so left and right move along it.
        flat && key === "ArrowRight" ? "ArrowDown" : flat && key === "ArrowLeft" ? "ArrowUp" : key
      )
      const next = $.evolve({ focusedId: step.state.focusedId, openPath: [...step.state.openPath] })
      return step.selected !== undefined
        ? next.emit(ConnectorTreeEvents.Selected({ id: step.selected }))
        : next
    },
    PressedRow: ($, { id }) => {
      const flat = ($.props.density ?? "tree") !== "tree"
      const nodes = limitConnectorTree($.props.nodes)
      const step = connectorTreePress(
        flat ? nodes.map(({ children: _children, ...root }) => root) : nodes,
        $.model,
        id
      )
      const next = $.evolve({ focusedId: step.state.focusedId, openPath: [...step.state.openPath] })
      return step.selected !== undefined
        ? next.emit(ConnectorTreeEvents.Selected({ id: step.selected }))
        : next
    },
    FocusedTree: ($) => {
      if ($.model.focusedId !== null) return $.model
      const nodes = limitConnectorTree($.props.nodes)
      const rows = connectorTreeRows(nodes, $.model.openPath)
      const current = rows.find((row) => row.id === $.props.currentId && !row.disabled)
      const first = current ?? rows.find((row) => !row.disabled)
      return first === undefined ? $.model : $.evolve({ focusedId: first.id })
    }
  },
  view: (h, model) => {
    const props = h.props
    const density = props.density ?? "tree"
    const prefix = props.testId ?? "tree"
    const itemId = (id: string) => `${prefix}-item-${id}`
    const all = limitConnectorTree(props.nodes)
    const nodes: ReadonlyArray<ConnectorTreeNode> = density === "tree"
      ? all
      : all.map(({ children: _children, ...root }) => root)

    const item = (
      node: ConnectorTreeNode,
      level: number,
      index: number,
      size: number
    ): UiChild<typeof ConnectorTreeMessage.Type> => {
      const children = node.children ?? []
      const hasChildren = children.length > 0
      const open = hasChildren && model.openPath[level - 1] === node.id
      const current = props.currentId === node.id
      const disabled = node.disabled === true
      return h.li
        .key(node.id)
        .class("oa-tree-item")
        .attrs({
          id: itemId(node.id),
          role: "treeitem",
          "aria-label": node.label,
          "aria-level": String(level),
          "aria-posinset": String(index + 1),
          "aria-setsize": String(size),
          "aria-expanded": hasChildren ? (open ? "true" : "false") : undefined,
          "aria-current": current ? "page" : undefined,
          "aria-disabled": disabled ? "true" : undefined,
          "data-level": String(level),
          "data-focused": model.focusedId === node.id ? "true" : undefined,
          "data-testid": itemId(node.id)
        })
        .children(
          h.span
            .class("oa-tree-row")
            .attrs({ "data-testid": `${prefix}-row-${node.id}` })
            .on("click", ConnectorTreeMessage.PressedRow({ id: node.id }))
            .children(
              density !== "tree" ? GlyphTileMark(h, { icon: node.icon ?? "circle" }) : null,
              density === "tiles"
                ? null
                : h.span.class("oa-tree-label").children(node.label)
            ),
          open
            ? h.ul
              .class("oa-tree-group")
              .attrs({ role: "group" })
              .children(...children.map((child, at) => item(child, level + 1, at, children.length)))
            : null
        )
    }

    return h.ul
      .class("oa-tree")
      .attrs({
        role: "tree",
        tabindex: "0",
        "aria-label": props.label,
        "aria-orientation": density === "tree" ? undefined : "horizontal",
        "aria-activedescendant": model.focusedId !== null ? itemId(model.focusedId) : undefined,
        "data-density": density,
        "data-testid": props.testId
      })
      .on("keydown", ({ key, alt, ctrl, meta }) =>
        !alt && !ctrl && !meta && isConnectorTreeKey(key)
          ? ConnectorTreeMessage.PressedKey({ key })
          : undefined, { preventDefault: true })
      .on("focus", ConnectorTreeMessage.FocusedTree())
      .children(...nodes.map((node, index) => item(node, 1, index, nodes.length)))
  }
})
