/**
 * Bidirectional Markdown <-> Atlassian Document Format (ADF v1) converter for Jira Cloud REST v3.
 * Zero external runtime dependencies; preserves Jira Cloud ADF schema invariants (e.g. `code`
 * marks only pair with `link`, headings/tables flatten inside nested blockquotes/list items,
 * unique `localId` on task lists/items, and unwritable ADF content detection).
 */

export interface AdfMark {
  readonly type: string
  readonly attrs?: Readonly<Record<string, unknown>> | undefined
}

export interface AdfNode {
  readonly type: string
  readonly text?: string | undefined
  readonly attrs?: Readonly<Record<string, unknown>> | undefined
  readonly marks?: ReadonlyArray<AdfMark> | undefined
  readonly content?: ReadonlyArray<AdfNode> | undefined
}

export interface AdfDocument extends AdfNode {
  readonly version: 1
  readonly type: "doc"
  readonly content: ReadonlyArray<AdfNode>
}

const isNode = (value: unknown): value is AdfNode =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as AdfNode).type === "string"

const nodeChildren = (node: AdfNode): ReadonlyArray<AdfNode> =>
  Array.isArray(node.content) ? node.content.filter(isNode) : []

const nodeAttrString = (node: AdfNode, key: string): string | null => {
  const v = node.attrs?.[key]
  return typeof v === "string" && v.length > 0 ? v : null
}

const ATTACHMENT_PLACEHOLDER = "_(attachment, open in Jira to view)_"

const escapeMdInline = (text: string): string =>
  text.replace(/[\\`*~[\]<&]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\$&")

const escapeMdLineStarts = (text: string): string =>
  text
    .replace(/^([ \t]*)([#>+=-])/gm, "$1\\$2")
    .replace(/^([ \t]*\d+)([.)])/gm, "$1\\$2")

const backtickFence = (code: string, minLen: number): string => {
  const matches = code.match(/`+/g) ?? []
  const maxRun = matches.reduce((max, run) => Math.max(max, run.length), 0)
  return "`".repeat(Math.max(minLen, maxRun + 1))
}

const formatCodeSpan = (code: string): string => {
  const pad = /^`|`$|^ .*[^ ].* $/s.test(code) ? " " : ""
  const ticks = backtickFence(code, 1)
  return `${ticks}${pad}${code}${pad}${ticks}`
}

const wrapLinkMark = (text: string, marks: ReadonlyArray<AdfMark>): string => {
  const href = marks.find((m) => m.type === "link")?.attrs?.["href"]
  if (typeof href !== "string") return text
  const escaped = href.replace(/[\\()]/g, "\\$&")
  return `[${text}](${/\s/u.test(href) ? `<${href.replace(/[\\<>]/g, "\\$&")}>` : escaped})`
}

const renderAdfInline = (node: AdfNode): string => {
  switch (node.type) {
    case "text": {
      const marks = node.marks ?? []
      const raw = node.text ?? ""
      if (marks.some((m) => m.type === "code")) {
        return wrapLinkMark(formatCodeSpan(raw), marks)
      }
      const match = /^(\s*)(.*?)(\s*)$/su.exec(raw)
      const before = match?.[1] ?? ""
      const core = match?.[2] ?? ""
      const after = match?.[3] ?? ""
      if (core.length === 0) return raw
      let text = escapeMdInline(core)
      for (const mark of marks) {
        if (mark.type === "strong") text = `**${text}**`
        else if (mark.type === "em") text = `*${text}*`
        else if (mark.type === "strike") text = `~~${text}~~`
      }
      return `${before}${wrapLinkMark(text, marks)}${after}`
    }
    case "hardBreak":
      return "\\\n"
    case "mention":
      return nodeAttrString(node, "text") ?? "@someone"
    case "emoji":
      return nodeAttrString(node, "text") ?? nodeAttrString(node, "shortName") ?? ""
    case "inlineCard":
      return nodeAttrString(node, "url") ?? ""
    case "status":
      return nodeAttrString(node, "text") ?? ""
    case "date": {
      const ts = Number(node.attrs?.["timestamp"])
      if (!Number.isFinite(ts)) return ""
      const d = new Date(ts)
      return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10)
    }
    case "mediaInline":
      return ATTACHMENT_PLACEHOLDER
    default:
      return nodeChildren(node).map(renderAdfInline).join("")
  }
}

