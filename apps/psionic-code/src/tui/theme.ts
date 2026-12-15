/**
 * Layer 7 — Effect Schema semantic theme tokens for Psionic Code's OpenTUI renderer.
 *
 * Components reference tokens strictly by semantic role (never raw hex literals).
 */
import { SyntaxStyle, type NativeResourceOwner } from "@opentui/core"
import * as Schema from "effect/Schema"

export const PsionicThemeTokens = Schema.Struct({
  surface: Schema.Struct({
    ground: Schema.NonEmptyString,
    panel: Schema.NonEmptyString,
    input: Schema.NonEmptyString,
    inputFocused: Schema.NonEmptyString
  }),
  border: Schema.Struct({
    subtle: Schema.NonEmptyString,
    focused: Schema.NonEmptyString
  }),
  text: Schema.Struct({
    primary: Schema.NonEmptyString,
    secondary: Schema.NonEmptyString,
    muted: Schema.NonEmptyString,
    accent: Schema.NonEmptyString,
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
 * Darklit v2 high-contrast terminal palette aligned with OpenAgents design discipline.
 */
export const DARKLIT_PSIONIC_THEME: PsionicThemeTokens = Schema.decodeSync(PsionicThemeTokens)({
  surface: {
    ground: "#000000",
    panel: "#0b0b0d",
    input: "#111114",
    inputFocused: "#141418"
  },
  border: {
    subtle: "#2c2c34",
    focused: "#e4e4ec"
  },
  text: {
    primary: "#f4f4f6",
    secondary: "#b8b8c4",
    muted: "#747482",
    accent: "#60a5fa",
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
      "markup.raw": { fg: theme.syntax.code, bg: theme.surface.panel },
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
