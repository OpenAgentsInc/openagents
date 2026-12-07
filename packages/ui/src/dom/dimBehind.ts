/**
 * Dim, don't cover (docs/design/DESIGN-SYSTEM.md §4.2). While a menu or popover
 * is open, everything that is not on the path from its anchor to the document
 * body gets `data-oa-dim-behind`, which the stylesheet lowers to `--oa-dim`.
 * No scrim element, colour or blur is added.
 */

/** The part of `Element` this needs, so it can run without a DOM in tests. */
export interface DimBehindNode {
  readonly tagName: string
  readonly parentElement: DimBehindNode | null
  readonly children: ArrayLike<DimBehindNode>
  readonly classList: { contains(name: string): boolean }
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
}

export const DIM_BEHIND_ATTRIBUTE = "data-oa-dim-behind"
/** Class for full-screen trees and stages that dim background content to `--oa-dim` (0.15). */
export const DIM_BEHIND_CLASS = "oa-dimmed"

const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "TEMPLATE", "NOSCRIPT"])
/** Portals and positioners hold the open surface itself, so they stay lit. */
const LIT_CLASSES = ["oa-dialog-portal", "oa-positioner"]

const holders = new WeakMap<DimBehindNode, number>()

const staysLit = (node: DimBehindNode): boolean =>
  SKIPPED_TAGS.has(node.tagName.toUpperCase()) || LIT_CLASSES.some((name) => node.classList.contains(name))

/**
 * Dims the content behind `anchor`. `anchor` and its ancestors stay lit.
 * Returns the function that undoes it. Opens can nest: a node stays dim until
 * every open surface that dimmed it has closed.
 */
export function dimBehind(anchor: DimBehindNode): () => void {
  const dimmed: Array<DimBehindNode> = []
  let lit = anchor
  let parent = anchor.parentElement
  while (parent !== null) {
    for (let index = 0; index < parent.children.length; index++) {
      const sibling = parent.children[index]
      if (sibling === undefined || sibling === lit || staysLit(sibling)) continue
      const count = holders.get(sibling) ?? 0
      if (count === 0) sibling.setAttribute(DIM_BEHIND_ATTRIBUTE, "")
      holders.set(sibling, count + 1)
      dimmed.push(sibling)
    }
    if (parent.tagName.toUpperCase() === "BODY") break
    lit = parent
    parent = parent.parentElement
  }
  let released = false
  return () => {
    if (released) return
    released = true
    for (const node of dimmed) {
      const count = (holders.get(node) ?? 1) - 1
      if (count <= 0) {
        holders.delete(node)
        node.removeAttribute(DIM_BEHIND_ATTRIBUTE)
      } else {
        holders.set(node, count)
      }
    }
  }
}
