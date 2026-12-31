import { CodeBlock } from "@openagentsinc/ui"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import {
  type DocSourcePackage,
  normalizeGuideSlug,
  resolvePackageDocSlug
} from "../shared/pageSchema.ts"

export function slugifyMarkdownHeading(
  rawText: string,
  seenCounts: Map<string, number>
): string {
  const cleaned = rawText
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_~]+/g, "")
    .trim()

  const base = cleaned
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-")

  if (!base) return "section"
  const count = seenCounts.get(base) ?? 0
  seenCounts.set(base, count + 1)
  return count === 0 ? base : `${base}-${count}`
}

export interface ResolvedMarkdownHref {
  readonly href: string
  readonly internalSlug: string | null
  readonly anchor: string
  readonly external: boolean
}

export function resolveDocMarkdownHref(
  rawHref: string,
  sourcePackage: DocSourcePackage
): ResolvedMarkdownHref {
  const trimmed = rawHref.trim()
  if (/^(?:https?:|mailto:|tel:)/i.test(trimmed)) {
    return { href: trimmed, internalSlug: null, anchor: "", external: true }
  }
  if (trimmed.startsWith("#")) {
    return {
      href: trimmed,
      internalSlug: null,
      anchor: trimmed.slice(1),
      external: false
    }
  }

  const hashIdx = trimmed.indexOf("#")
  const pathPart = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx)
  const anchorPart = hashIdx === -1 ? "" : trimmed.slice(hashIdx + 1)

  const normalizedPath = pathPart.replace(/\\/g, "/").trim()
  if (
    normalizedPath.includes("effuse/docs/") ||
    normalizedPath.startsWith("@openagentsinc/server-core/docs/")
  ) {
    const effuseLeaf = normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1)
    const effuseStem = effuseLeaf.endsWith(".md")
      ? effuseLeaf.slice(0, -3).toLowerCase()
      : effuseLeaf.toLowerCase()
    const effuseBase =
      effuseStem === "" || effuseStem === "documentation"
        ? "https://effuse.openagents.com/docs"
        : `https://effuse.openagents.com/docs/${effuseStem}`
    return {
      href: `${effuseBase}${anchorPart ? `#${anchorPart}` : ""}`,
      internalSlug: null,
      anchor: anchorPart,
      external: true
    }
  }

  let targetPkg: DocSourcePackage = sourcePackage
  let baseName = normalizedPath

  if (
    normalizedPath.includes("ui/docs/") ||
    normalizedPath.startsWith("@openagentsinc/ui/docs/")
  ) {
    targetPkg = "@openagentsinc/ui"
    baseName = normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1)
  } else if (
    normalizedPath.includes("coalesce/docs/") ||
    normalizedPath.startsWith("@openagentsinc/coalesce/docs/")
  ) {
    targetPkg = "@openagentsinc/coalesce"
    baseName = normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1)
  } else if (normalizedPath.includes("/")) {
    baseName = normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1)
  }

  if (baseName.endsWith(".md")) {
    const stem = baseName.slice(0, -3).toLowerCase()
    const slug = normalizeGuideSlug(resolvePackageDocSlug(targetPkg, stem))
    const baseHref = slug === "documentation" ? "/docs" : `/docs/${slug}`
    const href = `${baseHref}${anchorPart ? `#${anchorPart}` : ""}`
    return {
      href,
      internalSlug: slug,
      anchor: anchorPart,
      external: false
    }
  }

  return {
    href: trimmed,
    internalSlug: null,
    anchor: anchorPart,
    external: false
  }
}

export interface RenderMarkdownOptions<Msg> {
  readonly guideSlug: string
  readonly sourcePackage: DocSourcePackage
  readonly copiedSnippetId: string | null
  readonly onNavigateGuide: (slug: string, anchor: string) => Msg
  readonly onCopySnippet: (snippetId: string, code: string) => Msg
}

