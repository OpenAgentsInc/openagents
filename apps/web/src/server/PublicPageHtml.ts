import { DARKLIT, DARKLIT_FIXED_VIEWPORT_CSS } from "@openagentsinc/shared/darklit.ts"
import {
  DARKLIT_SYNTAX_CSS,
  formatCodeLanguageLabel,
  highlightCodeToHtml
} from "@openagentsinc/shared/syntax.ts"
import {
  SITE_CHROME_CSS,
  SITE_MARK_SIZE,
  SITE_MARK_STROKE_PX,
  siteFooterHtml,
  siteHeaderHtml
} from "@openagentsinc/shared/site-chrome.ts"
import { markSvg, strokeForPx } from "@openagentsinc/ui/icons"
import type { DocsNavGroup } from "./docsPages.ts"
import { CONTACT_PAGE_CSS, CONTACT_PAGE_SCRIPT, renderContactMainHtml } from "./contactPage.ts"
import { PRICING_PAGE_CSS, PRICING_PAGE_SCRIPT, renderPricingMainHtml } from "./pricingPage.ts"

/**
 * The server page template for docs, pricing and legal pages
 * (docs/design/DESIGN-SYSTEM.md §1, §2 and §5.6).
 *
 * Every colour comes from `DARKLIT`, the same values the app's token file
 * holds. The page never scrolls or bounces: `body` is the one scroll container.
 * A page uses three type steps: title, heading and body.
 */

export interface PublicPageHtmlInput {
  readonly path: string
  readonly mdPath: string
  readonly title: string
  readonly description: string
  readonly schemaType: string
  readonly layout?: "article" | "statements" | "docs" | "pricing" | "contact" | undefined
  readonly docsNav?: ReadonlyArray<DocsNavGroup> | undefined
  readonly bodyMarkdown: string
  readonly origin: string
  readonly dateModified: string
  readonly sourceFile?: string | undefined
  readonly colorTheme?: "psionic" | "darklit" | "arcade" | undefined
  readonly requestUrl?: string | undefined
  readonly mainHtmlOverride?: string | undefined
}

export const escapeHtml = (input: string): string =>
  input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const renderInlineMarkdown = (line: string): string => {
  let out = escapeHtml(line)
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>")
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>")
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+|\/[^)\s]*)\)/g,
    '<a href="$2">$1</a>'
  )
  return out
}

// The spline: one hairline curve from the mark to each statement row.
const SPLINE_ROW = 44
const SPLINE_WIDTH = 168

const STATEMENT_RE = /^\*\*([^*]+)\*\*\s+(.+)$/

/**
 * A list whose every item reads `**Thing** value` becomes two-tone statements
 * on a spline from the mark: bright for the thing, muted for its value.
 */
const renderStatements = (items: ReadonlyArray<readonly [string, string]>): string => {
  const height = items.length * SPLINE_ROW
  const mid = height / 2
  const bend = SPLINE_WIDTH / 2
  const paths = items
    .map((_, index) => {
      const y = index * SPLINE_ROW + SPLINE_ROW / 2
      return `<path d="M0 ${mid}C${bend} ${mid} ${bend} ${y} ${SPLINE_WIDTH} ${y}"/>`
    })
    .join("")
  const rows = items
    .map(
      ([thing, value]) =>
        `<li><span class="thing">${renderInlineMarkdown(thing)}</span> <span class="value">${renderInlineMarkdown(value)}</span></li>`
    )
    .join("")
  return (
    `<div class="statements">` +
    `<div class="spline" aria-hidden="true"><span class="mark">${markSvg({ variant: "tile", size: 56 }).trim()}</span>` +
    `<svg viewBox="0 0 ${SPLINE_WIDTH} ${height}" width="${SPLINE_WIDTH}" height="${height}" fill="none">${paths}</svg></div>` +
    `<ul>${rows}</ul></div>`
  )
}

const slugifyHeading = (text: string): string =>
  text
    .toLowerCase()
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

export interface DocsTocHeading {
  readonly level: 2 | 3
  readonly id: string
  readonly text: string
}

const extractDocsTocHeadings = (markdown: string): ReadonlyArray<DocsTocHeading> => {
  const headings: Array<DocsTocHeading> = []
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  let inFence = false
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (trimmed.startsWith("```")) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^(#{2,3})\s+(.+)$/.exec(trimmed)
    if (!m) continue
    const level = m[1]!.length as 2 | 3
    const cleanText = m[2]!.replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim()
    const id = slugifyHeading(m[2]!)
    if (id && cleanText) headings.push({ level, id, text: cleanText })
  }
  return headings
}

/**
 * Deterministic Markdown-to-semantic-HTML renderer for first-party static docs and trust pages.
 * Preserves sequential headings, language-tagged fenced code blocks, ordered/unordered/nested lists,
 * blockquotes & GitHub-style callout alerts, and Markdown tables.
 */
