import {
  DOMSerializer,
  Fragment,
  Node as PMNode,
  Schema,
  Slice,
  type MarkSpec,
  type NodeSpec
} from "prosemirror-model"
import { bulletList, listItem, orderedList } from "prosemirror-schema-list"
import type { ComposerInlineChipSpec, InlineChipNodeKind } from "../editorPort.ts"
import { isForgedInlineChipElement, stripChipArgumentSeparator } from "../pasteSanitizer.ts"

/**
 * Lean headless ProseMirror Schema for OAComposer (zero Tiptap, zero React).
 *
 * Includes:
 * - Base blocks: doc, paragraph, heading (1-3), codeBlock, bulletList, orderedList, listItem
 * - Base inline: text, hardBreak
 * - Atomic inline chips: mentionChip, skillChip, toolChip, contextChip
 * - Marks: link, code, bold, italic, strike, pastedContent (anti-forgery), dictation
 */

export const INLINE_CHIP_NODE_NAMES: ReadonlySet<string> = new Set<InlineChipNodeKind>([
  "mentionChip",
  "skillChip",
  "toolChip",
  "contextChip"
])

export const isInlineChipNode = (node: PMNode): boolean =>
  INLINE_CHIP_NODE_NAMES.has(node.type.name)

export const renderChipNodeText = (node: PMNode): string => {
  switch (node.type.name) {
    case "mentionChip": {
      const rendered = typeof node.attrs["renderedText"] === "string" ? node.attrs["renderedText"] : ""
      if (rendered.length > 0) return rendered
      const label = typeof node.attrs["label"] === "string" ? node.attrs["label"] : ""
      return label.startsWith("@") || label.startsWith("#") ? label : `@${label}`
    }
    case "skillChip": {
      const skillId = typeof node.attrs["skillId"] === "string" ? node.attrs["skillId"] : ""
      const display =
        typeof node.attrs["skillDisplayName"] === "string" ? node.attrs["skillDisplayName"] : ""
      const base = skillId || display
      return base.startsWith("/") ? base : `/${base}`
    }
    case "toolChip": {
      const connector =
        typeof node.attrs["connectorName"] === "string" ? node.attrs["connectorName"] : ""
      const display =
        typeof node.attrs["toolDisplayName"] === "string"
          ? node.attrs["toolDisplayName"]
          : typeof node.attrs["toolName"] === "string"
            ? node.attrs["toolName"]
            : ""
      return connector.length > 0 ? `${connector}: ${display}` : display
    }
    case "contextChip": {
      const label = typeof node.attrs["label"] === "string" ? node.attrs["label"] : ""
      return label.startsWith("@") || label.startsWith("#") ? label : `@${label}`
    }
    default:
      return node.textContent
  }
}

