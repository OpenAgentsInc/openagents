import { DEFAULT_COLOR_THEME_ID, getColorThemeSpec } from "../Theme.ts"
import type { UiColorThemeId } from "../types.ts"

export interface ThemedHtmlTokens {
  readonly themeId: UiColorThemeId
  readonly colorScheme: "dark" | "light"
  readonly surface: string
  readonly surfaceElevated: string
  readonly ink: string
  readonly inkMuted: string
  readonly border: string
  readonly accentBg: string
  readonly accentFg: string
}

export const getThemedHtmlTokens = (
  themeId: UiColorThemeId = DEFAULT_COLOR_THEME_ID
): ThemedHtmlTokens => {
  const spec = getColorThemeSpec(themeId)
  return {
    themeId: spec.id,
    colorScheme: spec.polarity,
    surface: spec.windowBackgroundHex,
    surfaceElevated: spec.swatch.sidebarBg,
    ink: spec.windowSymbolHex,
    inkMuted: spec.swatch.mutedFg,
    border: spec.swatch.border,
    accentBg: spec.swatch.accentBg,
    accentFg: spec.swatch.accentFg
  }
}

export const DEFAULT_UI_SURFACE_TOKENS: ThemedHtmlTokens = getThemedHtmlTokens(DEFAULT_COLOR_THEME_ID)

const escapeHtmlText = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

/**
 * Generates a canonical inline `<style>` tag seeded with `@openagentsinc/ui`
 * theme variables (`--color-surface`, `--color-text`, `--color-border`, etc.)
 * for sandboxed iframe / protocol / OAuth callback documents.
 */
export const buildThemedBaseStyleTag = (options?: {
  readonly themeId?: UiColorThemeId | undefined
  readonly bodyPadding?: string | undefined
  readonly extraCss?: string | undefined
}): string => {
  const tokens = getThemedHtmlTokens(options?.themeId ?? DEFAULT_COLOR_THEME_ID)
  const padding = options?.bodyPadding ?? "16px"
  const extra = options?.extraCss ? options.extraCss : ""
  return `<style>:root{color-scheme:${tokens.colorScheme};--color-surface:${tokens.surface};--color-surface-secondary:${tokens.surfaceElevated};--color-text:${tokens.ink};--color-text-secondary:${tokens.inkMuted};--color-border:${tokens.border};--color-accent:${tokens.accentBg};--color-accent-ink:${tokens.accentFg};font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",system-ui,sans-serif;background:var(--color-surface);color:var(--color-text);}*{box-sizing:border-box;}body{margin:0;padding:${padding};background:var(--color-surface);color:var(--color-text);}${extra}</style>`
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
 * Builds a complete, self-contained HTML5 document styled with canonical
 * `@openagentsinc/ui` tokens (used for OAuth return pages, sandboxed MCP
 * panels, and offline artifact views).
 */
export const buildThemedHtmlDocument = (options: ThemedHtmlDocumentOptions): string => {
  const tokens = getThemedHtmlTokens(options.themeId ?? DEFAULT_COLOR_THEME_ID)
  const styleTag = buildThemedBaseStyleTag({
    themeId: tokens.themeId,
    bodyPadding: options.bodyPadding,
    extraCss: options.extraCss
  })
  return [
    "<!doctype html>",
    `<html lang="en" data-theme="${tokens.colorScheme}" data-color-theme="${tokens.themeId}">`,
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width,initial-scale=1" />',
    `<meta name="theme-color" content="${tokens.surface}" />`,
    `<title>${escapeHtmlText(options.title)}</title>`,
    options.headExtra ?? "",
    styleTag,
    "</head>",
    `<body>${options.bodyHtml}</body>`,
    "</html>"
  ].join("")
}
