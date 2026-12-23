import {
  ARCADE_THEME,
  ARCADE_TOKENS,
  DARKLIT_THEME,
  DARKLIT_TOKENS,
  DEFAULT_COLOR_THEME_ID,
  normalizeColorThemeId,
  PSIONIC_THEME,
  PSIONIC_TOKENS
} from "../Theme.ts"
import type { UiColorThemeId } from "../types.ts"

export interface ThemedHtmlTokens {
  readonly themeId: UiColorThemeId
  readonly colorScheme: "dark"
  readonly surface: string
  readonly surface0: string
  readonly surfaceElevated: string
  readonly surface2: string
  readonly surface3: string
  readonly borderSubtle: string
  readonly ink: string
  readonly inkBody: string
  readonly inkMuted: string
  readonly inkFaint: string
  readonly inkInverse: string
  readonly border: string
  readonly borderStrong: string
  readonly semOk: string
  readonly semAlert: string
  readonly semInfo: string
  readonly semWarn: string
  readonly accentBg: string
  readonly accentFg: string
  readonly fontSans: string
  readonly fontMono: string
  readonly fontAccent: string
}

/**
 * Resolves self-contained HTML document tokens for `darklit` (default),
 * `arcade`, or `psionic`. Retired or unknown theme ids safely resolve to `darklit`.
 */
export const getThemedHtmlTokens = (themeId?: unknown): ThemedHtmlTokens => {
  const normalized = normalizeColorThemeId(themeId)
  if (normalized === "psionic") {
    return {
      themeId: PSIONIC_THEME.id,
      colorScheme: "dark",
      surface: PSIONIC_TOKENS.void,
      surface0: PSIONIC_TOKENS.surface0,
      surfaceElevated: PSIONIC_TOKENS.surface1,
      surface2: PSIONIC_TOKENS.surface2,
      surface3: PSIONIC_TOKENS.surface3,
      borderSubtle: PSIONIC_TOKENS.hairlineSubtle,
      ink: PSIONIC_TOKENS.inkPrimary,
      inkBody: PSIONIC_TOKENS.inkBody,
      inkMuted: PSIONIC_TOKENS.inkMuted,
      inkFaint: PSIONIC_TOKENS.inkFaint,
      inkInverse: PSIONIC_TOKENS.inkInverse,
      border: PSIONIC_TOKENS.hairline,
      borderStrong: PSIONIC_TOKENS.hairlineStrong,
      semOk: PSIONIC_TOKENS.semOk,
      semAlert: PSIONIC_TOKENS.semAlert,
      semInfo: PSIONIC_TOKENS.semInfo,
      semWarn: PSIONIC_TOKENS.semWarn,
      accentBg: PSIONIC_TOKENS.tint,
      accentFg: PSIONIC_TOKENS.inkInverse,
      fontSans: PSIONIC_TOKENS.fontSans,
      fontMono: PSIONIC_TOKENS.fontMono,
      fontAccent: PSIONIC_TOKENS.fontAccent
    }
  }
  if (normalized === "arcade") {
    return {
      themeId: ARCADE_THEME.id,
      colorScheme: "dark",
      surface: ARCADE_TOKENS.void,
      surface0: ARCADE_TOKENS.surface0,
      surfaceElevated: ARCADE_TOKENS.surface1,
      surface2: ARCADE_TOKENS.surface2,
      surface3: ARCADE_TOKENS.surface3,
      borderSubtle: ARCADE_TOKENS.hairlineSubtle,
      ink: ARCADE_TOKENS.inkPrimary,
      inkBody: ARCADE_TOKENS.inkBody,
      inkMuted: ARCADE_TOKENS.inkMuted,
      inkFaint: ARCADE_TOKENS.inkFaint,
      inkInverse: ARCADE_TOKENS.inkInverse,
      border: ARCADE_TOKENS.hairline,
      borderStrong: ARCADE_TOKENS.hairlineStrong,
      semOk: ARCADE_TOKENS.semOk,
      semAlert: ARCADE_TOKENS.semAlert,
      semInfo: ARCADE_TOKENS.semInfo,
      semWarn: ARCADE_TOKENS.semWarn,
      accentBg: ARCADE_TOKENS.tint,
      accentFg: ARCADE_TOKENS.inkInverse,
      fontSans: ARCADE_TOKENS.fontSans,
      fontMono: ARCADE_TOKENS.fontMono,
      fontAccent: ARCADE_TOKENS.fontAccent
    }
  }
  return {
    themeId: DARKLIT_THEME.id,
    colorScheme: "dark",
    surface: DARKLIT_TOKENS.void,
    surface0: DARKLIT_TOKENS.surface0,
    surfaceElevated: DARKLIT_TOKENS.surface1,
    surface2: DARKLIT_TOKENS.surface2,
    surface3: DARKLIT_TOKENS.surface3,
    borderSubtle: DARKLIT_TOKENS.hairlineSubtle,
    ink: DARKLIT_TOKENS.inkPrimary,
    inkBody: DARKLIT_TOKENS.inkBody,
    inkMuted: DARKLIT_TOKENS.inkMuted,
    inkFaint: DARKLIT_TOKENS.inkFaint,
    inkInverse: DARKLIT_TOKENS.inkInverse,
    border: DARKLIT_TOKENS.hairline,
    borderStrong: DARKLIT_TOKENS.hairlineStrong,
    semOk: DARKLIT_TOKENS.semOk,
    semAlert: DARKLIT_TOKENS.semAlert,
    semInfo: DARKLIT_TOKENS.semInfo,
    semWarn: DARKLIT_TOKENS.semWarn,
    accentBg: DARKLIT_TOKENS.inkPrimary,
    accentFg: DARKLIT_TOKENS.inkInverse,
    fontSans: DARKLIT_TOKENS.fontSans,
    fontMono: DARKLIT_TOKENS.fontMono,
    fontAccent: DARKLIT_TOKENS.fontAccent
  }
}

