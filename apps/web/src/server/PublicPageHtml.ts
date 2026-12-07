import { DARKLIT, DARKLIT_FIXED_VIEWPORT_CSS } from "@openagentsinc/shared/darklit.ts"
import { markSvg } from "@openagentsinc/ui/icons"

/**
 * The server page template for docs, pricing, about, contact and legal pages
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
  readonly layout?: "article" | "statements" | undefined
  readonly bodyMarkdown: string
  readonly origin: string
  readonly dateModified: string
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
    `<div class="spline" aria-hidden="true"><span class="mark">${markSvg({ size: 24 }).trim()}</span>` +
    `<svg viewBox="0 0 ${SPLINE_WIDTH} ${height}" width="${SPLINE_WIDTH}" height="${height}" fill="none">${paths}</svg></div>` +
    `<ul>${rows}</ul></div>`
  )
}

/**
 * Deterministic Markdown-to-semantic-HTML renderer for first-party static docs and trust pages.
 * Preserves sequential headings, language-tagged fenced code blocks, lists, and Markdown tables.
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
      const lang = trimmed.slice(3).trim().replace(/[^a-zA-Z0-9_-]/g, "")
      const codeLines: Array<string> = []
      i += 1
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "")
        i += 1
      }
      i += 1
      const langAttr = lang.length > 0 ? ` class="language-${lang}"` : ""
      html.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`)
      continue
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      const text = headingMatch[2]!
      const id = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
      html.push(`<h${level} id="${id}">${renderInlineMarkdown(text)}</h${level}>`)
      i += 1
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
          .split("|")
          .map((c) => c.trim())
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

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: Array<string> = []
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^[-*]\s+/, ""))
        i += 1
      }
      const pairs = items.map((item) => STATEMENT_RE.exec(item))
      if (options?.statements && pairs.every((pair) => pair !== null)) {
        html.push(renderStatements(pairs.map((pair) => [pair![1]!, pair![2]!] as const)))
      } else {
        html.push(`<ul>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</ul>`)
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
      !/^[-*]\s+/.test((lines[i] ?? "").trim()) &&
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
  `--oa-hairline-subtle:${DARKLIT.hairlineSubtle}`,
  `--oa-hairline:${DARKLIT.hairline}`,
  `--oa-hairline-strong:${DARKLIT.hairlineStrong}`,
  `--oa-ink-primary:${DARKLIT.inkPrimary}`,
  `--oa-ink-body:${DARKLIT.inkBody}`,
  `--oa-ink-muted:${DARKLIT.inkMuted}`,
  `--oa-ink-inverse:${DARKLIT.inkInverse}`,
  `--font-sans:${DARKLIT.fontSans}`,
  `--font-mono:${DARKLIT.fontMono}`,
  `--oa-radius-control:${DARKLIT.radiusControl}`,
  `--oa-radius-card:${DARKLIT.radiusCard}`,
  `--oa-ease:cubic-bezier(0.22, 1, 0.36, 1)`,
  `--oa-dur-fast:140ms`
].join(";")

const PAGE_CSS = `
      :root { color-scheme: dark; ${TOKENS_CSS}; }
      * { box-sizing: border-box; }
      /* Fixed viewport: the page never scrolls or bounces. The body is the one scroll container. */
      ${DARKLIT_FIXED_VIEWPORT_CSS}
      body { margin: 0; display: flex; flex-direction: column; color: var(--oa-ink-body); font-family: var(--font-sans); font-feature-settings: "cv02" 1, "cv03" 1, "cv04" 1, "cv11" 1; font-size: 14px; line-height: 22px; letter-spacing: -0.006em; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
      header, footer { flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; width: 100%; max-width: 1184px; margin: 0 auto; padding: 24px 48px; font-size: 13px; line-height: 18px; }
      footer { color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; }
      nav { display: flex; flex-wrap: wrap; gap: 0 24px; }
      header a, footer a { display: inline-flex; align-items: center; min-height: 36px; color: var(--oa-ink-body); text-decoration: none; transition: color var(--oa-dur-fast) var(--oa-ease); }
      footer a { color: var(--oa-ink-muted); }
      header a:hover, footer a:hover, header a[aria-current="page"] { color: var(--oa-ink-primary); }
      header .brand { gap: 8px; color: var(--oa-ink-primary); font-size: 15px; line-height: 21px; font-weight: 500; letter-spacing: -0.015em; }
      main { flex: 1 0 auto; width: 100%; max-width: 768px; margin: 0 auto; padding: 32px 48px 72px; }
      main a { color: var(--oa-ink-primary); text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; text-decoration-color: var(--oa-hairline-strong); transition: text-decoration-color var(--oa-dur-fast) var(--oa-ease); }
      main a:hover { text-decoration-color: var(--oa-ink-primary); }
      h1, h2, h3 { color: var(--oa-ink-primary); font-weight: 500; }
      h1 { margin: 0 0 16px; font-size: 20px; line-height: 26px; letter-spacing: -0.02em; }
      h2 { margin: 40px 0 12px; font-size: 15px; line-height: 21px; letter-spacing: -0.015em; }
      h3 { margin: 24px 0 8px; font-size: 14px; line-height: 22px; }
      p, ul, pre, table { margin: 0 0 16px; }
      ul { padding-left: 20px; }
      li { margin-bottom: 4px; }
      strong { color: var(--oa-ink-primary); font-weight: 500; }
      code { font-family: var(--font-mono); font-size: 12.5px; color: var(--oa-ink-primary); }
      pre { padding: 12px 16px; background: var(--oa-surface-0); border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); overflow-x: auto; }
      pre code { color: var(--oa-ink-body); line-height: 20px; }
      table { display: block; width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 13px; line-height: 18px; }
      th, td { text-align: left; padding: 10px 16px 10px 0; border-bottom: 1px solid var(--oa-hairline-subtle); vertical-align: top; }
      th { color: var(--oa-ink-muted); font-weight: 400; border-bottom-color: var(--oa-hairline); }
      td:first-child { color: var(--oa-ink-primary); }

      /* Statement pages: a title, then two-tone lines on a spline from the mark. */
      body[data-layout="statements"] main { display: flex; flex-direction: column; align-items: center; justify-content: center; max-width: 1184px; padding-top: 48px; text-align: center; }
      body[data-layout="statements"] h1 { margin: 0 0 40px; font-size: 32px; line-height: 38px; letter-spacing: -0.03em; }
      body[data-layout="statements"] main > p { margin: 40px 0 0; color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; }
      .statements { display: flex; align-items: center; justify-content: center; gap: 16px; max-width: 100%; text-align: left; }
      .spline { flex: none; display: flex; align-items: center; gap: 12px; }
      .spline > svg { display: block; flex: none; }
      .spline > svg path { stroke: var(--oa-hairline-strong); stroke-width: 1; }
      .mark { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); background: var(--oa-surface-0); color: var(--oa-ink-primary); }
      .statements ul { min-width: 0; margin: 0; padding: 0; list-style: none; }
      .statements li { display: flex; align-items: center; gap: 0.5em; min-height: ${SPLINE_ROW}px; margin: 0; }
      .statements .thing { flex: none; color: var(--oa-ink-primary); font-weight: 450; }
      .statements .value { color: var(--oa-ink-muted); font-variant-numeric: tabular-nums; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 40px; }
      .actions a { display: inline-flex; align-items: center; justify-content: center; min-height: 36px; padding: 0 16px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; transition: border-color var(--oa-dur-fast) var(--oa-ease); }
      .actions a:hover { border-color: var(--oa-hairline-strong); }
      .actions a.primary { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }

      @media (max-width: 720px) {
        header, footer { padding: 16px 24px; }
        nav { gap: 0 16px; }
        main { padding: 24px 24px 48px; }
        body[data-layout="statements"] main { align-items: stretch; padding-top: 32px; }
        .spline { display: none; }
        .statements { justify-content: flex-start; }
        .statements ul { width: 100%; border-top: 1px solid var(--oa-hairline-subtle); }
        .statements li { flex-wrap: wrap; padding: 11px 0; border-bottom: 1px solid var(--oa-hairline-subtle); }
      }
      @media (prefers-reduced-motion: reduce) {
        header a, footer a, main a, .actions a { transition: none; }
      }
    `

const NAV_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["Docs", "/docs"],
  ["Pricing", "/pricing"],
  ["GitHub", "https://github.com/OpenAgentsInc/openagents"],
  ["Log in", "/login"]
]

const FOOTER_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["About", "/about"],
  ["Contact", "/contact"],
  ["Privacy", "/privacy"],
  ["Terms", "/terms"]
]

export const renderPublicPageHtml = (page: PublicPageHtmlInput): string => {
  const o = page.origin
  const canonical = `${o}${page.path}`
  const layout = page.layout ?? "article"
  const bodyHtml = renderMarkdownToHtml(page.bodyMarkdown, { statements: layout === "statements" })
  const actions =
    layout === "statements"
      ? `\n<div class="actions"><a class="primary" href="/">Download</a><a href="/chat">Open in browser</a></div>`
      : ""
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
      url: `${o}/`,
      email: "support@openagents.com"
    }
  })
  const navLink = ([label, href]: readonly [string, string]): string => {
    const current = href === page.path || (href === "/docs" && page.path.startsWith("/docs/"))
    return `<a href="${escapeHtml(href)}"${current ? ' aria-current="page"' : ""}>${label}</a>`
  }

  return `<!doctype html>
<html lang="en" data-theme="dark" data-color-theme="darklit">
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
    <script type="application/ld+json">${jsonLd}</script>
    <style>${PAGE_CSS}</style>
  </head>
  <body data-layout="${layout}">
    <header>
      <a class="brand" href="/" aria-label="OpenAgents home">${markSvg({ size: 18 }).trim()}<span>OpenAgents</span></a>
      <nav aria-label="Primary">${NAV_LINKS.map(navLink).join("")}</nav>
    </header>
    <main>${bodyHtml}${actions}</main>
    <footer>
      <span>© 2026 OpenAgents, Inc.</span>
      <nav aria-label="Footer">${FOOTER_LINKS.map(navLink).join("")}<a href="${escapeHtml(page.mdPath)}">Markdown</a></nav>
    </footer>
  </body>
</html>
`
}
