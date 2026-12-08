/**
 * The document schema of team docs (docs/team-docs/README.md), shared by the
 * editor and by the server, which applies steps to the stored document.
 */
import { Schema as EffectSchema } from "effect"
import { Fragment, type Mark, Node as ProseMirrorNode, Schema } from "prosemirror-model"
import { recordNonFatalError } from "./error-format.ts"

const decodeTeamDocJsonUnknownSync = EffectSchema.decodeUnknownSync(
  EffectSchema.fromJsonString(EffectSchema.Unknown)
)
import { Step, Transform } from "prosemirror-transform"

export const teamDocSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      content: "inline*",
      group: "block",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0]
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
      toDOM: (node) => [`h${Math.min(3, Math.max(1, Number(node.attrs["level"]) || 1))}`, 0]
    },
    blockquote: {
      content: "block+",
      group: "block",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", 0]
    },
    code_block: {
      content: "text*",
      marks: "",
      group: "block",
      code: true,
      defining: true,
      parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
      toDOM: () => ["pre", ["code", 0]]
    },
    horizontal_rule: {
      group: "block",
      parseDOM: [{ tag: "hr" }],
      toDOM: () => ["hr"]
    },
    bullet_list: {
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ul" }],
      toDOM: () => ["ul", 0]
    },
    ordered_list: {
      attrs: { order: { default: 1 } },
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ol" }],
      toDOM: () => ["ol", 0]
    },
    list_item: {
      content: "paragraph block*",
      defining: true,
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0]
    },
    image: {
      attrs: { imageId: {}, alt: { default: "" }, caption: { default: "" } },
      group: "block",
      atom: true,
      draggable: true,
      parseDOM: [{
        tag: "figure[data-image-id]",
        getAttrs: (dom) => {
          const element = dom as HTMLElement
          return {
            imageId: element.getAttribute("data-image-id") ?? "",
            alt: element.getAttribute("data-alt") ?? "",
            caption: element.getAttribute("data-caption") ?? ""
          }
        }
      }],
      toDOM: (node) => ["figure", {
        "data-image-id": String(node.attrs["imageId"]),
        "data-alt": String(node.attrs["alt"]),
        "data-caption": String(node.attrs["caption"])
      }]
    },
    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"]
    },
    text: { group: "inline" }
  },
  marks: {
    strong: {
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
      toDOM: () => ["strong", 0]
    },
    em: {
      parseDOM: [{ tag: "em" }, { tag: "i" }],
      toDOM: () => ["em", 0]
    },
    code: {
      parseDOM: [{ tag: "code" }],
      toDOM: () => ["code", 0]
    },
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [{
        tag: "a[href]",
        getAttrs: (dom) => ({ href: (dom as HTMLElement).getAttribute("href") ?? "" })
      }],
      toDOM: (node) => ["a", { href: String(node.attrs["href"]), rel: "noopener noreferrer", target: "_blank" }, 0]
    }
  }
})

/** Parses and checks a stored document. Throws when it does not fit the schema. */
export const parseTeamDocJson = (docJson: string): ProseMirrorNode => {
  const node = teamDocSchema.nodeFromJSON(decodeTeamDocJsonUnknownSync(docJson))
  node.check()
  return node
}

export type ApplyTeamDocStepsResult =
  | { readonly ok: true; readonly docJson: string }
  | { readonly ok: false; readonly reason: string }

/** Applies steps in order. Refuses the whole batch when one step does not apply. */
export const applyTeamDocSteps = (docJson: string, stepJsons: ReadonlyArray<string>): ApplyTeamDocStepsResult => {
  try {
    let doc = parseTeamDocJson(docJson)
    for (const stepJson of stepJsons) {
      const result = Step.fromJSON(teamDocSchema, decodeTeamDocJsonUnknownSync(stepJson)).apply(doc)
      if (result.doc === null || result.doc === undefined) {
        return { ok: false, reason: result.failed ?? "step did not apply" }
      }
      doc = result.doc
    }
    doc.check()
    return { ok: true, docJson: JSON.stringify(doc.toJSON()) }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "invalid step" }
  }
}