const renderAdfInlines = (node: AdfNode): string =>
  nodeChildren(node).map(renderAdfInline).join("")

const indentText = (text: string, prefix: string): string =>
  text
    .split("\n")
    .map((line) => (line.length === 0 ? prefix.trimEnd() : `${prefix}${line}`))
    .join("\n")

const renderAdfList = (node: AdfNode, marker: (index: number) => string): string =>
  nodeChildren(node)
    .map((item, idx) => {
      const lead = marker(idx)
      const body = nodeChildren(item)
        .map((child, at, all) => {
          const text = renderAdfBlock(child)
          const next = all[at + 1]
          if (next === undefined) return text
          const loose =
            next.type === "paragraph" ||
            (next.type === "orderedList" && (Number(next.attrs?.["order"]) || 1) !== 1)
          return `${text}${loose ? "\n\n" : "\n"}`
        })
        .join("")
      return lead + indentText(body, " ".repeat(lead.length)).slice(lead.length)
    })
    .join("\n")

const renderAdfTable = (node: AdfNode): string => {
  const rows = nodeChildren(node).map((row) =>
    nodeChildren(row).map((cell) =>
      renderAdfBlocks(nodeChildren(cell), " ")
        .replaceAll("\\\n", " ")
        .replaceAll("\n", " ")
        .replaceAll("|", "\\|")
    )
  )
  const width = Math.max(0, ...rows.map((r) => r.length))
  const [head, ...rest] = rows
  if (head === undefined || width === 0) return ""
  const formatRow = (cells: ReadonlyArray<string>): string =>
    `| ${[...cells, ...Array<string>(width - cells.length).fill("")].join(" | ")} |`
  return [
    formatRow(head),
    formatRow(Array<string>(width).fill("---")),
    ...rest.map(formatRow)
  ].join("\n")
}

const renderAdfBlock = (node: AdfNode): string => {
  switch (node.type) {
    case "paragraph":
      return escapeMdLineStarts(renderAdfInlines(node))
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.["level"]) || 1))
      return `${"#".repeat(level)} ${renderAdfInlines(node).replace(/#+$/, "\\$&")}`
    }
    case "bulletList":
      return renderAdfList(node, () => "- ")
    case "orderedList": {
      const start = Number(node.attrs?.["order"]) || 1
      return renderAdfList(node, (idx) => `${start + idx}. `)
    }
    case "taskList":
      return nodeChildren(node)
        .map((item) => `- [${item.attrs?.["state"] === "DONE" ? "x" : " "}] ${renderAdfInlines(item)}`)
        .join("\n")
    case "codeBlock": {
      const code = nodeChildren(node)
        .map((c) => c.text ?? "")
        .join("")
      const ticks = backtickFence(code, 3)
      return `${ticks}${nodeAttrString(node, "language") ?? ""}\n${code}\n${ticks}`
    }
    case "blockquote":
    case "panel":
      return indentText(renderAdfBlocks(nodeChildren(node)), "> ")
    case "rule":
      return "---"
    case "expand":
    case "nestedExpand": {
      const title = nodeAttrString(node, "title")
      return [...(title !== null ? [`**${title}**`] : []), renderAdfBlocks(nodeChildren(node))]
        .filter((s) => s.length > 0)
        .join("\n\n")
    }
    case "table":
      return renderAdfTable(node)
    case "mediaSingle":
    case "mediaGroup":
      return ATTACHMENT_PLACEHOLDER
    case "blockCard":
    case "embedCard":
      return nodeAttrString(node, "url") ?? ""
    default:
      return node.content === undefined ? renderAdfInline(node) : renderAdfBlocks(nodeChildren(node))
  }
}