export const renderMarkdownToHtml = (
  markdown: string,
  options?: { readonly statements?: boolean | undefined }
): string => {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  const html: Array<string> = []
  let i = 0

  while (i < lines.length) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()

    if (trimmed.length === 0) {
      i += 1
      continue
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = (trimmed.slice(3).trim().split(/\s+/)[0] ?? "").replace(/[^a-zA-Z0-9_-]/g, "")
      const codeLines: Array<string> = []
      i += 1
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "")
        i += 1
      }
      i += 1
      const langAttr = lang.length > 0 ? ` class="language-${lang}"` : ""
      const langLabel = formatCodeLanguageLabel(lang)
      const highlighted = highlightCodeToHtml(codeLines.join("\n"), lang)
      const copyBtn = `<button type="button" class="oa-codeblock-copy" aria-label="Copy code">${DOCS_COPY_SVG}${DOCS_CHECK_SVG}</button>`
      const chrome =
        langLabel.length > 0
          ? `<div class="oa-codeblock-header"><span class="oa-codeblock-lang">${escapeHtml(langLabel)}</span>${copyBtn}</div>`
          : `<div class="oa-codeblock-copy-floating">${copyBtn}</div>`
      html.push(
        `<div class="oa-codeblock">${chrome}<pre class="oa-codeblock-pre"><code${langAttr}>${highlighted}</code></pre></div>`
      )
      continue
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      const text = headingMatch[2]!
      const id = slugifyHeading(text)
      html.push(`<h${level} id="${id}">${renderInlineMarkdown(text)}</h${level}>`)
      i += 1
      continue
    }

    // Blockquote / GitHub-style alert (`> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`)
    if (trimmed.startsWith(">")) {
      const quoteLines: Array<string> = []
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""))
        i += 1
      }
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(quoteLines[0] ?? "")
      if (alertMatch) {
        const kind = alertMatch[1]!.toLowerCase()
        const label = kind.charAt(0).toUpperCase() + kind.slice(1)
        const body = quoteLines.slice(1).filter((l) => l.trim().length > 0).join(" ")
        html.push(
          `<blockquote class="oa-callout" data-kind="${kind}"><p class="oa-callout-title">${escapeHtml(label)}</p><p>${renderInlineMarkdown(body)}</p></blockquote>`
        )
      } else {
        html.push(
          `<blockquote class="oa-callout"><p>${renderInlineMarkdown(quoteLines.join(" "))}</p></blockquote>`
        )
      }
      continue
    }

    // Pipe table
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test((lines[i + 1] ?? "").trim())
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split(/(?<!\\)\|/)
          .map((c) => c.replace(/\\\|/g, "|").trim())
      const headers = parseCells(raw)
      i += 2
      const rows: Array<ReadonlyArray<string>> = []
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        rows.push(parseCells(lines[i] ?? ""))
        i += 1
      }
      html.push(
        `<table><thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdown(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
      )
      continue
    }

    // Ordered list (supports 2+ space nested sub-items)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: Array<{ readonly text: string; readonly children: Array<string> }> = []
      while (i < lines.length) {
        const curRaw = lines[i] ?? ""
        const curTrim = curRaw.trim()
        if (/^\d+\.\s+/.test(curTrim) && (!/^\s{2,}/.test(curRaw) || items.length === 0)) {
          items.push({ text: curTrim.replace(/^\d+\.\s+/, ""), children: [] })
          i += 1
        } else if (/^\s{2,}(?:[-*]|\d+\.)\s+/.test(curRaw) && items.length > 0) {
          items[items.length - 1]!.children.push(curTrim.replace(/^(?:[-*]|\d+\.)\s+/, ""))
          i += 1
        } else {
          break
        }
      }
      html.push(
        `<ol>${items
          .map((item) => {
            const sub =
              item.children.length > 0
                ? `<ul>${item.children.map((c) => `<li>${renderInlineMarkdown(c)}</li>`).join("")}</ul>`
                : ""
            return `<li>${renderInlineMarkdown(item.text)}${sub}</li>`
          })
          .join("")}</ol>`
      )
      continue
    }

    // Unordered list (supports 2+ space nested sub-items)
    if (/^[-*]\s+/.test(trimmed)) {
      const items: Array<{ readonly text: string; readonly children: Array<string> }> = []
      while (i < lines.length) {
        const curRaw = lines[i] ?? ""
        const curTrim = curRaw.trim()
        if (/^[-*]\s+/.test(curTrim) && (!/^\s{2,}/.test(curRaw) || items.length === 0)) {
          items.push({ text: curTrim.replace(/^[-*]\s+/, ""), children: [] })
          i += 1
        } else if (/^\s{2,}(?:[-*]|\d+\.)\s+/.test(curRaw) && items.length > 0) {
          items[items.length - 1]!.children.push(curTrim.replace(/^(?:[-*]|\d+\.)\s+/, ""))
          i += 1
        } else {
          break
        }
      }
      const hasChildren = items.some((it) => it.children.length > 0)
      const pairs = items.map((item) => STATEMENT_RE.exec(item.text))
      if (options?.statements && !hasChildren && pairs.every((pair) => pair !== null)) {
        html.push(renderStatements(pairs.map((pair) => [pair![1]!, pair![2]!] as const)))
      } else {
        html.push(
          `<ul>${items
            .map((item) => {
              const sub =
                item.children.length > 0
                  ? `<ul>${item.children.map((c) => `<li>${renderInlineMarkdown(c)}</li>`).join("")}</ul>`
                  : ""
              return `<li>${renderInlineMarkdown(item.text)}${sub}</li>`
            })
            .join("")}</ul>`
        )
      }
      continue
    }

    // Paragraph
    const para: Array<string> = []
    while (
      i < lines.length &&
      (lines[i] ?? "").trim().length > 0 &&
      !(lines[i] ?? "").trim().startsWith("#") &&
      !(lines[i] ?? "").trim().startsWith("```") &&
      !(lines[i] ?? "").trim().startsWith(">") &&
      !/^[-*]\s+/.test((lines[i] ?? "").trim()) &&
      !/^\d+\.\s+/.test((lines[i] ?? "").trim()) &&
      !(lines[i] ?? "").trim().startsWith("|")
    ) {
      para.push((lines[i] ?? "").trim())
      i += 1
    }
    html.push(`<p>${renderInlineMarkdown(para.join(" "))}</p>`)
  }

  return html.join("\n")
}