function renderInlineTokens<Msg>(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
  options: RenderMarkdownOptions<Msg>
): Array<View.Content<Msg>> {
  const nodes: Array<View.Content<Msg>> = []
  const tokenRe = /`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g
  let lastIdx = 0
  let matchIdx = 0
  let m: RegExpExecArray | null

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > lastIdx) {
      nodes.push(h.text(text.slice(lastIdx, m.index)))
    }
    const k = `${keyPrefix}-inl-${matchIdx++}`
    if (m[1] !== undefined) {
      nodes.push(h.code.key(k).class("cs-md-inline-code").children(m[1]))
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const label = m[2]
      const resolved = resolveDocMarkdownHref(m[3], options.sourcePackage)
      const labelChildren = renderInlineTokens(h, label, `${k}-lbl`, options)
      if (resolved.internalSlug !== null) {
        const slugTarget = resolved.internalSlug
        const anchorTarget = resolved.anchor
        nodes.push(
          h.a
            .key(k)
            .class("cs-inline-link")
            .attrs({ href: resolved.href })
            .on(
              "click",
              (ev) => {
                if (ev.meta || ev.ctrl || ev.shift || ev.alt || ev.button !== 0) {
                  return undefined
                }
                return options.onNavigateGuide(slugTarget, anchorTarget)
              },
              { preventDefault: true }
            )
            .children(...labelChildren)
        )
      } else if (resolved.external) {
        nodes.push(
          h.a
            .key(k)
            .class("cs-inline-link")
            .attrs({
              href: resolved.href,
              target: "_blank",
              rel: "noopener noreferrer"
            })
            .children(...labelChildren)
        )
      } else {
        nodes.push(
          h.a
            .key(k)
            .class("cs-inline-link")
            .attrs({ href: resolved.href })
            .children(...labelChildren)
        )
      }
    } else if (m[4] !== undefined) {
      nodes.push(h.strong.key(k).class("cs-md-strong").children(...renderInlineTokens(h, m[4], `${k}-b`, options)))
    } else if (m[5] !== undefined) {
      nodes.push(h.em.key(k).children(...renderInlineTokens(h, m[5], `${k}-i`, options)))
    }
    lastIdx = m.index + m[0].length
  }

  if (lastIdx < text.length) {
    nodes.push(h.text(text.slice(lastIdx)))
  }
  return nodes
}

function splitTableCells(rowLine: string): Array<string> {
  const trimmed = rowLine.trim().replace(/^\|/, "").replace(/\|$/, "")
  const out: Array<string> = []
  let cur = ""
  let inCode = false
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (ch === "`") {
      inCode = !inCode
      cur += ch
    } else if (ch === "|" && !inCode) {
      out.push(cur.trim())
      cur = ""
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out
}