const renderAdfBlocks = (nodes: ReadonlyArray<AdfNode>, separator = "\n\n"): string =>
  nodes
    .map(renderAdfBlock)
    .filter((t) => t.length > 0)
    .join(separator)

/**
 * Converts a Jira Cloud ADF v1 document (or raw string / null) to GitHub-flavored Markdown.
 */
export const adfToMarkdown = (document: unknown): string => {
  if (typeof document === "string") return document
  return isNode(document) ? renderAdfBlocks(nodeChildren(document)) : ""
}

const UNWRITABLE_NODE_TYPES = new Set([
  "media",
  "mediaSingle",
  "mediaGroup",
  "mediaInline",
  "extension",
  "bodiedExtension",
  "inlineExtension",
  "layoutSection",
  "decisionList",
  "mention",
  "emoji",
  "status",
  "date",
  "expand",
  "nestedExpand",
  "panel",
  "inlineCard",
  "blockCard",
  "embedCard"
])

const WRITABLE_MARKS = new Set(["link", "code", "strong", "em", "strike"])

const isMergedCell = (node: AdfNode): boolean =>
  Number(node.attrs?.["colspan"] ?? 1) > 1 || Number(node.attrs?.["rowspan"] ?? 1) > 1

/**
 * Returns `true` if an ADF document contains Jira-specific rich nodes or marks that
 * Markdown round-tripping would silently lose.
 */
export const hasUnwritableContent = (document: unknown): boolean => {
  if (!isNode(document)) return false
  return (
    UNWRITABLE_NODE_TYPES.has(document.type) ||
    isMergedCell(document) ||
    ((document.type === "tableCell" || document.type === "tableHeader") &&
      (nodeChildren(document).length > 1 ||
        nodeChildren(document).some((c) => c.type !== "paragraph") ||
        nodeChildren(document).some((c) =>
          nodeChildren(c).some((leaf) => leaf.type === "hardBreak")
        ))) ||
    (document.type === "taskList" &&
      nodeChildren(document).some((c) => c.type === "taskList")) ||
    (document.marks ?? []).some((m) => !WRITABLE_MARKS.has(m.type)) ||
    nodeChildren(document).some(hasUnwritableContent)
  )
}

// ---- Markdown -> ADF v1 Parser & Compiler ----

const makeTextNodes = (value: string, marks: ReadonlyArray<AdfMark>): Array<AdfNode> => {
  if (value.length === 0) return []
  const hasCode = marks.some((m) => m.type === "code")
  const filtered = marks.filter(
    (mark, idx) =>
      marks.findIndex((other) => other.type === mark.type) === idx &&
      (!hasCode || mark.type === "code" || mark.type === "link")
  )
  return [
    {
      type: "text",
      text: value,
      ...(filtered.length > 0 ? { marks: filtered } : {})
    }
  ]
}