const TOKENS_CSS = [
  `--oa-void:${DARKLIT.void}`,
  `--oa-surface-0:${DARKLIT.surface0}`,
  `--oa-surface-1:${DARKLIT.surface1}`,
  `--oa-surface-2:${DARKLIT.surface2}`,
  `--oa-surface-3:${DARKLIT.surface3}`,
  `--oa-hairline-subtle:${DARKLIT.hairlineSubtle}`,
  `--oa-hairline:${DARKLIT.hairline}`,
  `--oa-hairline-strong:${DARKLIT.hairlineStrong}`,
  `--oa-ink-primary:${DARKLIT.inkPrimary}`,
  `--oa-ink-body:${DARKLIT.inkBody}`,
  `--oa-ink-muted:${DARKLIT.inkMuted}`,
  `--oa-ink-faint:${DARKLIT.inkFaint}`,
  `--oa-ink-inverse:${DARKLIT.inkInverse}`,
  `--oa-sem-ok:${DARKLIT.semOk}`,
  `--oa-syn-keyword:${DARKLIT.synKeyword}`,
  `--oa-syn-string:${DARKLIT.synString}`,
  `--oa-syn-number:${DARKLIT.synNumber}`,
  `--oa-syn-type:${DARKLIT.synType}`,
  `--oa-syn-fn:${DARKLIT.synFn}`,
  `--oa-syn-property:${DARKLIT.synProperty}`,
  `--oa-syn-variable:${DARKLIT.synVariable}`,
  `--oa-syn-operator:${DARKLIT.synOperator}`,
  `--oa-syn-comment:${DARKLIT.synComment}`,
  `--font-sans:${DARKLIT.fontSans}`,
  `--font-mono:${DARKLIT.fontMono}`,
  `--oa-radius-control:${DARKLIT.radiusControl}`,
  `--oa-radius-card:${DARKLIT.radiusCard}`,
  `--oa-radius-composer:18px`,
  `--oa-radius-full:9999px`,
  `--oa-ease:cubic-bezier(0.22, 1, 0.36, 1)`,
  `--oa-dur-fast:140ms`
].join(";")