/** Every `imageId` used by a document. */
export const teamDocImageIds = (docJson: string): ReadonlyArray<string> => {
  const ids: Array<string> = []
  try {
    parseTeamDocJson(docJson).descendants((node) => {
      if (node.type.name === "image") ids.push(String(node.attrs["imageId"]))
    })
  } catch {
    return []
  }
  return ids
}

/**
 * Computes minimal ProseMirror steps that transform `currentDocJson` into
 * `targetDocJson` without emitting a destructive `"reset"` step. Concurrent
 * human editors rebase their unsent local edits over these steps cleanly via
 * `prosemirror-collab`.
 */
export const diffTeamDocToSteps = (
  currentDocJson: string,
  targetDocJson: string
): ReadonlyArray<string> => {
  const current = parseTeamDocJson(currentDocJson)
  const target = parseTeamDocJson(targetDocJson)
  if (current.eq(target)) return []
  const start = current.content.findDiffStart(target.content)
  if (start === null) return []
  const diffEnd = current.content.findDiffEnd(target.content)
  let endA = diffEnd ? diffEnd.a : current.content.size
  let endB = diffEnd ? diffEnd.b : target.content.size
  if (endA < start) {
    const overlap = start - endA
    endA += overlap
    endB += overlap
  }
  if (endB < start) {
    const overlap = start - endB
    endA += overlap
    endB += overlap
  }
  const tr = new Transform(current).replace(start, endA, target.slice(start, endB))
  tr.doc.check()
  return tr.steps.map((step) => JSON.stringify(step.toJSON()))
}

const isSafeMarkdownHref = (raw: string): boolean => /^(https?:\/\/|mailto:)/i.test(raw.trim())

const parseInlineMarkdown = (raw: string): ReadonlyArray<ProseMirrorNode> => {
  const nodes: Array<ProseMirrorNode> = []
  const pushText = (text: string, marks: ReadonlyArray<Mark> = []) => {
    if (text.length === 0) return
    nodes.push(teamDocSchema.text(text, marks))
  }
  const strongMark = teamDocSchema.marks["strong"]!
  const emMark = teamDocSchema.marks["em"]!
  const codeMark = teamDocSchema.marks["code"]!
  const linkMark = teamDocSchema.marks["link"]!

  // Tokenize inline code, links, bold, italic in left-to-right order.
  const tokenRe = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|_([^_]+)_/g
  let lastIndex = 0
  for (const match of raw.matchAll(tokenRe)) {
    const index = match.index ?? 0
    if (index > lastIndex) pushText(raw.slice(lastIndex, index))
    if (match[1] !== undefined) {
      pushText(match[1], [codeMark.create()])
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const href = match[3].trim()
      if (isSafeMarkdownHref(href)) {
        pushText(match[2], [linkMark.create({ href })])
      } else {
        pushText(match[0])
      }
    } else if (match[4] !== undefined || match[5] !== undefined) {
      pushText(match[4] ?? match[5] ?? "", [strongMark.create()])
    } else if (match[6] !== undefined || match[7] !== undefined) {
      pushText(match[6] ?? match[7] ?? "", [emMark.create()])
    }
    lastIndex = index + match[0].length
  }
  if (lastIndex < raw.length) pushText(raw.slice(lastIndex))
  return nodes
}

const paragraphFromText = (text: string): ProseMirrorNode => {
  const inline = parseInlineMarkdown(text)
  return teamDocSchema.nodes["paragraph"]!.create(null, inline.length > 0 ? Fragment.from(inline) : null)
}

/**
 * Converts Markdown into canonical `teamDocSchema` ProseMirror JSON (zero DOM).
 * Supports headings (#..###), paragraphs, bullet/ordered lists, blockquotes,
 * fenced code blocks, horizontal rules, inline marks, links, and `![alt](image:<imageId>)`.
 */