export function renderMarkdownDocument<Msg>(
  h: Html.H<Msg>,
  markdown: string,
  options: RenderMarkdownOptions<Msg>
): View.Content<Msg> {
  const lines = markdown.split(/\r?\n/)
  const blocks: Array<View.Content<Msg>> = []
  const seenHeadings = new Map<string, number>()
  let i = 0
  let blockSeq = 0

  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (trimmed.length === 0) {
      i += 1
      continue
    }

    // Fenced code block
    const fenceMatch = /^(\s*)(`{3,}|~{3,})([^\r\n]*)$/.exec(line)
    if (fenceMatch) {
      const fenceChar = fenceMatch[2]![0]!
      const fenceLen = fenceMatch[2]!.length
      const rawLang = (fenceMatch[3]!.trim().split(/\s+/)[0] ?? "ts").toLowerCase()
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
      i += 1
      const codeLines: Array<string> = []
      while (i < lines.length && !closeRe.test(lines[i]!)) {
        codeLines.push(lines[i]!)
        i += 1
      }
      if (i < lines.length) i += 1

      const codeText = codeLines.join("\n")
      const blockIdx = blockSeq++
      const snippetId = `${options.guideSlug}-code-${blockIdx}`
      const isCopied = options.copiedSnippetId === snippetId
      const displayLang = rawLang || "text"

      blocks.push(
        h.div.key(snippetId).class("cs-md-code-wrap").children(
          h.div.class("cs-md-code-bar").children(
            h.span.class("cs-md-code-lang").children(displayLang),
            h.button
              .class("cs-copy-btn")
              .attrs({
                type: "button",
                "data-copied": isCopied ? "true" : "false",
                "data-testid": `copy-${snippetId}`
              })
              .on("click", options.onCopySnippet(snippetId, codeText))
              .children(isCopied ? "Copied" : "Copy")
          ),
          CodeBlock(h, {
            code: codeText,
            language: displayLang === "coax" ? "rust" : displayLang,
            keyPrefix: snippetId
          })
        )
      )
      continue
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(line)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      const rawHeading = headingMatch[2]!.trim()
      const anchorId = slugifyMarkdownHeading(rawHeading, seenHeadings)
      const k = `${options.guideSlug}-h-${blockSeq++}`
      const inline = renderInlineTokens(h, rawHeading, k, options)
      if (level === 1) {
        blocks.push(h.h1.key(k).attrs({ id: anchorId }).class("cs-md-h1").children(...inline))
      } else if (level === 2) {
        blocks.push(h.h2.key(k).attrs({ id: anchorId }).class("cs-md-h2").children(...inline))
      } else if (level === 3) {
        blocks.push(h.h3.key(k).attrs({ id: anchorId }).class("cs-md-h3").children(...inline))
      } else {
        blocks.push(h.h4.key(k).attrs({ id: anchorId }).class("cs-md-h4").children(...inline))
      }
      i += 1
      continue
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+)$/.test(trimmed)) {
      blocks.push(h.hr.key(`${options.guideSlug}-hr-${blockSeq++}`).class("cs-md-hr"))
      i += 1
      continue
    }

    // Markdown table
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]!)
    ) {
      const headerCells = splitTableCells(line)
      i += 2
      const bodyRows: Array<Array<string>> = []
      while (i < lines.length && lines[i]!.trim().startsWith("|")) {
        bodyRows.push(splitTableCells(lines[i]!))
        i += 1
      }
      const k = `${options.guideSlug}-tbl-${blockSeq++}`
      blocks.push(
        h.div.key(k).class("cs-md-table-wrap").children(
          h.table.class("cs-md-table").children(
            h.thead.children(
              h.tr.children(
                ...headerCells.map((cell, ci) =>
                  h.th
                    .key(`${k}-th-${ci}`)
                    .children(...renderInlineTokens(h, cell, `${k}-thc-${ci}`, options))
                )
              )
            ),
            h.tbody.children(
              ...bodyRows.map((row, ri) =>
                h.tr.key(`${k}-tr-${ri}`).children(
                  ...headerCells.map((_, ci) =>
                    h.td
                      .key(`${k}-td-${ri}-${ci}`)
                      .children(
                        ...renderInlineTokens(
                          h,
                          row[ci] ?? "",
                          `${k}-tdc-${ri}-${ci}`,
                          options
                        )
                      )
                  )
                )
              )
            )
          )
        )
      )
      continue
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: Array<string> = []
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""))
        i += 1
      }
      const k = `${options.guideSlug}-bq-${blockSeq++}`
      blocks.push(
        h.blockquote
          .key(k)
          .class("cs-md-quote")
          .children(...renderInlineTokens(h, quoteLines.join(" "), k, options))
      )
      continue
    }

    // Unordered or ordered list
    const isUl = /^\s*[-*]\s+/.test(line)
    const isOl = /^\s*\d+\.\s+/.test(line)
    if (isUl || isOl) {
      const items: Array<string> = []
      const itemRe = isUl ? /^\s*[-*]\s+(.*)$/ : /^\s*\d+\.\s+(.*)$/
      while (i < lines.length) {
        const curLine = lines[i]!
        const m = itemRe.exec(curLine)
        if (m) {
          items.push(m[1]!.trim())
          i += 1
        } else if (/^\s{2,}\S/.test(curLine) && items.length > 0) {
          items[items.length - 1] = `${items[items.length - 1]!} ${curLine.trim()}`
          i += 1
        } else {
          break
        }
      }
      const k = `${options.guideSlug}-lst-${blockSeq++}`
      const liNodes = items.map((itemText, liIdx) =>
        h.li
          .key(`${k}-li-${liIdx}`)
          .class("cs-md-li")
          .children(...renderInlineTokens(h, itemText, `${k}-lic-${liIdx}`, options))
      )
      blocks.push(
        isUl
          ? h.ul.key(k).class("cs-md-ul").children(...liNodes)
          : h.ol.key(k).class("cs-md-ol").children(...liNodes)
      )
      continue
    }

    // Standard paragraph
    const paraLines: Array<string> = [trimmed]
    i += 1
    while (i < lines.length) {
      const next = lines[i]!
      const nextTrimmed = next.trim()
      if (
        nextTrimmed.length === 0 ||
        /^(#{1,6})\s+/.test(next) ||
        /^(\s*)(`{3,}|~{3,})/.test(next) ||
        nextTrimmed.startsWith("|") ||
        nextTrimmed.startsWith(">") ||
        /^\s*[-*]\s+/.test(next) ||
        /^\s*\d+\.\s+/.test(next) ||
        /^(?:---+|\*\*\*+)$/.test(nextTrimmed)
      ) {
        break
      }
      paraLines.push(nextTrimmed)
      i += 1
    }
    const k = `${options.guideSlug}-p-${blockSeq++}`
    blocks.push(
      h.p
        .key(k)
        .class("cs-md-p")
        .children(...renderInlineTokens(h, paraLines.join(" "), k, options))
    )
  }

  return h.article
    .class("cs-md-article")
    .attrs({ "data-testid": "docs-markdown-article" })
    .children(...blocks)
}