const nodes: Record<string, NodeSpec> = {
  doc: {
    content: "block+"
  },
  paragraph: {
    content: "inline*",
    group: "block",
    attrs: {
      dir: { default: null }
    },
    parseDOM: [
      {
        tag: "p",
        getAttrs: (dom) => ({
          dir: dom instanceof Element ? dom.getAttribute("dir") : null
        })
      }
    ],
    toDOM: (node) => {
      const dir = node.attrs["dir"] as string | null
      return dir ? ["p", { dir }, 0] : ["p", 0]
    }
  },
  heading: {
    attrs: { level: { default: 1 } },
    content: "inline*",
    group: "block",
    defining: true,
    parseDOM: [
      { tag: "h1", attrs: { level: 1 } },
      { tag: "h2", attrs: { level: 2 } },
      { tag: "h3", attrs: { level: 3 } }
    ],
    toDOM: (node) => {
      const level = Math.max(1, Math.min(3, Number(node.attrs["level"]) || 1))
      return [`h${level}`, 0]
    }
  },
  codeBlock: {
    content: "text*",
    marks: "",
    group: "block",
    code: true,
    defining: true,
    attrs: {
      language: { default: null },
      pastedContent: { default: false }
    },
    parseDOM: [
      {
        tag: "pre",
        preserveWhitespace: "full",
        getAttrs: (dom) => {
          if (!(dom instanceof Element)) return { language: null, pastedContent: false }
          const codeEl = dom.querySelector("code")
          const cls = codeEl?.getAttribute("class") ?? dom.getAttribute("class") ?? ""
          const m = /\blanguage-([A-Za-z0-9_+-]+)\b/.exec(cls)
          return {
            language: m ? m[1]! : dom.getAttribute("data-language"),
            pastedContent: false
          }
        }
      }
    ],
    toDOM: (node) => {
      const lang = typeof node.attrs["language"] === "string" ? node.attrs["language"] : null
      const preAttrs: Record<string, string> = { class: "oa-pm-codeblock" }
      if (lang) preAttrs["data-language"] = lang
      if (node.attrs["pastedContent"] === true) preAttrs["data-pasted-content"] = "true"
      return ["pre", preAttrs, ["code", lang ? { class: `language-${lang}` } : {}, 0]]
    }
  },
  orderedList: {
    ...orderedList,
    content: "listItem+",
    group: "block"
  },
  bulletList: {
    ...bulletList,
    content: "listItem+",
    group: "block"
  },
  listItem: {
    ...listItem,
    content: "paragraph block*"
  },
  text: {
    group: "inline"
  },
  hardBreak: {
    inline: true,
    group: "inline",
    selectable: false,
    parseDOM: [{ tag: "br" }],
    toDOM: () => ["br"]
  },
  mentionChip: {
    group: "inline",
    inline: true,
    atom: true,
    selectable: true,
    attrs: {
      id: { default: "" },
      label: { default: "" },
      chipKind: { default: "file" },
      refId: { default: "" },
      detail: { default: "" },
      renderedText: { default: "" }
    },
    parseDOM: [
      {
        tag: 'span[data-type="at-mention"]',
        getAttrs: (dom) => {
          if (!(dom instanceof Element)) return false
          if (isForgedInlineChipElement(dom)) return false
          const id = dom.getAttribute("data-id")?.trim() ?? ""
          const label = dom.getAttribute("data-label")?.trim() ?? ""
          if (id.length === 0 || label.length === 0) return false
          return {
            id,
            label,
            chipKind: dom.getAttribute("data-chip-kind") ?? "file",
            refId: dom.getAttribute("data-ref-id") ?? "",
            detail: dom.getAttribute("data-detail") ?? "",
            renderedText: ""
          }
        }
      }
    ],
    toDOM: (node) => [
      "span",
      {
        "data-type": "at-mention",
        "data-atom": "true",
        "data-oa-chip": "mention",
        "data-id": String(node.attrs["id"] ?? ""),
        "data-label": String(node.attrs["label"] ?? ""),
        "data-chip-kind": String(node.attrs["chipKind"] ?? "file"),
        "data-ref-id": String(node.attrs["refId"] ?? ""),
        dir: "auto",
        contenteditable: "false",
        class: "oa-inline-chip oa-inline-chip--mention"
      },
      renderChipNodeText(node)
    ]
  },
  skillChip: {
    group: "inline",
    inline: true,
    atom: true,
    selectable: true,
    attrs: {
      id: { default: "" },
      skillId: { default: "" },
      skillDisplayName: { default: "" },
      description: { default: "" },
      skillArgumentHint: { default: "" }
    },
    parseDOM: [
      {
        tag: "span[data-skill-chip]",
        getAttrs: (dom) => {
          if (!(dom instanceof Element)) return false
          // Forged paste guard: never parse untrusted external skillChip HTML
          if (isForgedInlineChipElement(dom)) return false
          const skillId = dom.getAttribute("data-skill-id")?.trim() ?? ""
          const skillDisplayName = dom.getAttribute("data-skill-name")?.trim() ?? skillId
          if (skillId.length === 0) return false
          return {
            id: dom.getAttribute("data-id") ?? `skill:${skillId}`,
            skillId,
            skillDisplayName,
            // description & skillArgumentHint intentionally never parsed from HTML
            description: "",
            skillArgumentHint: ""
          }
        }
      }
    ],
    toDOM: (node) => [
      "span",
      {
        "data-skill-chip": "true",
        "data-atom": "true",
        "data-oa-chip": "skill",
        "data-id": String(node.attrs["id"] ?? ""),
        "data-skill-id": String(node.attrs["skillId"] ?? ""),
        "data-skill-name": String(node.attrs["skillDisplayName"] ?? ""),
        dir: "auto",
        contenteditable: "false",
        class: "oa-inline-chip oa-inline-chip--skill"
      },
      renderChipNodeText(node)
    ]
  },
  toolChip: {
    group: "inline",
    inline: true,
    atom: true,
    selectable: true,
    attrs: {
      id: { default: "" },
      toolName: { default: "" },
      toolDisplayName: { default: "" },
      connectorName: { default: "" }
    },
    parseDOM: [
      {
        tag: "span[data-oa-tool-chip]",
        getAttrs: (dom) => {
          if (!(dom instanceof Element)) return false
          if (isForgedInlineChipElement(dom)) return false
          const toolName = dom.getAttribute("data-tool-name")?.trim() ?? ""
          if (toolName.length === 0) return false
          return {
            id: dom.getAttribute("data-id") ?? `tool:${toolName}`,
            toolName,
            toolDisplayName: dom.getAttribute("data-tool-display") ?? toolName,
            connectorName: dom.getAttribute("data-connector-name") ?? ""
          }
        }
      }
    ],
    toDOM: (node) => [
      "span",
      {
        "data-oa-tool-chip": "true",
        "data-atom": "true",
        "data-oa-chip": "tool",
        "data-id": String(node.attrs["id"] ?? ""),
        "data-tool-name": String(node.attrs["toolName"] ?? ""),
        "data-tool-display": String(node.attrs["toolDisplayName"] ?? ""),
        "data-connector-name": String(node.attrs["connectorName"] ?? ""),
        dir: "auto",
        contenteditable: "false",
        class: "oa-inline-chip oa-inline-chip--tool"
      },
      renderChipNodeText(node)
    ]
  },
  contextChip: {
    group: "inline",
    inline: true,
    atom: true,
    selectable: true,
    attrs: {
      id: { default: "" },
      chipKind: { default: "url" },
      label: { default: "" },
      refId: { default: "" },
      detail: { default: "" }
    },
    parseDOM: [
      {
        tag: "span[data-oa-context-chip]",
        getAttrs: (dom) => {
          if (!(dom instanceof Element)) return false
          if (isForgedInlineChipElement(dom)) return false
          const id = dom.getAttribute("data-id")?.trim() ?? ""
          const label = dom.getAttribute("data-label")?.trim() ?? ""
          if (id.length === 0 || label.length === 0) return false
          return {
            id,
            chipKind: dom.getAttribute("data-chip-kind") ?? "url",
            label,
            refId: dom.getAttribute("data-ref-id") ?? "",
            detail: dom.getAttribute("data-detail") ?? ""
          }
        }
      }
    ],
    toDOM: (node) => [
      "span",
      {
        "data-oa-context-chip": "true",
        "data-atom": "true",
        "data-oa-chip": "context",
        "data-id": String(node.attrs["id"] ?? ""),
        "data-chip-kind": String(node.attrs["chipKind"] ?? "url"),
        "data-label": String(node.attrs["label"] ?? ""),
        "data-ref-id": String(node.attrs["refId"] ?? ""),
        dir: "auto",
        contenteditable: "false",
        class: "oa-inline-chip oa-inline-chip--context"
      },
      renderChipNodeText(node)
    ]
  }
}