export const DEFAULT_UI_SURFACE_TOKENS: ThemedHtmlTokens = getThemedHtmlTokens(DEFAULT_COLOR_THEME_ID)

const escapeHtmlText = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const themedRootCss = (tokens: ThemedHtmlTokens): string =>
  [
    `color-scheme:${tokens.colorScheme}`,
    `--oa-void:${tokens.surface}`,
    `--oa-surface-0:${tokens.surface0}`,
    `--oa-surface-1:${tokens.surfaceElevated}`,
    `--oa-surface-2:${tokens.surface2}`,
    `--oa-surface-3:${tokens.surface3}`,
    `--oa-hairline-subtle:${tokens.borderSubtle}`,
    `--oa-hairline:${tokens.border}`,
    `--oa-hairline-strong:${tokens.borderStrong}`,
    `--oa-ink-primary:${tokens.ink}`,
    `--oa-ink-body:${tokens.inkBody}`,
    `--oa-ink-muted:${tokens.inkMuted}`,
    `--oa-ink-faint:${tokens.inkFaint}`,
    `--oa-ink-inverse:${tokens.inkInverse}`,
    `--oa-sem-ok:${tokens.semOk}`,
    `--oa-sem-alert:${tokens.semAlert}`,
    `--oa-sem-info:${tokens.semInfo}`,
    `--oa-sem-warn:${tokens.semWarn}`,
    `--oa-ease:${DARKLIT_TOKENS.ease}`,
    `--oa-dur-fast:${DARKLIT_TOKENS.durFastMs}ms`,
    `--oa-dur-base:${DARKLIT_TOKENS.durBaseMs}ms`,
    `--font-sans:${tokens.fontSans}`,
    `--font-mono:${tokens.fontMono}`,
    `--oa-font-accent:${tokens.fontAccent}`,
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
    `--color-accent:${tokens.accentBg}`,
    `--color-accent-ink:${tokens.accentFg}`,
    "font-family:var(--font-sans)",
    `font-feature-settings:${DARKLIT_TOKENS.fontFeatureSettings}`,
    "-webkit-font-smoothing:antialiased",
    "background:var(--oa-void)",
    "color:var(--color-text)"
  ].join(";")

/**
 * Generates a canonical inline `<style>` tag seeded with `@openagentsinc/ui`
 * tokens (`--oa-*` plus `--color-*`) for sandboxed iframe / protocol / OAuth
 * callback documents.
 */
export const buildThemedBaseStyleTag = (options?: {
  readonly themeId?: UiColorThemeId | undefined
  readonly bodyPadding?: string | undefined
  readonly extraCss?: string | undefined
  readonly fixedViewport?: boolean | undefined
}): string => {
  const tokens = getThemedHtmlTokens(options?.themeId)
  const padding = options?.bodyPadding ?? "16px"
  const extra = options?.extraCss ? options.extraCss : ""
  const viewport = options?.fixedViewport
    ? "html{height:100%;overflow:hidden;overscroll-behavior:none;}body{position:fixed;inset:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:none;}"
    : "html{overscroll-behavior:none;}"
  return `<style>:root{${themedRootCss(tokens)};}*{box-sizing:border-box;}${viewport}body{margin:0;padding:${padding};background:var(--oa-void);color:var(--color-text);}code,kbd,samp,pre{font-family:var(--font-mono);font-feature-settings:normal;}:focus-visible{outline:1px solid var(--color-ring);outline-offset:2px;}${extra}</style>`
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
 * Builds a complete, self-contained HTML5 document styled with `@openagentsinc/ui`
 * tokens (`darklit` or `arcade`).
 */
export const buildThemedHtmlDocument = (options: ThemedHtmlDocumentOptions): string => {
  const tokens = getThemedHtmlTokens(options.themeId)
  const styleTag = buildThemedBaseStyleTag({
    themeId: options.themeId,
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