const parseInlineMarkdown = (
  input: string,
  refDefs: ReadonlyMap<string, string>,
  marks: ReadonlyArray<AdfMark> = []
): Array<AdfNode> => {
  const out: Array<AdfNode> = []
  let i = 0
  let buffer = ""

  const flushBuffer = () => {
    if (buffer.length > 0) {
      out.push(...makeTextNodes(buffer, marks))
      buffer = ""
    }
  }

  while (i < input.length) {
    // Escaped character or hard break (`\` before newline)
    if (input[i] === "\\" && i + 1 < input.length) {
      if (input[i + 1] === "\n") {
        flushBuffer()
        out.push({ type: "hardBreak" })
        i += 2
        continue
      }
      buffer += input[i + 1]!
      i += 2
      continue
    }

    // Two trailing spaces before newline = hard break
    if (input[i] === " " && input[i + 1] === " " && input[i + 2] === "\n") {
      flushBuffer()
      out.push({ type: "hardBreak" })
      i += 3
      continue
    }

    // Inline code span (`...` or ``...``)
    if (input[i] === "`") {
      let tickEnd = i
      while (tickEnd < input.length && input[tickEnd] === "`") tickEnd += 1
      const fence = input.slice(i, tickEnd)
      const closeIdx = input.indexOf(fence, tickEnd)
      if (closeIdx !== -1) {
        flushBuffer()
        let code = input.slice(tickEnd, closeIdx)
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) {
          code = code.slice(1, -1)
        }
        out.push(...makeTextNodes(code, [...marks, { type: "code" }]))
        i = closeIdx + fence.length
        continue
      }
    }

    // Image ![alt](url) -> link mark in ADF
    if (input[i] === "!" && input[i + 1] === "[") {
      const m = /^!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))\)/.exec(input.slice(i))
      if (m) {
        flushBuffer()
        const url = m[2] ?? m[3] ?? ""
        const label = m[1] || url
        out.push(...makeTextNodes(label, [...marks, { type: "link", attrs: { href: url } }]))
        i += m[0].length
        continue
      }
    }

    // Link [text](url) or reference link [text][ref]
    if (input[i] === "[") {
      const direct = /^\[([^\]]+)\]\((?:<([^>]+)>|((?:\\.|[^()\s]|\([^)]*\))+))\)/.exec(
        input.slice(i)
      )
      if (direct) {
        flushBuffer()
        const href = (direct[2] ?? direct[3] ?? "").replace(/\\([\\()])/g, "$1")
        out.push(
          ...parseInlineMarkdown(direct[1]!, refDefs, [
            ...marks,
            { type: "link", attrs: { href } }
          ])
        )
        i += direct[0].length
        continue
      }
      const refLink = /^\[([^\]]+)\]\[([^\]]*)\]/.exec(input.slice(i))
      if (refLink) {
        const refId = (refLink[2] || refLink[1]!).trim().toLowerCase()
        const href = refDefs.get(refId)
        if (href !== undefined) {
          flushBuffer()
          out.push(
            ...parseInlineMarkdown(refLink[1]!, refDefs, [
              ...marks,
              { type: "link", attrs: { href } }
            ])
          )
          i += refLink[0].length
          continue
        }
      }
    }

    // Bold **...** or __...__
    if (
      (input.startsWith("**", i) || input.startsWith("__", i)) &&
      !marks.some((m) => m.type === "strong")
    ) {
      const delim = input.slice(i, i + 2)
      const closeIdx = input.indexOf(delim, i + 2)
      if (closeIdx > i + 2) {
        flushBuffer()
        out.push(
          ...parseInlineMarkdown(input.slice(i + 2, closeIdx), refDefs, [
            ...marks,
            { type: "strong" }
          ])
        )
        i = closeIdx + 2
        continue
      }
    }

    // Strikethrough ~~...~~
    if (input.startsWith("~~", i) && !marks.some((m) => m.type === "strike")) {
      const closeIdx = input.indexOf("~~", i + 2)
      if (closeIdx > i + 2) {
        flushBuffer()
        out.push(
          ...parseInlineMarkdown(input.slice(i + 2, closeIdx), refDefs, [
            ...marks,
            { type: "strike" }
          ])
        )
        i = closeIdx + 2
        continue
      }
    }

    // Emphasis *...* or _..._
    if (
      (input[i] === "*" || (input[i] === "_" && (i === 0 || !/[\p{L}\p{N}]/u.test(input[i - 1]!)))) &&
      !marks.some((m) => m.type === "em")
    ) {
      const ch = input[i]!
      const closeIdx = input.indexOf(ch, i + 1)
      if (
        closeIdx > i + 1 &&
        input[i + 1] !== " " &&
        input[closeIdx - 1] !== " " &&
        (ch !== "_" || closeIdx + 1 >= input.length || !/[\p{L}\p{N}]/u.test(input[closeIdx + 1]!))
      ) {
        flushBuffer()
        out.push(
          ...parseInlineMarkdown(input.slice(i + 1, closeIdx), refDefs, [
            ...marks,
            { type: "em" }
          ])
        )
        i = closeIdx + 1
        continue
      }
    }

    buffer += input[i]!
    i += 1
  }

  flushBuffer()
  return out
}