export const markdownToTeamDocJson = (markdown: string): string => {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n")
  const blocks: Array<ProseMirrorNode> = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (trimmed.length === 0) {
      i += 1
      continue
    }

    // Fenced code block
    if (/^```/.test(trimmed)) {
      i += 1
      const codeLines: Array<string> = []
      while (i < lines.length && !/^```/.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!)
        i += 1
      }
      if (i < lines.length) i += 1
      const codeText = codeLines.join("\n")
      blocks.push(
        teamDocSchema.nodes["code_block"]!.create(
          null,
          codeText.length > 0 ? teamDocSchema.text(codeText) : null
        )
      )
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(teamDocSchema.nodes["horizontal_rule"]!.create())
      i += 1
      continue
    }

    // Standalone image referencing a teamDocImages imageId: ![alt](image:img_...)
    const imgMatch = /^!\[([^\]]*)\]\(image:([a-zA-Z0-9_-]+)(?:\s+"([^"]*)")?\)$/.exec(trimmed)
    if (imgMatch) {
      blocks.push(
        teamDocSchema.nodes["image"]!.create({
          imageId: imgMatch[2]!,
          alt: imgMatch[1] ?? "",
          caption: imgMatch[3] ?? ""
        })
      )
      i += 1
      continue
    }

    // Heading (#, ##, ###; clamp deeper headings to h3)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1]!.length)
      const inline = parseInlineMarkdown(headingMatch[2]!.trim())
      blocks.push(
        teamDocSchema.nodes["heading"]!.create(
          { level },
          inline.length > 0 ? Fragment.from(inline) : null
        )
      )
      i += 1
      continue
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: Array<string> = []
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""))
        i += 1
      }
      const quoteText = quoteLines.join(" ").trim()
      blocks.push(teamDocSchema.nodes["blockquote"]!.create(null, [paragraphFromText(quoteText)]))
      continue
    }

    // Bullet list
    if (/^[-+*]\s+/.test(trimmed)) {
      const items: Array<ProseMirrorNode> = []
      while (i < lines.length && /^[-+*]\s+/.test(lines[i]!.trim())) {
        const text = lines[i]!.trim().replace(/^[-+*]\s+/, "")
        items.push(teamDocSchema.nodes["list_item"]!.create(null, [paragraphFromText(text)]))
        i += 1
      }
      blocks.push(teamDocSchema.nodes["bullet_list"]!.create(null, items))
      continue
    }

    // Ordered list
    const olFirst = /^(\d+)\.\s+/.exec(trimmed)
    if (olFirst) {
      const order = Math.max(1, Number(olFirst[1]) || 1)
      const items: Array<ProseMirrorNode> = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
        const text = lines[i]!.trim().replace(/^\d+\.\s+/, "")
        items.push(teamDocSchema.nodes["list_item"]!.create(null, [paragraphFromText(text)]))
        i += 1
      }
      blocks.push(teamDocSchema.nodes["ordered_list"]!.create({ order }, items))
      continue
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: Array<string> = []
    while (i < lines.length) {
      const next = lines[i]!.trim()
      if (
        next.length === 0 ||
        /^```/.test(next) ||
        /^#{1,6}\s+/.test(next) ||
        /^>\s?/.test(next) ||
        /^[-+*]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(next) ||
        /^!\[([^\]]*)\]\(image:[a-zA-Z0-9_-]+/.test(next)
      ) {
        break
      }
      paraLines.push(next)
      i += 1
    }
    blocks.push(paragraphFromText(paraLines.join(" ")))
  }

  const doc = teamDocSchema.nodes["doc"]!.create(
    null,
    blocks.length > 0 ? blocks : [teamDocSchema.nodes["paragraph"]!.create()]
  )
  doc.check()
  return JSON.stringify(doc.toJSON())
}

const serializeInline = (node: ProseMirrorNode): string => {
  let out = ""
  node.forEach((child) => {
    if (child.type.name === "hard_break") {
      out += "  \n"
      return
    }
    if (!child.isText || child.text === undefined) return
    let text = child.text
    for (const mark of child.marks) {
      if (mark.type.name === "code") text = `\`${text}\``
      else if (mark.type.name === "strong") text = `**${text}**`
      else if (mark.type.name === "em") text = `*${text}*`
      else if (mark.type.name === "link") text = `[${text}](${String(mark.attrs["href"] ?? "")})`
    }
    out += text
  })
  return out
}