const PAGE_CSS = `
      :root { color-scheme: dark; ${TOKENS_CSS}; }
      * { box-sizing: border-box; }
      /* Fixed viewport: the page never scrolls or bounces. The body is the one scroll container. */
      ${DARKLIT_FIXED_VIEWPORT_CSS}
      body { margin: 0; display: flex; flex-direction: column; color: var(--oa-ink-body); font-family: var(--font-sans); font-feature-settings: "kern" 1; font-size: 14px; line-height: 22px; letter-spacing: -0.006em; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
      main { flex: 1 0 auto; width: 100%; max-width: 768px; margin: 0 auto; padding: 32px 40px 72px; }
      main a { color: var(--oa-ink-primary); text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; text-decoration-color: var(--oa-hairline-strong); transition: text-decoration-color var(--oa-dur-fast) var(--oa-ease); }
      main a:hover { text-decoration-color: var(--oa-ink-primary); }
      h1, h2, h3 { color: var(--oa-ink-primary); font-weight: 500; }
      h1 { margin: 0 0 16px; font-size: 20px; line-height: 26px; letter-spacing: -0.02em; }
      h2 { margin: 40px 0 12px; font-size: 15px; line-height: 21px; letter-spacing: -0.015em; }
      h3 { margin: 24px 0 8px; font-size: 14px; line-height: 22px; }
      p, ul, ol, pre, table, blockquote { margin: 0 0 16px; }
      ul, ol { padding-left: 20px; }
      li > ul, li > ol { margin: 4px 0 4px; }
      li { margin-bottom: 4px; }
      .oa-callout { margin: 0 0 20px; padding: 12px 14px; border: 1px solid var(--oa-hairline); border-left: 2px solid var(--oa-hairline-strong); border-radius: var(--oa-radius-control); background: var(--oa-surface-0); }
      .oa-callout p { margin: 0; color: var(--oa-ink-body); }
      .oa-callout-title { margin: 0 0 4px !important; color: var(--oa-ink-primary) !important; font-size: 13px; font-weight: 500; }
      strong { color: var(--oa-ink-primary); font-weight: 500; }
      code { font-family: var(--font-mono); font-size: 12.5px; color: var(--oa-ink-primary); }
      pre { padding: 12px 16px; background: var(--oa-surface-0); border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); overflow-x: auto; }
      pre code { color: var(--oa-ink-body); line-height: 20px; }
      .oa-codeblock { position: relative; margin: 0 0 20px; overflow: hidden; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); background: var(--oa-surface-0); }
      .oa-codeblock-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px 6px 14px; border-bottom: 1px solid var(--oa-hairline-subtle); font-family: var(--font-sans); font-size: 12px; line-height: 16px; color: var(--oa-ink-muted); }
      .oa-codeblock-lang { font-weight: 500; }
      .oa-codeblock-copy-floating { position: absolute; top: 8px; right: 8px; }
      .oa-codeblock-copy { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: var(--oa-radius-control); background: transparent; color: var(--oa-ink-muted); cursor: pointer; transition: background-color var(--oa-dur-fast) var(--oa-ease), color var(--oa-dur-fast) var(--oa-ease); }
      .oa-codeblock-copy:hover, .oa-codeblock-copy:focus-visible { background: var(--oa-surface-1); color: var(--oa-ink-primary); }
      .oa-codeblock-copy[data-copied="true"] { color: var(--oa-ink-primary); }
      .oa-codeblock-copy .oa-docs-copy-icon, .oa-codeblock-copy .oa-docs-check-icon { display: block; flex: none; }
      .oa-codeblock-copy .oa-docs-check-icon { display: none; }
      .oa-codeblock-copy[data-copied="true"] .oa-docs-copy-icon { display: none; }
      .oa-codeblock-copy[data-copied="true"] .oa-docs-check-icon { display: block; }
      .oa-codeblock-pre { margin: 0; padding: 14px 16px; border: 0; border-radius: 0; background: transparent; overflow-x: auto; }
      table { display: block; width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 13px; line-height: 18px; }
      th, td { text-align: left; padding: 10px 16px 10px 0; border-bottom: 1px solid var(--oa-hairline-subtle); vertical-align: top; }
      th { color: var(--oa-ink-muted); font-weight: 400; border-bottom-color: var(--oa-hairline); }
      td:first-child { color: var(--oa-ink-primary); }

      /* Statement pages: a title, then two-tone lines on a spline from the mark. */
      body[data-layout="statements"] main { display: flex; flex-direction: column; align-items: center; justify-content: center; max-width: 1080px; padding-top: 48px; text-align: center; }
      body[data-layout="statements"] h1 { margin: 0 0 40px; font-size: 32px; line-height: 38px; letter-spacing: -0.03em; }
      body[data-layout="statements"] main > p { margin: 40px 0 0; color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; }
      .statements { display: flex; align-items: center; justify-content: center; gap: 16px; max-width: 100%; text-align: left; }
      .spline { flex: none; display: flex; align-items: center; gap: 12px; }
      .spline > svg { display: block; flex: none; }
      .spline > svg path { stroke: var(--oa-hairline-strong); stroke-width: 1; }
      /* The canonical tile mark, with a hairline so its edge reads on the void. */
      .mark { flex: none; display: block; width: 56px; height: 56px; border: 1px solid var(--oa-hairline-strong); border-radius: 21.875%; overflow: hidden; box-sizing: content-box; }
      .mark svg { display: block; width: 100%; height: 100%; }
      .statements ul { min-width: 0; margin: 0; padding: 0; list-style: none; }
      .statements li { display: flex; align-items: center; gap: 0.5em; min-height: ${SPLINE_ROW}px; margin: 0; }
      .statements .thing { flex: none; color: var(--oa-ink-primary); font-weight: 450; }
      .statements .value { color: var(--oa-ink-muted); font-variant-numeric: tabular-nums; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 40px; }
      .actions a { display: inline-flex; align-items: center; justify-content: center; min-height: 36px; padding: 0 16px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; transition: border-color var(--oa-dur-fast) var(--oa-ease); }
      .actions a:hover { border-color: var(--oa-hairline-strong); }
      .actions a.primary { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }

      /* Documentation layout: 232px sidebar + editorial column + 200px right-rail ToC. */
      .oa-docs-shell { flex: 1 0 auto; display: grid; grid-template-columns: 232px minmax(0, 1fr) 200px; gap: 40px; width: 100%; max-width: 1240px; margin: 0 auto; padding: 28px 40px 80px; }
      body[data-layout="docs"] .oa-site-header, body[data-layout="docs"] .oa-site-footer-inner { max-width: 1240px; }
      .oa-docs-sidebar { align-self: start; width: 232px; padding-right: 8px; font-size: 13px; line-height: 18px; }
      .oa-docs-search { position: relative; margin: 0 0 14px; }
      .oa-docs-search-input { width: 100%; height: 30px; padding: 0 10px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); background: var(--oa-surface-0); color: var(--oa-ink-primary); font-family: inherit; font-size: 12.5px; line-height: 18px; outline: none; transition: border-color var(--oa-dur-fast) var(--oa-ease); }
      .oa-docs-search-input::placeholder { color: var(--oa-ink-muted); }
      .oa-docs-search-input:focus { border-color: var(--oa-hairline-strong); }
      .oa-docs-search-results { position: absolute; top: 34px; left: 0; right: 0; z-index: 20; display: none; max-height: 300px; overflow-y: auto; padding: 4px; border: 1px solid var(--oa-hairline-strong); border-radius: var(--oa-radius-control); background: var(--oa-surface-0); }
      .oa-docs-search-results[data-open="true"] { display: block; }
      .oa-docs-search-item { display: block; padding: 6px 8px; border-radius: var(--oa-radius-control); text-decoration: none; }
      .oa-docs-search-item:hover { background: var(--oa-surface-1); }
      .oa-docs-search-item-title { display: block; color: var(--oa-ink-primary); font-size: 12.5px; font-weight: 500; }
      .oa-docs-search-item-desc { display: block; color: var(--oa-ink-muted); font-size: 11.5px; line-height: 15px; margin-top: 2px; }
      .oa-docs-toc { align-self: start; position: sticky; top: 72px; width: 200px; font-size: 12px; line-height: 17px; }
      .oa-docs-toc-title { margin: 0 0 8px; color: var(--oa-ink-primary); font-weight: 500; font-size: 12px; }
      .oa-docs-toc-list { margin: 0; padding: 0 0 0 10px; border-left: 1px solid var(--oa-hairline); list-style: none; }
      .oa-docs-toc-list li { margin: 0 0 4px; }
      .oa-docs-toc-link { display: block; padding: 2px 0; color: var(--oa-ink-muted); text-decoration: none; transition: color var(--oa-dur-fast) var(--oa-ease); }
      .oa-docs-toc-link[data-level="3"] { padding-left: 10px; }
      .oa-docs-toc-link:hover { color: var(--oa-ink-primary); }
      .oa-docs-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--oa-hairline-subtle); color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; }
      .oa-docs-meta a { color: var(--oa-ink-muted); text-decoration: none; }
      .oa-docs-meta a:hover { color: var(--oa-ink-primary); text-decoration: underline; }
      .oa-docs-group { margin: 0 0 6px; }
      .oa-docs-group-toggle { display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 0 8px; border-radius: var(--oa-radius-control); color: var(--oa-ink-body); font-weight: 500; list-style: none; cursor: pointer; user-select: none; transition: color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease); }
      .oa-docs-group-toggle::-webkit-details-marker { display: none; }
      .oa-docs-group-toggle:hover { background: var(--oa-surface-1); color: var(--oa-ink-primary); }
      .oa-docs-group[data-active="true"] > .oa-docs-group-toggle { color: var(--oa-ink-primary); }
      .oa-docs-group-chevron { flex: none; color: var(--oa-ink-muted); transition: transform var(--oa-dur-fast) var(--oa-ease), color var(--oa-dur-fast) var(--oa-ease); }
      .oa-docs-group[open] > .oa-docs-group-toggle .oa-docs-group-chevron { transform: rotate(90deg); color: var(--oa-ink-body); }
      .oa-docs-group-list { margin: 2px 0 8px 13px; padding: 0 0 2px 12px; border-left: 1px solid var(--oa-hairline); list-style: none; }
      .oa-docs-group-list li { margin: 0; }
      .oa-docs-nav-link { display: flex; align-items: center; min-height: 28px; padding: 0 8px; border-radius: var(--oa-radius-control); color: var(--oa-ink-muted); text-decoration: none; transition: color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease); }
      .oa-docs-nav-link:hover { background: var(--oa-surface-1); color: var(--oa-ink-body); }
      .oa-docs-nav-link[aria-current="page"] { background: var(--oa-surface-1); color: var(--oa-ink-primary); font-weight: 500; }
      body[data-layout="docs"] main { flex: none; width: 100%; min-width: 0; max-width: 720px; margin: 0; padding: 2px 0 0; }
      .oa-docs-top { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin: 0 0 10px; }
      .oa-docs-kicker { margin: 0; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; font-weight: 500; }
      .oa-docs-copy-btn { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); background: var(--oa-surface-0); color: var(--oa-ink-body); font-family: inherit; font-size: 12px; line-height: 16px; font-weight: 500; cursor: pointer; white-space: nowrap; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease), color var(--oa-dur-fast) var(--oa-ease); }
      .oa-docs-copy-btn:hover, .oa-docs-copy-btn:focus-visible { border-color: var(--oa-hairline-strong); background: var(--oa-surface-1); color: var(--oa-ink-primary); }
      .oa-docs-copy-btn[data-copied="true"] { border-color: var(--oa-hairline-strong); color: var(--oa-ink-primary); }
      .oa-docs-copy-icon, .oa-docs-check-icon { display: block; flex: none; }
      .oa-docs-check-icon { display: none; }
      .oa-docs-copy-btn[data-copied="true"] .oa-docs-copy-icon { display: none; }
      .oa-docs-copy-btn[data-copied="true"] .oa-docs-check-icon { display: block; }
      body[data-layout="docs"] h1 { margin: 0 0 14px; font-size: 30px; line-height: 36px; letter-spacing: -0.028em; }
      body[data-layout="docs"] h2 { margin: 40px 0 14px; padding-top: 24px; border-top: 1px solid var(--oa-hairline-subtle); font-size: 18px; line-height: 24px; letter-spacing: -0.02em; }
      body[data-layout="docs"] h3 { margin: 24px 0 8px; font-size: 15px; line-height: 22px; }
      body[data-layout="docs"] main > p:first-of-type { font-size: 15px; line-height: 24px; }
      body[data-layout="docs"] .oa-codeblock-pre { padding: 14px 18px; }
      .oa-docs-pager { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 56px; padding-top: 24px; border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-docs-pager-link { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); text-decoration: none; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease); }
      .oa-docs-pager-link:hover { border-color: var(--oa-hairline-strong); background: var(--oa-surface-0); }
      .oa-docs-pager-link[data-dir="next"] { grid-column: 2; text-align: right; }
      .oa-docs-pager-dir { color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; }
      .oa-docs-pager-title { color: var(--oa-ink-primary); font-size: 14px; line-height: 20px; font-weight: 500; }

      @media (max-width: 1120px) {
        .oa-docs-shell { grid-template-columns: 232px minmax(0, 1fr); max-width: 1080px; }
        body[data-layout="docs"] .oa-site-header, body[data-layout="docs"] .oa-site-footer-inner { max-width: 1080px; }
        .oa-docs-toc { display: none; }
      }
      @media (max-width: 840px) {
        .oa-docs-shell { grid-template-columns: 1fr; gap: 28px; padding: 16px 24px 56px; }
        .oa-docs-sidebar { width: 100%; padding: 0 0 16px; border-bottom: 1px solid var(--oa-hairline-subtle); }
        .oa-docs-pager { grid-template-columns: 1fr; }
        .oa-docs-pager-link[data-dir="next"] { grid-column: auto; text-align: left; }
      }
      @media (max-width: 720px) {
        main { padding: 24px 24px 48px; }
        body[data-layout="statements"] main { align-items: stretch; padding-top: 32px; }
        .spline { display: none; }
        .statements { justify-content: flex-start; }
        .statements ul { width: 100%; border-top: 1px solid var(--oa-hairline-subtle); }
        .statements li { flex-wrap: wrap; padding: 11px 0; border-bottom: 1px solid var(--oa-hairline-subtle); }
      }
      @media (prefers-reduced-motion: reduce) {
        main a, .actions a, .oa-docs-group-toggle, .oa-docs-group-chevron, .oa-docs-nav-link, .oa-docs-pager-link, .oa-docs-copy-btn, .oa-codeblock-copy { transition: none; }
      }
${PRICING_PAGE_CSS}
${CONTACT_PAGE_CSS}
${SITE_CHROME_CSS}
${DARKLIT_SYNTAX_CSS}
      /* Psionic Sans & Psionic Mono, the same files the app bundles, served from public/fonts. */
      @font-face { font-family: "Psionic Sans"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/fonts/PsionicSans-Variable.woff2) format("woff2"); }
      @font-face { font-family: "Psionic Mono"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/fonts/PsionicMono-Variable.woff2) format("woff2"); }
    `