const marks: Record<string, MarkSpec> = {
  link: {
    attrs: {
      href: {},
      title: { default: null },
      pasted: { default: false }
    },
    inclusive: false,
    parseDOM: [
      {
        tag: "a[href]",
        getAttrs: (dom) => {
          if (!(dom instanceof Element)) return false
          const rawHref = dom.getAttribute("href")?.trim() ?? ""
          if (rawHref.length === 0 || /^\s*javascript:/i.test(rawHref)) return false
          const href = /^https?:\/\//i.test(rawHref) ? rawHref : `https://${rawHref}`
          return {
            href,
            title: dom.getAttribute("title"),
            pasted: false
          }
        }
      }
    ],
    toDOM: (mark) => [
      "a",
      {
        href: String(mark.attrs["href"] ?? ""),
        title: mark.attrs["title"] ?? undefined,
        rel: "noopener noreferrer",
        target: "_blank",
        ...(mark.attrs["pasted"] === true ? { "data-pasted": "true" } : {})
      },
      0
    ]
  },
  code: {
    excludes: "_",
    attrs: {
      pastedContent: { default: false }
    },
    parseDOM: [{ tag: "code" }],
    toDOM: (mark) => [
      "code",
      mark.attrs["pastedContent"] === true ? { "data-pasted-content": "true" } : {},
      0
    ]
  },
  bold: {
    parseDOM: [
      { tag: "strong" },
      {
        tag: "b",
        getAttrs: (node) =>
          node instanceof HTMLElement && node.style.fontWeight !== "normal" ? null : false
      }
    ],
    toDOM: () => ["strong", 0]
  },
  italic: {
    parseDOM: [{ tag: "i" }, { tag: "em" }],
    toDOM: () => ["em", 0]
  },
  strike: {
    parseDOM: [{ tag: "s" }, { tag: "del" }, { tag: "strike" }],
    toDOM: () => ["s", 0]
  },
  // Anti-forgery: parseDOM is intentionally empty so external HTML can never forge pastedContent
  pastedContent: {
    inclusive: false,
    parseDOM: [],
    toDOM: () => ["span", { "data-pasted-content": "true" }, 0]
  },
  dictation: {
    inclusive: false,
    parseDOM: [],
    toDOM: () => ["span", { "data-dictation": "true", class: "oa-pm-dictation" }, 0]
  }
}

