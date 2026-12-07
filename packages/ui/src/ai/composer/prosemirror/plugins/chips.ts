import { keymap } from "prosemirror-keymap"
import type { Node as PMNode } from "prosemirror-model"
import { NodeSelection, Plugin, PluginKey } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView, type NodeView, type NodeViewConstructor } from "prosemirror-view"
import { ICON_STROKE_WIDTH, ICON_VIEW_BOX, type IconName, iconPathData } from "../../../../Icon.ts"
import { isInlineChipNode, renderChipNodeText } from "../schema.ts"

/**
 * Pure-DOM Atomic Inline Chip NodeViews & Safety Plugins (zero React portals):
 *
 * - Renders `mentionChip`, `skillChip`, `toolChip`, and `contextChip` directly as
 *   monochrome DOM pills (`contenteditable="false"`, `dir="auto"`) avoiding all
 *   Safari/WebKit ReactNodeView `unicode-bidi` glitches.
 * - **Two-stage safe Backspace**: first Backspace immediately after any inline chip
 *   selects the chip (`NodeSelection`), visually highlighting it; second Backspace
 *   deletes the chip and notifies `onChipRemoved(chipId)`.
 * - **`chipArgumentSeparator`**: strips leading `\u200B+` zero-width argument separators
 *   after a `skillChip` so serialized arguments stay clean.
 * - **`skillChipHint`**: renders an inline muted argument-hint widget (`{ side: 1 }`)
 *   immediately after a `skillChip` when no trailing arguments have been typed yet.
 */

type ChipGlyph =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "icon"; readonly name: IconName }

// `/`, `#` and `@` are the characters the person types to open the chip, so they
// stay text. Every other chip glyph is an icon from the kit, never a text glyph.
const chipGlyphForKind = (node: PMNode): ChipGlyph => {
  switch (node.type.name) {
    case "skillChip":
      return { kind: "text", text: "/" }
    case "toolChip":
      return { kind: "icon", name: "command" }
    case "contextChip": {
      const k = String(node.attrs["chipKind"] ?? "")
      return { kind: "icon", name: k === "url" ? "arrow-up-right" : "paperclip" }
    }
    case "mentionChip":
    default: {
      const k = String(node.attrs["chipKind"] ?? "")
      return { kind: "text", text: k === "pr" ? "#" : "@" }
    }
  }
}

const SVG_NS = "http://www.w3.org/2000/svg"
const CHIP_ICON_SIZE = "14"

const buildChipIcon = (name: IconName): SVGSVGElement => {
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("viewBox", `0 0 ${ICON_VIEW_BOX} ${ICON_VIEW_BOX}`)
  svg.setAttribute("width", CHIP_ICON_SIZE)
  svg.setAttribute("height", CHIP_ICON_SIZE)
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", String(ICON_STROKE_WIDTH))
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("data-icon", name)
  for (const d of iconPathData(name)) {
    const path = document.createElementNS(SVG_NS, "path")
    path.setAttribute("d", d)
    svg.appendChild(path)
  }
  return svg
}