const splitTableRow = (line: string): Array<string> => {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "")
  const cells: Array<string> = []
  let current = ""
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      current += "|"
      i += 1
    } else if (trimmed[i] === "|") {
      cells.push(current.trim())
      current = ""
    } else {
      current += trimmed[i]!
    }
  }
  cells.push(current.trim())
  return cells
}

const isTableSeparator = (line: string): boolean =>
  /^\|?[\s:]*-{3,}[\s:]*(?:\|[\s:]*-{3,}[\s:]*)+\|?$/.test(line.trim()) ||
  /^\|[\s:]*-{3,}[\s:]*\|$/.test(line.trim())

const isBlockBoundary = (line: string): boolean => {
  const t = line.trim()
  if (t.length === 0) return true
  if (/^#{1,6}\s+/.test(t)) return true
  if (/^(`{3,}|~{3,})/.test(t)) return true
  if (/^>\s?/.test(t)) return true
  if (/^(?:---+|\*\*\*+|___+)$/.test(t)) return true
  if (/^[-*+]\s+/.test(t)) return true
  if (/^\d+[.)]\s+/.test(t)) return true
  return false
}

const compileBlocks = (
  lines: ReadonlyArray<string>,
  refDefs: ReadonlyMap<string, string>,
  nested: boolean,
  idCounter: { next: number }
): Array<AdfNode> => {
  const blocks: Array<AdfNode> = []
  let i = 0

  while (i < lines.length) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) {
      i += 1
      continue
    }

    // Fenced code block
    const fenceMatch = /^(`{3,}|~{3,})([^\s`]*)\s*$/.exec(trimmed)
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!
      const fenceLen = fenceMatch[1]!.length
      const lang = fenceMatch[2]?.trim() || ""
      const codeLines: Array<string> = []
      i += 1
      while (i < lines.length) {
        const candidate = lines[i]!.trim()
        if (
          candidate.length >= fenceLen &&
          candidate.split("").every((c) => c === fenceChar)
        ) {
          i += 1
          break
        }
        codeLines.push(lines[i]!)
        i += 1
      }
      const codeText = codeLines.join("\n")
      blocks.push({
        type: "codeBlock",
        ...(lang.length > 0 ? { attrs: { language: lang } } : {}),
        content: makeTextNodes(codeText, [])
      })
      continue
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      if (!nested) {
        blocks.push({ type: "rule" })
      }
      i += 1
      continue
    }

    // ATX Heading
    const headingMatch = /^(#{1,6})\s+(.+?)(?:\s+#+)?$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      const content = parseInlineMarkdown(headingMatch[2]!.trim(), refDefs)
      blocks.push(
        nested
          ? { type: "paragraph", content }
          : { type: "heading", attrs: { level }, content }
      )
      i += 1
      continue
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: Array<string> = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ""))
        i += 1
      }
      const inner = compileBlocks(quoteLines, refDefs, true, idCounter)
      if (nested) {
        blocks.push(...inner)
      } else {
        blocks.push({ type: "blockquote", content: inner })
      }
      continue
    }

    // GFM Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const headerCells = splitTableRow(lines[i]!)
      i += 2
      const bodyRows: Array<Array<string>> = []
      while (i < lines.length && lines[i]!.trim().includes("|") && !isBlockBoundary(lines[i]!)) {
        bodyRows.push(splitTableRow(lines[i]!))
        i += 1
      }
      const allRows = [headerCells, ...bodyRows]
      if (nested) {
        for (const row of allRows) {
          for (const cell of row) {
            blocks.push({ type: "paragraph", content: parseInlineMarkdown(cell, refDefs) })
          }
        }
      } else {
        blocks.push({
          type: "table",
          content: allRows.map((row, rowIdx) => ({
            type: "tableRow",
            content: row.map((cell) => ({
              type: rowIdx === 0 ? "tableHeader" : "tableCell",
              content: [{ type: "paragraph", content: parseInlineMarkdown(cell, refDefs) }]
            }))
          }))
        })
      }
      continue
    }

    // Checklist / Bullet list / Ordered list
    const isUnordered = /^[-*+]\s+/.test(trimmed)
    const orderedMatch = /^(\d+)[.)]\s+/.exec(trimmed)
    if (isUnordered || orderedMatch) {
      const ordered = orderedMatch !== null
      const startOrder = ordered ? Number(orderedMatch[1]!) : 1
      const items: Array<{ readonly checked: boolean | null; readonly text: string }> = []

      while (i < lines.length) {
        const lineTrimmed = lines[i]!.trim()
        const m = ordered
          ? /^(\d+)[.)]\s+(.*)$/.exec(lineTrimmed)
          : /^[-*+]\s+(.*)$/.exec(lineTrimmed)
        if (!m) break
        const rawText = ordered ? m[2]! : m[1]!
        const checkMatch = !ordered ? /^\[([ xX])\]\s+(.*)$/.exec(rawText) : null
        if (checkMatch) {
          items.push({
            checked: checkMatch[1]!.toLowerCase() === "x",
            text: checkMatch[2]!
          })
        } else {
          items.push({ checked: null, text: rawText })
        }
        i += 1
      }

      const allChecklist = !ordered && !nested && items.length > 0 && items.every((it) => it.checked !== null)
      if (allChecklist) {
        const listId = `task-list-${idCounter.next++}`
        blocks.push({
          type: "taskList",
          attrs: { localId: listId },
          content: items.map((it) => ({
            type: "taskItem",
            attrs: {
              localId: `task-item-${idCounter.next++}`,
              state: it.checked ? "DONE" : "TODO"
            },
            content: parseInlineMarkdown(it.text, refDefs)
          }))
        })
      } else {
        blocks.push({
          type: ordered ? "orderedList" : "bulletList",
          ...(ordered && startOrder !== 1 ? { attrs: { order: startOrder } } : {}),
          content: items.map((it) => {
            const lead = it.checked === null ? "" : it.checked ? "[x] " : "[ ] "
            return {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: parseInlineMarkdown(`${lead}${it.text}`, refDefs)
                }
              ]
            }
          })
        })
      }
      continue
    }

    // Paragraph (coalesces consecutive plain lines)
    const paraLines: Array<string> = [rawLine]
    i += 1
    while (i < lines.length && !isBlockBoundary(lines[i]!)) {
      paraLines.push(lines[i]!)
      i += 1
    }
    const paraText = paraLines.join("\n")
    blocks.push({
      type: "paragraph",
      content: parseInlineMarkdown(paraText, refDefs)
    })
  }

  return blocks
}

/**
 * Compiles Markdown text into a valid Jira Cloud ADF v1 JSON document.
 */
export const markdownToAdf = (markdown: string): AdfDocument => {
  const normalized = markdown.replace(/\r\n?/g, "\n")
  const rawLines = normalized.split("\n")
  const refDefs = new Map<string, string>()
  const contentLines: Array<string> = []

  // Extract reference-style link definitions (`[id]: https://...`)
  for (const line of rawLines) {
    const defMatch = /^\s*\[([^\]]+)\]:\s*<?(\S+?)>?\s*$/.exec(line)
    if (defMatch) {
      const id = defMatch[1]!.trim().toLowerCase()
      if (!refDefs.has(id)) {
        refDefs.set(id, defMatch[2]!.trim())
      }
      continue
    }
    contentLines.push(line)
  }

  return {
    version: 1,
    type: "doc",
    content: compileBlocks(contentLines, refDefs, false, { next: 1 })
  }
}