const serializeBlocks = (parent: ProseMirrorNode): string => {
  const parts: Array<string> = []
  parent.forEach((node) => {
    switch (node.type.name) {
      case "heading": {
        const level = Math.min(3, Math.max(1, Number(node.attrs["level"]) || 1))
        parts.push(`${"#".repeat(level)} ${serializeInline(node)}`)
        break
      }
      case "paragraph":
        parts.push(serializeInline(node))
        break
      case "blockquote": {
        const inner = serializeBlocks(node)
        parts.push(inner.split("\n").map((line) => `> ${line}`).join("\n"))
        break
      }
      case "code_block":
        parts.push(`\`\`\`\n${node.textContent}\n\`\`\``)
        break
      case "horizontal_rule":
        parts.push("---")
        break
      case "bullet_list": {
        const items: Array<string> = []
        node.forEach((item) => {
          items.push(`- ${serializeBlocks(item).replace(/\n+/g, " ")}`)
        })
        parts.push(items.join("\n"))
        break
      }
      case "ordered_list": {
        let num = Number(node.attrs["order"]) || 1
        const items: Array<string> = []
        node.forEach((item) => {
          items.push(`${num}. ${serializeBlocks(item).replace(/\n+/g, " ")}`)
          num += 1
        })
        parts.push(items.join("\n"))
        break
      }
      case "image": {
        const imageId = String(node.attrs["imageId"] ?? "")
        const alt = String(node.attrs["alt"] ?? "")
        const caption = String(node.attrs["caption"] ?? "")
        parts.push(
          caption.length > 0
            ? `![${alt}](image:${imageId} "${caption.replace(/"/g, "'")}")`
            : `![${alt}](image:${imageId})`
        )
        break
      }
    }
  })
  return parts.join("\n\n")
}

/** Serializes a stored `teamDocSchema` ProseMirror JSON document to Markdown. */
export const teamDocJsonToMarkdown = (docJson: string): string =>
  serializeBlocks(parseTeamDocJson(docJson))

export interface DetectedDocRef {
  readonly docId: string
  readonly teamId: string | null
  readonly fromWriteTool: boolean
}

const DOC_WRITE_TOOL_RE =
  /\b(?:openagents\.docs\.(?:create|edit|update)|docs_(?:create|edit|update))\b/i
const DOC_URL_RE = /\/teams\/([^/\s)\]"'<>]+)\/docs\/(doc_[a-f0-9]{8,})/i
const DOC_ID_JSON_RE = /"docId"\s*:\s*"(doc_[a-f0-9]{8,})"/i
const TEAM_ID_JSON_RE = /"teamId"\s*:\s*"([^"\\]+)"/i

/**
 * Extracts the latest created/edited team doc reference from an assistant
 * message's tool outputs (`openagents.docs.*` / `docs_*`) or reply links so
 * chat UI can bind the docked Doc side-panel automatically.
 */
export const extractLatestDocFromAssistantMessage = (message: {
  readonly text: string
  readonly tools: ReadonlyArray<{ readonly command: string; readonly output: string }>
}): DetectedDocRef | null => {
  for (let i = message.tools.length - 1; i >= 0; i--) {
    const tool = message.tools[i]!
    const hay = `${tool.command}\n${tool.output}`
    if (!DOC_WRITE_TOOL_RE.test(hay)) continue
    const urlMatch = DOC_URL_RE.exec(tool.output)
    if (urlMatch) {
      let decodedTeam = urlMatch[1]!
      try {
        decodedTeam = decodeURIComponent(decodedTeam)
      } catch (err) {
        recordNonFatalError("team-doc-schema.decodeTeamSegment", err)
      }
      return {
        docId: urlMatch[2]!,
        teamId: decodedTeam,
        fromWriteTool: true
      }
    }
    const idMatch = DOC_ID_JSON_RE.exec(tool.output)
    if (idMatch) {
      const teamMatch = TEAM_ID_JSON_RE.exec(tool.output)
      return {
        docId: idMatch[1]!,
        teamId: teamMatch?.[1] ?? null,
        fromWriteTool: true
      }
    }
  }
  const textUrl = DOC_URL_RE.exec(message.text)
  if (textUrl) {
    let decodedTeam = textUrl[1]!
    try {
      decodedTeam = decodeURIComponent(decodedTeam)
    } catch (err) {
      recordNonFatalError("team-doc-schema.decodeTeamTextUrl", err)
    }
    return {
      docId: textUrl[2]!,
      teamId: decodedTeam,
      fromWriteTool: false
    }
  }
  return null
}