const DOCS_CHEVRON_SVG =
  `<svg class="oa-docs-group-chevron" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5L8 6L4.5 9.5"/></svg>`

const DOCS_COPY_SVG =
  `<svg class="oa-docs-copy-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`

const DOCS_CHECK_SVG =
  `<svg class="oa-docs-check-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>`

const PUBLIC_COPY_SCRIPT =
  `<script>(function(){function fallback(text,cb){var ta=document.createElement("textarea");ta.value=text;ta.setAttribute("readonly","");ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);ta.select();try{document.execCommand("copy");cb()}finally{document.body.removeChild(ta)}}function writeText(text,cb){if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(cb).catch(function(){fallback(text,cb)})}else{fallback(text,cb)}}var mdBtn=document.querySelector(".oa-docs-copy-btn");if(mdBtn){var mdLabel=mdBtn.querySelector(".oa-docs-copy-label");var mdTimer;function mdDone(){mdBtn.setAttribute("data-copied","true");if(mdLabel)mdLabel.textContent="Copied";clearTimeout(mdTimer);mdTimer=setTimeout(function(){mdBtn.removeAttribute("data-copied");if(mdLabel)mdLabel.textContent="Copy markdown"},1800)}mdBtn.addEventListener("click",function(){var url=mdBtn.getAttribute("data-copy-md");if(!url)return;var p=fetch(url,{headers:{Accept:"text/markdown"}}).then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.text()});if(navigator.clipboard&&typeof ClipboardItem!=="undefined"){navigator.clipboard.write([new ClipboardItem({"text/plain":p.then(function(t){return new Blob([t],{type:"text/plain"})})})]).then(mdDone).catch(function(){p.then(function(t){writeText(t,mdDone)})})}else{p.then(function(t){writeText(t,mdDone)})}})}document.addEventListener("click",function(ev){var target=ev.target&&ev.target.closest?ev.target.closest(".oa-codeblock-copy"):null;if(!target)return;var block=target.closest(".oa-codeblock");var code=block?block.querySelector("pre code"):null;if(!code)return;var text=code.textContent||"";writeText(text,function(){target.setAttribute("data-copied","true");clearTimeout(target._oaTimer);target._oaTimer=setTimeout(function(){target.removeAttribute("data-copied")},1600)})});var sInput=document.querySelector(".oa-docs-search-input");var sOut=document.querySelector(".oa-docs-search-results");if(sInput&&sOut){var sTimer;function closeSearch(){sOut.removeAttribute("data-open");sOut.innerHTML=""}sInput.addEventListener("input",function(){var q=(sInput.value||"").trim();clearTimeout(sTimer);if(q.length<2){closeSearch();return}sTimer=setTimeout(function(){fetch("/ask?query="+encodeURIComponent(q),{headers:{Accept:"application/json"}}).then(function(r){return r.ok?r.json():null}).then(function(data){if(!data||!Array.isArray(data.results)){closeSearch();return}var items=data.results.filter(function(x){return x&&x.url&&x["@type"]!=="SearchSummary"}).slice(0,6);if(items.length===0){closeSearch();return}sOut.innerHTML="";items.forEach(function(it){var a=document.createElement("a");a.className="oa-docs-search-item";try{var u=new URL(it.url,window.location.origin);a.href=u.pathname+u.hash}catch(_e){a.href=it.url}var t=document.createElement("span");t.className="oa-docs-search-item-title";t.textContent=it.name||it.url;var d=document.createElement("span");d.className="oa-docs-search-item-desc";d.textContent=(it.description||"").slice(0,110);a.appendChild(t);a.appendChild(d);sOut.appendChild(a)});sOut.setAttribute("data-open","true")}).catch(function(){closeSearch()})},180)});sInput.addEventListener("keydown",function(e){if(e.key==="Escape")closeSearch()});document.addEventListener("click",function(e){if(!sOut.contains(e.target)&&e.target!==sInput)closeSearch()})}})();</script>`

