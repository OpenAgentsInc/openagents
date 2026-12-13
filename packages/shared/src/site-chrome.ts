/**
 * The header and footer of every public page: home, pricing, docs,
 * legal, login, projects and 404.
 *
 * This module is the one source. Server pages write `siteHeaderHtml` and
 * `siteFooterHtml` into their document. Client pages render the same elements
 * and classes from the same link lists (`apps/web` `SiteChrome.ts`). Both load
 * `SITE_CHROME_CSS`, so the mark, type, spacing and navigation are identical
 * on every page. Don't copy any of it into a page.
 *
 * The CSS reads the `--oa-*` tokens and states sizes in px, so it renders the
 * same whatever else a page loads.
 */

export interface SiteLink {
  readonly label: string
  readonly href: string
  /** Opens in a new tab. */
  readonly external?: boolean
  /** A route the client router owns. Every other link is a full navigation. */
  readonly client?: boolean
  /** Marks destinations that require logging in with an outline `log-in` icon and cue. */
  readonly requiresAuth?: boolean
}

export interface SiteFooterColumnSpec {
  readonly heading: string
  readonly links: ReadonlyArray<SiteLink>
}

export const SITE_NAV_LINKS: ReadonlyArray<SiteLink> = [
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: "/pricing" },
  { label: "Download", href: "/download", client: true }
]

export const SITE_LOGIN_LINK: SiteLink = {
  label: "Log in",
  href: "/login"
}

export const SITE_FOOTER_COLUMNS: ReadonlyArray<SiteFooterColumnSpec> = [
  {
    heading: "Platform",
    links: [
      { label: "Models", href: "/models", client: true },
      { label: "Swarm", href: "/swarm", client: true },
      { label: "Status", href: "/status", client: true },
      { label: "Playground", href: "/playground", client: true, requiresAuth: true }
    ]
  },
  {
    heading: "Documentation",
    links: [
      { label: "Quickstart", href: "/docs/quickstart" },
      { label: "Sandboxes", href: "/docs/sandboxes" },
      { label: "Agents", href: "/docs/agents" },
      { label: "MCP", href: "/docs/mcp" }
    ]
  },
  {
    heading: "Resources",
    links: [
      { label: "Blog", href: "/blog", client: true },
      { label: "Changelog", href: "/changelog", client: true },
      { label: "Projects", href: "/p", client: true },
      { label: "Confidential cloud", href: "/docs/models/confidential-cloud" }
    ]
  },
  {
    heading: "Company",
    links: [
      { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true },
      { label: "Terms", href: "/terms" },
      { label: "Privacy", href: "/privacy" },
      { label: "Contact", href: "/contact" }
    ]
  }
]

export const SITE_FOOTER_LINKS: ReadonlyArray<SiteLink> = [
  { label: "Terms", href: "/terms" },
  { label: "Privacy", href: "/privacy" },
  { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true }
]

export const SITE_NAME = "OpenAgents"
export const SITE_MISSION = "Open models, agent workspaces, and developer infrastructure."
export const SITE_COPYRIGHT = "© 2026 OpenAgents, Inc."
export const SITE_BOTTOM_NOTE = "Made in Austin, Texas"

/** The header mark is the glyph at 20 px, at the icon weight (docs/design/MARK.md §2). */
export const SITE_MARK_SIZE = 20
export const SITE_MARK_STROKE_PX = 1.75

/** True when `href` is the page at `path`, or the section it belongs to. */
export const isCurrentSiteLink = (href: string, path: string): boolean =>
  href === path || (href !== "/" && !href.startsWith("http") && !href.startsWith("mailto:") && path.startsWith(`${href}/`))

