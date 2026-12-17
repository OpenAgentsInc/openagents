import { DARKLIT_THEME, DARKLIT_TOKENS, DEFAULT_COLOR_THEME_ID } from "../Theme.ts"
import type { UiColorThemeId } from "../types.ts"

export interface ThemedHtmlTokens {
  readonly themeId: UiColorThemeId
  readonly colorScheme: "dark"
  readonly surface: string
  readonly surfaceElevated: string
  readonly ink: string
  readonly inkBody: string
  readonly inkMuted: string
  readonly border: string
  readonly borderStrong: string
  readonly accentBg: string
  readonly accentFg: string
  readonly fontSans: string
  readonly fontMono: string
}

/**
 * Darklit values for self-contained HTML documents. The argument is accepted
 * for older callers. Whatever it is, the result is Darklit.
 */
export const getThemedHtmlTokens = (_themeId?: unknown): ThemedHtmlTokens => ({
  themeId: DARKLIT_THEME.id,
  colorScheme: "dark",
  surface: DARKLIT_TOKENS.void,
  surfaceElevated: DARKLIT_TOKENS.surface1,
  ink: DARKLIT_TOKENS.inkPrimary,
  inkBody: DARKLIT_TOKENS.inkBody,
  inkMuted: DARKLIT_TOKENS.inkMuted,
  border: DARKLIT_TOKENS.hairline,
  borderStrong: DARKLIT_TOKENS.hairlineStrong,
  accentBg: DARKLIT_TOKENS.inkPrimary,
  accentFg: DARKLIT_TOKENS.inkInverse,
  fontSans: DARKLIT_TOKENS.fontSans,
  fontMono: DARKLIT_TOKENS.fontMono
})

export const DEFAULT_UI_SURFACE_TOKENS: ThemedHtmlTokens = getThemedHtmlTokens(DEFAULT_COLOR_THEME_ID)

const escapeHtmlText = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const darklitRootCss = (tokens: ThemedHtmlTokens): string =>
  [
    `color-scheme:${tokens.colorScheme}`,
    `--oa-void:${DARKLIT_TOKENS.void}`,
    `--oa-surface-0:${DARKLIT_TOKENS.surface0}`,
    `--oa-surface-1:${DARKLIT_TOKENS.surface1}`,
    `--oa-surface-2:${DARKLIT_TOKENS.surface2}`,
    `--oa-surface-3:${DARKLIT_TOKENS.surface3}`,
    `--oa-hairline-subtle:${DARKLIT_TOKENS.hairlineSubtle}`,
    `--oa-hairline:${DARKLIT_TOKENS.hairline}`,
    `--oa-hairline-strong:${DARKLIT_TOKENS.hairlineStrong}`,
    `--oa-ink-primary:${DARKLIT_TOKENS.inkPrimary}`,
    `--oa-ink-body:${DARKLIT_TOKENS.inkBody}`,
    `--oa-ink-muted:${DARKLIT_TOKENS.inkMuted}`,
    `--oa-ink-faint:${DARKLIT_TOKENS.inkFaint}`,
    `--oa-ink-inverse:${DARKLIT_TOKENS.inkInverse}`,
    `--oa-sem-ok:${DARKLIT_TOKENS.semOk}`,
    `--oa-sem-alert:${DARKLIT_TOKENS.semAlert}`,
    `--oa-sem-info:${DARKLIT_TOKENS.semInfo}`,
    `--oa-sem-warn:${DARKLIT_TOKENS.semWarn}`,
    `--oa-ease:${DARKLIT_TOKENS.ease}`,
    `--oa-dur-fast:${DARKLIT_TOKENS.durFastMs}ms`,
    `--oa-dur-base:${DARKLIT_TOKENS.durBaseMs}ms`,
    `--font-sans:${tokens.fontSans}`,
    `--font-mono:${tokens.fontMono}`,
    "--color-surface:var(--oa-void)",
    "--color-surface-secondary:var(--oa-surface-0)",
    "--color-surface-elevated:var(--oa-surface-1)",
    "--color-text:var(--oa-ink-primary)",
    "--color-text-secondary:var(--oa-ink-body)",
    "--color-text-tertiary:var(--oa-ink-muted)",
    "--color-border-subtle:var(--oa-hairline-subtle)",
    "--color-border:var(--oa-hairline)",
    "--color-border-strong:var(--oa-hairline-strong)",
    "--color-ring:var(--oa-hairline-strong)",
    "--color-accent:var(--oa-ink-primary)",
    "--color-accent-ink:var(--oa-ink-inverse)",
    "font-family:var(--font-sans)",
    `font-feature-settings:${DARKLIT_TOKENS.fontFeatureSettings}`,
    "-webkit-font-smoothing:antialiased",
    "background:var(--oa-void)",
    "color:var(--color-text)"
  ].join(";")