const renderDocsLayout = (
  currentPath: string,
  mdPath: string,
  bodyHtml: string,
  groups: ReadonlyArray<DocsNavGroup>,
  tocHeadings: ReadonlyArray<DocsTocHeading>,
  dateModified: string,
  sourceFile?: string | undefined
): string => {
  const flatItems = groups.flatMap((g) => g.items.map((item) => ({ ...item, group: g.title })))
  const currentIdx = flatItems.findIndex((item) => item.path === currentPath)
  const activeGroup = currentIdx >= 0 ? flatItems[currentIdx]!.group : groups[0]?.title
  const prev = currentIdx > 0 ? flatItems[currentIdx - 1] : undefined
  const next = currentIdx >= 0 && currentIdx + 1 < flatItems.length ? flatItems[currentIdx + 1] : undefined

  const searchHtml =
    `<div class="oa-docs-search">` +
    `<input type="search" class="oa-docs-search-input" placeholder="Search docs..." aria-label="Search documentation" autocomplete="off" />` +
    `<div class="oa-docs-search-results" role="region" aria-label="Search results"></div>` +
    `</div>`

  const sidebarHtml =
    searchHtml +
    groups
      .map((group) => {
        const isActiveGroup = group.items.some((item) => item.path === currentPath)
        const itemsHtml = group.items
          .map((item) => {
            const current = item.path === currentPath ? ` aria-current="page"` : ""
            return `<li><a class="oa-docs-nav-link" href="${escapeHtml(item.path)}"${current}>${escapeHtml(item.label)}</a></li>`
          })
          .join("")
        return (
          `<details class="oa-docs-group" open${isActiveGroup ? ` data-active="true"` : ""}>` +
          `<summary class="oa-docs-group-toggle">${DOCS_CHEVRON_SVG}<span>${escapeHtml(group.title)}</span></summary>` +
          `<ul class="oa-docs-group-list">${itemsHtml}</ul>` +
          `</details>`
        )
      })
      .join("")

  const topRowHtml =
    `<div class="oa-docs-top">` +
    (activeGroup ? `<div class="oa-docs-kicker">${escapeHtml(activeGroup)}</div>` : `<div></div>`) +
    `<button type="button" class="oa-docs-copy-btn" data-copy-md="${escapeHtml(mdPath)}" aria-label="Copy markdown">${DOCS_COPY_SVG}${DOCS_CHECK_SVG}<span class="oa-docs-copy-label">Copy markdown</span></button>` +
    `</div>\n`

  const editUrl = sourceFile
    ? `https://github.com/OpenAgentsInc/openagents/blob/main/${sourceFile}`
    : undefined
  const metaHtml =
    `\n<div class="oa-docs-meta">` +
    `<span>Updated ${escapeHtml(dateModified)}</span>` +
    (editUrl
      ? `<a href="${escapeHtml(editUrl)}" target="_blank" rel="noopener noreferrer">Edit on GitHub</a>`
      : "") +
    `</div>`

  const pagerLinks = [
    prev
      ? `<a class="oa-docs-pager-link" data-dir="prev" href="${escapeHtml(prev.path)}"><span class="oa-docs-pager-dir">Previous</span><span class="oa-docs-pager-title">${escapeHtml(prev.label)}</span></a>`
      : "",
    next
      ? `<a class="oa-docs-pager-link" data-dir="next" href="${escapeHtml(next.path)}"><span class="oa-docs-pager-dir">Next</span><span class="oa-docs-pager-title">${escapeHtml(next.label)}</span></a>`
      : ""
  ].join("")
  const pagerHtml = pagerLinks ? `\n<nav class="oa-docs-pager" aria-label="Pagination">${pagerLinks}</nav>` : ""

  const tocHtml =
    tocHeadings.length > 0
      ? `<aside class="oa-docs-toc" aria-label="On this page">` +
        `<div class="oa-docs-toc-title">On this page</div>` +
        `<ul class="oa-docs-toc-list">` +
        tocHeadings
          .slice(0, 32)
          .map(
            (h) =>
              `<li><a class="oa-docs-toc-link" data-level="${h.level}" href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`
          )
          .join("") +
        `</ul></aside>`
      : `<aside class="oa-docs-toc" aria-hidden="true"></aside>`

  return `<div class="oa-docs-shell"><aside class="oa-docs-sidebar" aria-label="Documentation">${sidebarHtml}</aside><main>${topRowHtml}${bodyHtml}${metaHtml}${pagerHtml}</main>${tocHtml}</div>`
}