export const composerSchema = new Schema({ nodes, marks })

export const composerDomSerializer = DOMSerializer.fromSchema(composerSchema)

export const isDocSingleEmptyParagraph = (doc: PMNode): boolean =>
  doc.childCount === 1 &&
  doc.firstChild !== null &&
  doc.firstChild.type === composerSchema.nodes["paragraph"] &&
  doc.firstChild.content.size === 0

export const isDocEmpty = (doc: PMNode): boolean => {
  if (isDocSingleEmptyParagraph(doc)) return true
  let hasContent = false
  doc.descendants((node) => {
    if (hasContent) return false
    if (node.isText && (node.text ?? "").length > 0) {
      hasContent = true
      return false
    }
    if (isInlineChipNode(node)) {
      hasContent = true
      return false
    }
    return true
  })
  return !hasContent
}

const serializeInlineFragment = (fragment: Fragment): string => {
  let out = ""
  fragment.forEach((child) => {
    if (child.isText) {
      let chunk = child.text ?? ""
      const hasCode = child.marks.some((m) => m.type.name === "code")
      const hasBold = child.marks.some((m) => m.type.name === "bold")
      const hasItalic = child.marks.some((m) => m.type.name === "italic")
      const hasStrike = child.marks.some((m) => m.type.name === "strike")
      if (hasCode) {
        chunk = `\`${chunk}\``
      } else {
        if (hasStrike) chunk = `~~${chunk}~~`
        if (hasItalic) chunk = `*${chunk}*`
        if (hasBold) chunk = `**${chunk}**`
      }
      out += chunk
    } else if (child.type.name === "hardBreak") {
      out += "\n"
    } else if (isInlineChipNode(child)) {
      out += renderChipNodeText(child)
    } else if (child.content.size > 0) {
      out += serializeInlineFragment(child.content)
    }
  })
  return stripChipArgumentSeparator(out)
}

const serializeListNode = (listNode: PMNode, depth: number): string => {
  const indent = "   ".repeat(depth)
  const isOrdered = listNode.type.name === "orderedList"
  const start = isOrdered ? Number(listNode.attrs["order"] ?? 1) : 1
  const lines: Array<string> = []
  let idx = 0
  listNode.forEach((item) => {
    const prefix = isOrdered ? `${start + idx}. ` : "* "
    idx += 1
    const subParts: Array<string> = []
    item.forEach((child, _off, childIdx) => {
      if (child.type.name === "bulletList" || child.type.name === "orderedList") {
        subParts.push(serializeListNode(child, depth + 1))
      } else {
        const text = serializeBlockNode(child, depth)
        if (childIdx === 0) {
          subParts.push(`${indent}${prefix}${text}`)
        } else {
          subParts.push(`${indent}   ${text}`)
        }
      }
    })
    lines.push(subParts.join("\n"))
  })
  return lines.join("\n")
}

const serializeBlockNode = (node: PMNode, listDepth = 0): string => {
  switch (node.type.name) {
    case "paragraph":
      return serializeInlineFragment(node.content)
    case "heading": {
      const level = Math.max(1, Math.min(3, Number(node.attrs["level"]) || 1))
      return `${"#".repeat(level)} ${serializeInlineFragment(node.content)}`
    }
    case "codeBlock": {
      const lang = typeof node.attrs["language"] === "string" ? node.attrs["language"] : ""
      return `\`\`\`${lang}\n${node.textContent}\n\`\`\``
    }
    case "bulletList":
    case "orderedList":
      return serializeListNode(node, listDepth)
    default:
      return node.isInline ? serializeInlineFragment(Fragment.from(node)) : node.textContent
  }
}

/**
 * Mirrors Claude Desktop's `clipboardTextSerializer` (`jF`):
 * Serializes any ProseMirror document or slice cleanly back to Markdown/plain text,
 * adding blank lines around list blocks, 3-space nested list indentation, fenced code blocks,
 * and atomic chip `renderText` output.
 */
export const serializeFragmentToMarkdown = (fragment: Fragment): string => {
  const parts: Array<{ readonly text: string; readonly isList: boolean }> = []
  fragment.forEach((child) => {
    const isList = child.type.name === "bulletList" || child.type.name === "orderedList"
    if (child.isInline) {
      parts.push({ text: serializeInlineFragment(Fragment.from(child)), isList: false })
    } else {
      parts.push({ text: serializeBlockNode(child, 0), isList })
    }
  })

  if (parts.length === 0) return ""
  let out = ""
  for (let i = 0; i < parts.length; i += 1) {
    const curr = parts[i]!
    const prev = i > 0 ? parts[i - 1]! : null
    if (prev !== null) {
      out += prev.isList || curr.isList ? "\n\n" : "\n"
    }
    out += curr.text
  }
  return out
}