const buildChipNodeView = (
  node: PMNode,
  view: EditorView,
  getPos: () => number | undefined,
  onChipRemoved?: (chipId: string) => void
): NodeView => {
  const dom = document.createElement("span")
  const chipId = String(node.attrs["id"] ?? "")
  const nodeKind = node.type.name
  const displayText = renderChipNodeText(node)

  dom.setAttribute("contenteditable", "false")
  dom.setAttribute("dir", "auto")
  dom.setAttribute("data-atom", "true")
  dom.setAttribute("data-oa-chip", nodeKind)
  dom.setAttribute("data-id", chipId)
  if (nodeKind === "mentionChip") {
    dom.setAttribute("data-type", "at-mention")
    dom.setAttribute("data-label", String(node.attrs["label"] ?? ""))
    dom.setAttribute("data-chip-kind", String(node.attrs["chipKind"] ?? "file"))
  } else if (nodeKind === "skillChip") {
    dom.setAttribute("data-skill-chip", "true")
    dom.setAttribute("data-skill-id", String(node.attrs["skillId"] ?? ""))
  } else if (nodeKind === "toolChip") {
    dom.setAttribute("data-oa-tool-chip", "true")
    dom.setAttribute("data-tool-name", String(node.attrs["toolName"] ?? ""))
  } else {
    dom.setAttribute("data-oa-context-chip", "true")
  }

  dom.className = `oa-inline-chip oa-inline-chip--${nodeKind.replace("Chip", "").toLowerCase()}`
  const detail = String(node.attrs["detail"] ?? node.attrs["description"] ?? "")
  if (detail.length > 0) {
    dom.title = detail
  }

  const glyphEl = document.createElement("span")
  glyphEl.className = "oa-inline-chip-glyph"
  glyphEl.setAttribute("aria-hidden", "true")
  const glyph = chipGlyphForKind(node)
  if (glyph.kind === "text") {
    glyphEl.textContent = glyph.text
  } else {
    glyphEl.style.display = "inline-flex"
    glyphEl.appendChild(buildChipIcon(glyph.name))
  }

  const labelEl = document.createElement("span")
  labelEl.className = "oa-inline-chip-label"
  labelEl.textContent = displayText.replace(/^[@/#]/, "")

  const removeBtn = document.createElement("button")
  removeBtn.type = "button"
  removeBtn.className = "oa-inline-chip-remove"
  removeBtn.setAttribute("aria-label", `Remove ${displayText}`)
  removeBtn.setAttribute("tabindex", "-1")
  removeBtn.textContent = "×"
  removeBtn.addEventListener("mousedown", (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
  })
  removeBtn.addEventListener("click", (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    const pos = getPos()
    if (typeof pos !== "number") return
    const tr = view.state.tr.delete(pos, pos + node.nodeSize)
    view.dispatch(tr)
    view.focus()
    if (chipId.length > 0) onChipRemoved?.(chipId)
  })

  dom.appendChild(glyphEl)
  dom.appendChild(labelEl)
  dom.appendChild(removeBtn)

  return {
    dom,
    selectNode: () => {
      dom.classList.add("ProseMirror-selectednode")
      dom.setAttribute("data-selected", "true")
    },
    deselectNode: () => {
      dom.classList.remove("ProseMirror-selectednode")
      dom.removeAttribute("data-selected")
    },
    stopEvent: (event) => {
      return event.target === removeBtn
    },
    ignoreMutation: () => true
  }
}

export const createInlineChipNodeViews = (
  onChipRemoved?: (chipId: string) => void
): Record<string, NodeViewConstructor> => {
  const factory: NodeViewConstructor = (node, view, getPos) =>
    buildChipNodeView(node, view, getPos, onChipRemoved)
  return {
    mentionChip: factory,
    skillChip: factory,
    toolChip: factory,
    contextChip: factory
  }
}

export const inlineChipsPluginKey = new PluginKey("oa/inlineChips")

export const createInlineChipsPlugins = (
  onChipRemoved?: (chipId: string) => void
): ReadonlyArray<Plugin> => {
  // Verbatim two-stage Backspace pattern:
  // Stage 1: Backspace right after an inline atomic chip selects it (`NodeSelection`).
  // Stage 2: Backspace on a selected chip deletes it and emits `onChipRemoved`.
  const twoStageBackspace = keymap({
    Backspace: (state, dispatch) => {
      const { selection } = state
      if (selection instanceof NodeSelection && isInlineChipNode(selection.node)) {
        const removedId = String(selection.node.attrs["id"] ?? "")
        if (dispatch) {
          dispatch(state.tr.deleteSelection().scrollIntoView())
          if (removedId.length > 0) onChipRemoved?.(removedId)
        }
        return true
      }
      if (!selection.empty) return false
      const { $from } = selection
      const before = $from.nodeBefore
      if (before && isInlineChipNode(before)) {
        const pos = $from.pos - before.nodeSize
        if (dispatch) {
          dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)))
        }
        return true
      }
      return false
    }
  })

  // `chipArgumentSeparator` + `skillChipHint` widget decoration
  const chipBehaviorPlugin = new Plugin({
    key: inlineChipsPluginKey,
    appendTransaction: (transactions, _oldState, newState) => {
      if (!transactions.some((tr) => tr.docChanged)) return null
      // Strip stray leading `\u200B+` immediately following any skillChip
      const fixes: Array<{ readonly from: number; readonly to: number }> = []
      newState.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true
        let offset = pos + 1
        let prevWasSkill = false
        node.forEach((child) => {
          if (prevWasSkill && child.isText && child.text) {
            const m = /^\u200B+/.exec(child.text)
            if (m) {
              fixes.push({ from: offset, to: offset + m[0].length })
            }
          }
          prevWasSkill = child.type.name === "skillChip"
          offset += child.nodeSize
        })
        return false
      })
      if (fixes.length === 0) return null
      let tr = newState.tr
      for (let i = fixes.length - 1; i >= 0; i -= 1) {
        const f = fixes[i]!
        tr = tr.delete(f.from, f.to)
      }
      return tr.setMeta("addToHistory", false)
    },
    props: {
      decorations: (state) => {
        const decos: Array<Decoration> = []
        state.doc.descendants((node, pos) => {
          if (!node.isTextblock) return true
          let offset = pos + 1
          node.forEach((child, _childOff, idx) => {
            if (child.type.name === "skillChip") {
              const hint = String(child.attrs["skillArgumentHint"] ?? "").trim()
              const isLastChild = idx === node.childCount - 1
              if (hint.length > 0 && isLastChild) {
                const afterPos = offset + child.nodeSize
                decos.push(
                  Decoration.widget(
                    afterPos,
                    () => {
                      const span = document.createElement("span")
                      span.className = "oa-skill-chip-hint"
                      span.setAttribute("aria-hidden", "true")
                      span.textContent = ` ${hint}`
                      return span
                    },
                    { side: 1 }
                  )
                )
              }
            }
            offset += child.nodeSize
          })
          return false
        })
        return decos.length > 0 ? DecorationSet.create(state.doc, decos) : DecorationSet.empty
      }
    }
  })

  return [twoStageBackspace, chipBehaviorPlugin]
}
