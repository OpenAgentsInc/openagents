/**
 * Layer 7 — Effect Schema semantic theme tokens for Psionic Code's OpenTUI renderer.
 *
 * Preserves OpenAgents Darklit v2 (`#000000` ground + Psionic blue accent) while
 * encoding the exact 5-tier intensity and surface hierarchy from Claude Code's
 * fullscreen TUI (`text` > `accent` > `secondary` > `muted` > `subtle`, with a
 * subtle elevated band strictly for submitted user prompts and medium-contrast
 * horizontal prompt rules).
 *
 * Components reference tokens strictly by semantic role (never raw hex literals).
 */
import { SyntaxStyle, type NativeResourceOwner } from "@opentui/core"
import * as Schema from "effect/Schema"

export const PsionicThemeTokens = Schema.Struct({
  surface: Schema.Struct({
    ground: Schema.NonEmptyString,
    userMessage: Schema.NonEmptyString,
    code: Schema.NonEmptyString,
    input: Schema.NonEmptyString
  }),
  border: Schema.Struct({
    prompt: Schema.NonEmptyString,
    promptActive: Schema.NonEmptyString,
    subtle: Schema.NonEmptyString
  }),
  text: Schema.Struct({
    primary: Schema.NonEmptyString,
    secondary: Schema.NonEmptyString,
    muted: Schema.NonEmptyString,
    subtle: Schema.NonEmptyString,
    accent: Schema.NonEmptyString,
    accentShimmer: Schema.NonEmptyString,
    userPrompt: Schema.NonEmptyString
  }),
  feedback: Schema.Struct({
    info: Schema.NonEmptyString,
    success: Schema.NonEmptyString,
    warning: Schema.NonEmptyString,
    error: Schema.NonEmptyString
  }),
  syntax: Schema.Struct({
    keyword: Schema.NonEmptyString,
    string: Schema.NonEmptyString,
    comment: Schema.NonEmptyString,
    heading: Schema.NonEmptyString,
    code: Schema.NonEmptyString,
    link: Schema.NonEmptyString
  })
})
export type PsionicThemeTokens = typeof PsionicThemeTokens.Type

/**
 * Darklit v2 terminal palette mapped onto Claude Code's 5-tier intensity hierarchy:
 * - Tier 1 (`#ffffff` / `#f4f4f6`): primary prose, bold headers/tool names, user text, `⏺` reply bullet
 * - Tier 2 (`#60a5fa` / `#93c5fd`): Psionic brand emblem, live animated spinner, running tool dot
 * - Tier 3 (`#34d399` / `#fbbf24` / `#f87171`): semantic tool success, warnings, errors
 * - Tier 4 (`#a4a4b2`): secondary args, tool results, thinking body
 * - Tier 5 (`#7a7a88` / `#585866`): prompt horizontal rules, `∴` header, `❯` history gutter, `⎿` connector, footer hints
 */
export const DARKLIT_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#000000",
    userMessage: "#1f1f24",
    code: "#0b0b0e",
    input: "#000000"
  },
  border: {
    prompt: "#7a7a88",
    promptActive: "#9898a8",
    subtle: "#34343e"
  },
  text: {
    primary: "#f4f4f6",
    secondary: "#a4a4b2",
    muted: "#7a7a88",
    subtle: "#585866",
    accent: "#60a5fa",
    accentShimmer: "#93c5fd",
    userPrompt: "#ffffff"
  },
  feedback: {
    info: "#60a5fa",
    success: "#34d399",
    warning: "#fbbf24",
    error: "#f87171"
  },
  syntax: {
    keyword: "#93c5fd",
    string: "#86efac",
    comment: "#71717a",
    heading: "#ffffff",
    code: "#e2e8f0",
    link: "#60a5fa"
  }
})

export function createPsionicSyntaxStyle(
  owner: NativeResourceOwner,
  theme: PsionicThemeTokens = DARKLIT_PSIONIC_THEME
): SyntaxStyle {
  return SyntaxStyle.fromStyles(
    {
      default: { fg: theme.text.primary },
      "markup.heading": { fg: theme.syntax.heading, bold: true },
      "markup.heading.1": { fg: theme.syntax.heading, bold: true },
      "markup.heading.2": { fg: theme.syntax.heading, bold: true },
      "markup.heading.3": { fg: theme.syntax.heading, bold: true },
      "markup.strong": { fg: theme.text.primary, bold: true },
      "markup.italic": { fg: theme.text.secondary, italic: true },
      "markup.raw": { fg: theme.syntax.code, bg: theme.surface.code },
      "markup.link": { fg: theme.syntax.link, underline: true },
      "markup.link.url": { fg: theme.text.muted },
      "markup.list": { fg: theme.text.accent },
      "markup.quote": { fg: theme.text.secondary, italic: true },
      keyword: { fg: theme.syntax.keyword, bold: true },
      string: { fg: theme.syntax.string },
      comment: { fg: theme.syntax.comment, italic: true },
      conceal: { fg: theme.text.muted }
    },
    owner
  )
}