/**
 * Generates a canonical inline `<style>` tag seeded with the Darklit
 * `@openagentsinc/ui` tokens (`--oa-*` plus the `--color-*` names) for sandboxed
 * iframe / protocol / OAuth callback documents.
 *
 * These documents are self-contained, so they can't load the bundled Psionic Sans
 * file. They name Psionic Sans first and fall back to the system face.
 *
 * `fixedViewport` applies the no-page-bounce rule: `html` never scrolls and
 * `body` is the one fixed, full-size scroll container. It is on for documents
 * this package writes in full (`buildThemedHtmlDocument`). It is off by default
 * here, because this tag is also injected into third-party artifact and MCP
 * frames whose scripts may rely on the document scrolling. Those frames still
 * get a black ground and no overscroll.
 */
export const buildThemedBaseStyleTag = (options?: {
  readonly themeId?: UiColorThemeId | undefined
  readonly bodyPadding?: string | undefined
  readonly extraCss?: string | undefined
  readonly fixedViewport?: boolean | undefined
}): string => {
  const tokens = getThemedHtmlTokens()
  const padding = options?.bodyPadding ?? "16px"
  const extra = options?.extraCss ? options.extraCss : ""
  const viewport = options?.fixedViewport
    ? "html{height:100%;overflow:hidden;overscroll-behavior:none;}body{position:fixed;inset:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:none;}"
    : "html{overscroll-behavior:none;}"
  return `<style>:root{${darklitRootCss(tokens)};}*{box-sizing:border-box;}${viewport}body{margin:0;padding:${padding};background:var(--oa-void);color:var(--color-text);}code,kbd,samp,pre{font-family:var(--font-mono);font-feature-settings:normal;}:focus-visible{outline:1px solid var(--color-ring);outline-offset:2px;}${extra}</style>`
}

export interface ThemedHtmlDocumentOptions {
  readonly title: string
  readonly bodyHtml: string
  readonly themeId?: UiColorThemeId | undefined
  readonly headExtra?: string | undefined
  readonly bodyPadding?: string | undefined
  readonly extraCss?: string | undefined
}

/**
 * Builds a complete, self-contained HTML5 document styled with the Darklit
 * `@openagentsinc/ui` tokens (used for OAuth return pages, sandboxed MCP
 * panels, and offline artifact views). The page itself never scrolls or
 * bounces: `body` is the one fixed scroll container.
 */
export const buildThemedHtmlDocument = (options: ThemedHtmlDocumentOptions): string => {
  const tokens = getThemedHtmlTokens()
  const styleTag = buildThemedBaseStyleTag({
    bodyPadding: options.bodyPadding,
    extraCss: options.extraCss,
    fixedViewport: true
  })
  return [
    "<!doctype html>",
    `<html lang="en" data-theme="${tokens.colorScheme}" data-color-theme="${tokens.themeId}">`,
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width,initial-scale=1" />',
    '<meta name="color-scheme" content="dark" />',
    `<meta name="theme-color" content="${tokens.surface}" />`,
    `<title>${escapeHtmlText(options.title)}</title>`,
    options.headExtra ?? "",
    styleTag,
    "</head>",
    `<body>${options.bodyHtml}</body>`,
    "</html>"
  ].join("")
}
