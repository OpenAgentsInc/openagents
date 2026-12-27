/**
 * Full XSS-Safe `effect/ui/html` Darklit v2 Markdown Renderer
 *
 * Supports: Headings (# / ## / ###), fenced code blocks (with language tag, Copy, & Save Artifact),
 * Markdown tables, blockquotes, unordered/ordered lists, bold, italic, and inline code — 0 innerHTML.
 */
import type { Html } from "effect/ui/html"
import type { WebuiMsg } from "./types.ts"

export function renderInlineMarkdown(h: Html.H<WebuiMsg>, line: string) {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g).filter((t) => t.length > 0)
  return tokens.map((tok, idx) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return h.strong.key(`b-${idx}`).class("ew-md-strong").children(tok.slice(2, -2))
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return h.code.key(`c-${idx}`).class("ew-md-code").children(tok.slice(1, -1))
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return h.em.key(`i-${idx}`).children(tok.slice(1, -1))
    }
    return h.span.key(`t-${idx}`).children(tok)
  })
}

export function renderRichMarkdown(h: Html.H<WebuiMsg>, text: string) {
  if (!text) return h.div.class("ew-msg-assistant-body").children("…")
  const lines = text.split("\n")
  const blocks = []
  let i = 0

  while (i < lines.length) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (trimmed.length === 0) {
      i++
      continue
    }

    // Fenced code block ```lang
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim() || "text"
      const codeLines: Array<string> = []
      i++
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!)
        i++
      }
      if (i < lines.length) i++ // consume closing ```
      const code = codeLines.join("\n")
      blocks.push(
        h.div.key(`code-${i}`).class("ew-codeblock").children(
          h.div.class("ew-codeblock-head").children(
            h.span.class("ew-codeblock-lang").children(lang),
            h.div.class("ew-codeblock-actions").children(
              h.button
                .class("ew-mini-btn")
                .attr("type", "button")
                .on("click", { _tag: "CopyText", text: code })
                .children("Copy"),
              lang === "html" || lang === "svg"
                ? h.button
                    .class("ew-mini-btn")
                    .attr("type", "button")
                    .on("click", { _tag: "SaveCodeAsArtifact", code, lang })
                    .children("Artifact")
                : h.span.class("sr-only").children("")
            )
          ),
          h.pre.class("ew-codeblock-pre").children(h.code.children(code))
        )
      )
      continue
    }

    // Markdown table (| a | b | followed by | --- | --- |)
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|?$/.test(lines[i + 1]!.trim())
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim())
      const headerCells = parseCells(trimmed)
      i += 2
      const bodyRows: Array<Array<string>> = []
      while (i < lines.length && lines[i]!.trim().startsWith("|")) {
        bodyRows.push(parseCells(lines[i]!))
        i++
      }
      blocks.push(
        h.div.key(`tbl-${i}`).class("ew-table-wrap").children(
          h.table.class("ew-table").children(
            h.thead.children(
              h.tr.children(...headerCells.map((c, ci) => h.th.key(`th-${ci}`).children(...renderInlineMarkdown(h, c))))
            ),
            h.tbody.children(
              ...bodyRows.map((row, ri) =>
                h.tr.key(`tr-${ri}`).children(
                  ...row.map((c, ci) => h.td.key(`td-${ci}`).children(...renderInlineMarkdown(h, c)))
                )
              )
            )
          )
        )
      )
      continue
    }

    // Headings
    if (trimmed.startsWith("### ")) {
      blocks.push(h.h3.key(`h3-${i}`).class("ew-md-h3").children(...renderInlineMarkdown(h, trimmed.slice(4))))
      i++
      continue
    }
    if (trimmed.startsWith("## ")) {
      blocks.push(h.h2.key(`h2-${i}`).class("ew-md-h2").children(...renderInlineMarkdown(h, trimmed.slice(3))))
      i++
      continue
    }
    if (trimmed.startsWith("# ")) {
      blocks.push(h.h1.key(`h1-${i}`).class("ew-md-h1").children(...renderInlineMarkdown(h, trimmed.slice(2))))
      i++
      continue
    }

    // Bullet list
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      const items = []
      while (i < lines.length && (lines[i]!.trim().startsWith("- ") || lines[i]!.trim().startsWith("* "))) {
        items.push(
          h.li.key(`li-${i}`).class("ew-md-li").children(...renderInlineMarkdown(h, lines[i]!.trim().slice(2)))
        )
        i++
      }
      blocks.push(h.ul.key(`ul-${i}`).class("ew-md-ul").children(...items))
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
        items.push(
          h.li
            .key(`oli-${i}`)
            .class("ew-md-li")
            .children(...renderInlineMarkdown(h, lines[i]!.trim().replace(/^\d+\.\s+/, "")))
        )
        i++
      }
      blocks.push(h.ol.key(`ol-${i}`).class("ew-md-ul").children(...items))
      continue
    }

    // Blockquote
    if (trimmed.startsWith("> ")) {
      const quotes = []
      while (i < lines.length && lines[i]!.trim().startsWith("> ")) {
        quotes.push(h.div.key(`q-${i}`).children(...renderInlineMarkdown(h, lines[i]!.trim().slice(2))))
        i++
      }
      blocks.push(h.blockquote.key(`bq-${i}`).class("ew-md-quote").children(...quotes))
      continue
    }

    blocks.push(h.p.key(`p-${i}`).class("ew-md-p").children(...renderInlineMarkdown(h, trimmed)))
    i++
  }

  return h.div.class("ew-msg-assistant-body").children(...blocks)
}