export const renderPublicPageHtml = (page: PublicPageHtmlInput): string => {
  const o = page.origin
  const canonical = `${o}${page.path}`
  const layout = page.layout ?? "article"
  const bodyHtml = renderMarkdownToHtml(page.bodyMarkdown, { statements: layout === "statements" })
  const actions =
    layout === "statements"
      ? `\n<div class="actions"><a class="primary" href="/">Open API Console</a><a href="/docs">Docs</a></div>`
      : ""
  const tocHeadings = layout === "docs" ? extractDocsTocHeadings(page.bodyMarkdown) : []
  const activeColorTheme =
    page.colorTheme ?? (layout === "pricing" ? "psionic" : "darklit")
  const mainHtml =
    page.mainHtmlOverride ??
    (layout === "pricing"
      ? renderPricingMainHtml(activeColorTheme, page.requestUrl ?? page.path)
      : layout === "contact"
        ? renderContactMainHtml()
        : layout === "docs" && page.docsNav && page.docsNav.length > 0
          ? renderDocsLayout(
              page.path,
              page.mdPath,
              bodyHtml,
              page.docsNav,
              tocHeadings,
              page.dateModified,
              page.sourceFile
            )
          : `<main>${bodyHtml}${actions}</main>`)
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": page.schemaType === "Offer" ? "WebPage" : page.schemaType,
    name: page.title,
    description: page.description,
    url: canonical,
    dateModified: page.dateModified,
    publisher: {
      "@type": "Organization",
      name: "OpenAgents, Inc.",
      url: `${o}/`
    }
  })
  const headerMark = markSvg({
    size: SITE_MARK_SIZE,
    stroke: strokeForPx(SITE_MARK_STROKE_PX, SITE_MARK_SIZE)
  }).trim()

  const hasCopyScript = layout === "docs" || bodyHtml.includes('class="oa-codeblock-copy"')
  const copyScriptHtml = hasCopyScript ? `\n    ${PUBLIC_COPY_SCRIPT}` : ""
  const contactScriptHtml = layout === "contact" ? `\n    ${CONTACT_PAGE_SCRIPT}` : ""
  const pricingScriptHtml = layout === "pricing" ? `\n    ${PRICING_PAGE_SCRIPT}` : ""

  return `<!doctype html>
<html lang="en" data-theme="dark" data-color-theme="${escapeHtml(activeColorTheme)}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${escapeHtml(page.title)} — OpenAgents</title>
    <meta name="description" content="${escapeHtml(page.description)}" />
    <meta name="theme-color" content="${DARKLIT.void}" />
    <meta name="color-scheme" content="dark" />
    <link rel="canonical" href="${escapeHtml(canonical)}" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="alternate" type="text/markdown" href="${escapeHtml(page.mdPath)}" />
    <link rel="alternate" type="text/plain" href="/llms.txt" />
    <link rel="sitemap" type="application/xml" href="/sitemap.xml" />
    <link rel="ard" href="/.well-known/ard.json" />
    <link rel="ai-catalog" href="/.well-known/ai-catalog.json" />
    <link rel="api-catalog" href="/.well-known/api-catalog" />
    <link rel="service-desc" type="application/vnd.oai.openapi+json" href="/openapi.json" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="OpenAgents" />
    <meta property="og:title" content="${escapeHtml(page.title)}" />
    <meta property="og:description" content="${escapeHtml(page.description)}" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta property="og:image" content="${escapeHtml(o)}/og/home.jpg" />
    <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/PsionicSans-Variable.woff2" />
    <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/PsionicMono-Variable.woff2" />
    <script type="application/ld+json">${jsonLd}</script>
    <style>${PAGE_CSS}</style>
  </head>
  <body data-layout="${layout}">
    ${siteHeaderHtml(page.path, headerMark)}
    ${mainHtml}
    ${siteFooterHtml(page.path, headerMark)}${copyScriptHtml}${contactScriptHtml}${pricingScriptHtml}
  </body>
</html>
`
}