export const SITE_CHROME_CSS = `
.oa-site-header, .oa-site-footer { box-sizing: border-box; flex: none; width: 100%; font-family: var(--font-sans); font-size: 13px; line-height: 18px; font-weight: 400; letter-spacing: -0.004em; font-feature-settings: "cv02" 1, "cv03" 1, "cv04" 1, "cv11" 1; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
.oa-site-header { display: flex; align-items: center; justify-content: space-between; gap: 24px; max-width: 1080px; height: 72px; margin: 0 auto; padding: 8px 40px 0; }
.oa-site-footer { border-top: 1px solid var(--oa-hairline-subtle); background: var(--oa-void); color: var(--oa-ink-muted); }
.oa-site-footer-inner { box-sizing: border-box; width: 100%; max-width: 1080px; margin: 0 auto; padding: 56px 40px 44px; }
.oa-site-footer-main { display: grid; grid-template-columns: minmax(220px, 280px) minmax(0, 1fr); gap: 64px; }
.oa-site-footer-brand-col { display: flex; flex-direction: column; gap: 14px; max-width: 260px; }
.oa-site-footer-mission { margin: 0; color: var(--oa-ink-muted); font-size: 13px; line-height: 20px; text-wrap: pretty; }
.oa-site-footer-columns { display: flex; justify-content: space-between; gap: 32px; }
.oa-site-footer-col { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.oa-site-footer-heading { margin: 0; color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; letter-spacing: -0.01em; }
.oa-site-footer-list { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0; list-style: none; }
.oa-site-footer-list li { margin: 0; }
.oa-site-footer-bottom { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-top: 48px; padding-top: 24px; border-top: 1px solid var(--oa-hairline-subtle); color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; letter-spacing: 0; }
.oa-site-nav-group { display: flex; align-items: center; gap: 20px; }
.oa-site-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 0 22px; margin: 0; padding: 0; }
.oa-site-link, .oa-site-brand { display: inline-flex; align-items: center; margin: 0; padding: 0; text-decoration: none; white-space: nowrap; transition: color 140ms cubic-bezier(0.22, 1, 0.36, 1); }
.oa-site-link { gap: 4px; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; font-weight: 400; }
.oa-site-link-ext, .oa-site-link-auth-icon { display: block; flex: none; opacity: 0.72; transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms cubic-bezier(0.22, 1, 0.36, 1); }
.oa-site-link:hover .oa-site-link-ext, .oa-site-link:focus-visible .oa-site-link-ext { opacity: 1; transform: translate(1px, -1px); }
.oa-site-link:hover .oa-site-link-auth-icon, .oa-site-link:focus-visible .oa-site-link-auth-icon { opacity: 1; transform: translateX(1px); }
.oa-site-link:hover, .oa-site-link:focus-visible, .oa-site-link[aria-current="page"] { color: var(--oa-ink-primary); }
.oa-site-login-btn { display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 14px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-1); color: var(--oa-ink-primary); font-size: 13px; font-weight: 500; line-height: 18px; text-decoration: none; white-space: nowrap; transition: border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), background-color 140ms cubic-bezier(0.22, 1, 0.36, 1); }
.oa-site-login-btn:hover, .oa-site-login-btn:focus-visible { border-color: var(--oa-hairline-strong); background: var(--oa-surface-2); }
.oa-site-brand { gap: 8px; color: var(--oa-ink-primary); font-size: 15px; line-height: 20px; font-weight: 500; letter-spacing: -0.015em; }
.oa-site-brand svg { display: block; flex: none; width: ${SITE_MARK_SIZE}px; height: ${SITE_MARK_SIZE}px; }
@media (max-width: 940px) {
  .oa-site-footer-main { grid-template-columns: 1fr; gap: 40px; }
}
@media (max-width: 840px) {
  .oa-site-header { padding: 8px 24px 0; }
  .oa-site-header .oa-site-nav { display: none; }
  .oa-site-footer-inner { padding: 44px 24px 36px; }
}
@media (max-width: 680px) {
  .oa-site-footer-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 32px 24px; }
}
@media (prefers-reduced-motion: reduce) {
  .oa-site-link, .oa-site-link-ext, .oa-site-link-auth-icon, .oa-site-brand, .oa-site-login-btn { transition: none; }
}
`

const escapeAttr = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")

const EXTERNAL_ARROW_SVG =
  `<svg class="oa-site-link-ext" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7"/><path d="M7 7h10v10"/></svg>`

const LOGIN_ICON_SVG =
  `<svg class="oa-site-link-auth-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-4"/><path d="M10 17l5 -5l-5 -5"/><path d="M15 12H3"/></svg>`

const linkHtml = (link: SiteLink, path: string): string =>
  `<a class="oa-site-link" href="${escapeAttr(link.href)}"` +
  (link.external ? ` target="_blank" rel="noopener noreferrer"` : "") +
  (link.requiresAuth ? ` title="Log in required" aria-label="${escapeAttr(link.label)} (Log in required)" data-requires-auth="true"` : "") +
  (isCurrentSiteLink(link.href, path) ? ` aria-current="page"` : "") +
  `><span>${link.label}</span>${link.external ? EXTERNAL_ARROW_SVG : ""}${link.requiresAuth ? LOGIN_ICON_SVG : ""}</a>`

const loginButtonHtml = (path: string): string =>
  isCurrentSiteLink(SITE_LOGIN_LINK.href, path)
    ? `<span class="oa-site-login-btn" aria-current="page">${SITE_LOGIN_LINK.label}</span>`
    : `<a class="oa-site-login-btn" href="${escapeAttr(SITE_LOGIN_LINK.href)}">${SITE_LOGIN_LINK.label}</a>`

/** The header as a string. `markSvg` is the 20 px glyph from the kit's mark module. */
export const siteHeaderHtml = (path: string, markSvg: string): string =>
  `<header class="oa-site-header">` +
  `<a class="oa-site-brand" href="/" aria-label="${SITE_NAME} home">${markSvg}<span>${SITE_NAME}</span></a>` +
  `<div class="oa-site-nav-group">` +
  `<nav class="oa-site-nav" aria-label="Primary">${SITE_NAV_LINKS.map((link) => linkHtml(link, path)).join("")}</nav>` +
  loginButtonHtml(path) +
  `</div>` +
  `</header>`

export const siteFooterHtml = (path: string, markSvg = ""): string => {
  const columnsHtml = SITE_FOOTER_COLUMNS.map(
    (col) =>
      `<div class="oa-site-footer-col">` +
      `<h3 class="oa-site-footer-heading">${col.heading}</h3>` +
      `<ul class="oa-site-footer-list">${col.links.map((link) => `<li>${linkHtml(link, path)}</li>`).join("")}</ul>` +
      `</div>`
  ).join("")

  return (
    `<footer class="oa-site-footer">` +
    `<div class="oa-site-footer-inner">` +
    `<div class="oa-site-footer-main">` +
    `<div class="oa-site-footer-brand-col">` +
    `<span class="oa-site-brand">${markSvg}<span>${SITE_NAME}</span></span>` +
    `<p class="oa-site-footer-mission">${SITE_MISSION}</p>` +
    `</div>` +
    `<nav class="oa-site-footer-columns" aria-label="Footer">${columnsHtml}</nav>` +
    `</div>` +
    `<div class="oa-site-footer-bottom">` +
    `<span>${SITE_COPYRIGHT}</span>` +
    `<span>${SITE_BOTTOM_NOTE}</span>` +
    `</div>` +
    `</div>` +
    `</footer>`
  )
}