export const serializeSliceToCleanMarkdown = (slice: Slice): string =>
  serializeFragmentToMarkdown(slice.content)

export const serializeDocToPrompt = (doc: PMNode): string => {
  if (isDocSingleEmptyParagraph(doc)) return ""
  return serializeFragmentToMarkdown(doc.content)
}

export const parsePlainTextToDoc = (text: string): PMNode => {
  const paragraphType = composerSchema.nodes["paragraph"]!
  const normalized = text.replace(/\r\n?/g, "\n")
  if (normalized.length === 0) {
    return composerSchema.node("doc", null, [paragraphType.create()])
  }
  const lines = normalized.split("\n")
  const blocks = lines.map((line) =>
    line.length > 0
      ? paragraphType.create(null, [composerSchema.text(line)])
      : paragraphType.create()
  )
  return composerSchema.node("doc", null, blocks)
}

export const chipSpecToPMNode = (spec: ComposerInlineChipSpec): PMNode => {
  switch (spec.nodeKind) {
    case "skillChip":
      return composerSchema.nodes["skillChip"]!.create({
        id: spec.id,
        skillId: spec.refId ?? spec.label.replace(/^\/+/, ""),
        skillDisplayName: spec.label.replace(/^\/+/, ""),
        description: spec.detail ?? "",
        skillArgumentHint: spec.argumentHint ?? ""
      })
    case "toolChip":
      return composerSchema.nodes["toolChip"]!.create({
        id: spec.id,
        toolName: spec.refId ?? spec.label,
        toolDisplayName: spec.label,
        connectorName: spec.connectorName ?? ""
      })
    case "contextChip":
      return composerSchema.nodes["contextChip"]!.create({
        id: spec.id,
        chipKind: spec.chipKind ?? "url",
        label: spec.label,
        refId: spec.refId ?? "",
        detail: spec.detail ?? ""
      })
    case "mentionChip":
    default:
      return composerSchema.nodes["mentionChip"]!.create({
        id: spec.id,
        label: spec.label,
        chipKind: spec.chipKind ?? "file",
        refId: spec.refId ?? "",
        detail: spec.detail ?? "",
        renderedText: spec.renderedText ?? ""
      })
  }
}

export const pmNodeToChipSpec = (node: PMNode): ComposerInlineChipSpec | null => {
  switch (node.type.name) {
    case "mentionChip":
      return {
        nodeKind: "mentionChip",
        id: String(node.attrs["id"] ?? ""),
        label: String(node.attrs["label"] ?? ""),
        chipKind: String(node.attrs["chipKind"] ?? "file"),
        refId: String(node.attrs["refId"] ?? ""),
        detail: String(node.attrs["detail"] ?? ""),
        renderedText: String(node.attrs["renderedText"] ?? "")
      }
    case "skillChip":
      return {
        nodeKind: "skillChip",
        id: String(node.attrs["id"] ?? ""),
        label: String(node.attrs["skillDisplayName"] ?? node.attrs["skillId"] ?? ""),
        refId: String(node.attrs["skillId"] ?? ""),
        detail: String(node.attrs["description"] ?? ""),
        argumentHint: String(node.attrs["skillArgumentHint"] ?? "")
      }
    case "toolChip":
      return {
        nodeKind: "toolChip",
        id: String(node.attrs["id"] ?? ""),
        label: String(node.attrs["toolDisplayName"] ?? node.attrs["toolName"] ?? ""),
        refId: String(node.attrs["toolName"] ?? ""),
        connectorName: String(node.attrs["connectorName"] ?? "")
      }
    case "contextChip":
      return {
        nodeKind: "contextChip",
        id: String(node.attrs["id"] ?? ""),
        label: String(node.attrs["label"] ?? ""),
        chipKind: String(node.attrs["chipKind"] ?? "url"),
        refId: String(node.attrs["refId"] ?? ""),
        detail: String(node.attrs["detail"] ?? "")
      }
    default:
      return null
  }
}

export const extractInlineChipsFromDoc = (doc: PMNode): ReadonlyArray<ComposerInlineChipSpec> => {
  const out: Array<ComposerInlineChipSpec> = []
  doc.descendants((node) => {
    const spec = pmNodeToChipSpec(node)
    if (spec) out.push(spec)
    return true
  })
  return out
}
