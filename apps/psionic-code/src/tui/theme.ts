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
    inlineCode: Schema.NonEmptyString,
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
    link: Schema.NonEmptyString,
    fn: Schema.NonEmptyString,
    type: Schema.NonEmptyString,
    number: Schema.NonEmptyString,
    property: Schema.NonEmptyString,
    operator: Schema.NonEmptyString,
    punctuation: Schema.NonEmptyString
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
    code: "#0e0e13",
    inlineCode: "#181820",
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
    link: "#60a5fa",
    fn: "#c4b5fd",
    type: "#67e8f9",
    number: "#fcd34d",
    property: "#cbd5e1",
    operator: "#94a3b8",
    punctuation: "#7a7a88"
  }
})

export function createPsionicSyntaxStyle(
  owner: NativeResourceOwner,
  theme: PsionicThemeTokens = DARKLIT_PSIONIC_THEME
): SyntaxStyle {
  return SyntaxStyle.fromStyles(
    {
      default: { fg: theme.text.primary },
      // Markdown scopes
      "markup.heading": { fg: theme.syntax.heading, bold: true },
      "markup.heading.1": { fg: theme.syntax.heading, bold: true },
      "markup.heading.2": { fg: theme.syntax.heading, bold: true },
      "markup.heading.3": { fg: theme.syntax.keyword, bold: true },
      "markup.heading.4": { fg: theme.text.primary, bold: true },
      "markup.heading.5": { fg: theme.text.secondary, bold: true },
      "markup.heading.6": { fg: theme.text.secondary, bold: true },
      "markup.strong": { fg: theme.syntax.heading, bold: true },
      "markup.italic": { fg: theme.text.secondary, italic: true },
      "markup.strikethrough": { fg: theme.text.muted, dim: true },
      "markup.raw": { fg: theme.syntax.code, bg: theme.surface.inlineCode },
      "markup.raw.inline": { fg: theme.syntax.code, bg: theme.surface.inlineCode },
      "markup.raw.block": { fg: theme.syntax.code, bg: theme.surface.code },
      "markup.link": { fg: theme.syntax.link, underline: true },
      "markup.link.label": { fg: theme.syntax.link, underline: true },
      "markup.link.url": { fg: theme.text.muted },
      "string.special.url": { fg: theme.syntax.link, underline: true },
      "markup.list": { fg: theme.text.accent },
      "markup.list.checked": { fg: theme.feedback.success },
      "markup.list.unchecked": { fg: theme.text.muted },
      "markup.quote": { fg: theme.text.secondary, italic: true },
      conceal: { fg: theme.border.subtle },

      // Tree-sitter code scopes
      keyword: { fg: theme.syntax.keyword, bold: true },
      "keyword.function": { fg: theme.syntax.keyword, bold: true },
      "keyword.return": { fg: theme.syntax.keyword, bold: true },
      "keyword.operator": { fg: theme.syntax.keyword },
      "keyword.import": { fg: theme.syntax.keyword },
      "keyword.control": { fg: theme.syntax.keyword, bold: true },
      string: { fg: theme.syntax.string },
      "string.escape": { fg: theme.syntax.number },
      "string.special": { fg: theme.syntax.type },
      comment: { fg: theme.syntax.comment, italic: true },
      number: { fg: theme.syntax.number },
      float: { fg: theme.syntax.number },
      boolean: { fg: theme.syntax.number, bold: true },
      constant: { fg: theme.syntax.number },
      "constant.builtin": { fg: theme.syntax.number },
      function: { fg: theme.syntax.fn },
      "function.call": { fg: theme.syntax.fn },
      "function.method": { fg: theme.syntax.fn },
      "function.builtin": { fg: theme.syntax.fn },
      type: { fg: theme.syntax.type },
      "type.builtin": { fg: theme.syntax.type },
      variable: { fg: theme.syntax.code },
      "variable.parameter": { fg: theme.text.primary },
      "variable.member": { fg: theme.syntax.property },
      property: { fg: theme.syntax.property },
      operator: { fg: theme.syntax.operator },
      punctuation: { fg: theme.syntax.punctuation },
      "punctuation.bracket": { fg: theme.syntax.punctuation },
      "punctuation.delimiter": { fg: theme.syntax.punctuation },
      tag: { fg: theme.syntax.keyword },
      attribute: { fg: theme.syntax.type },
      module: { fg: theme.syntax.type },
      "diff.plus": { fg: theme.feedback.success },
      "diff.minus": { fg: theme.feedback.error }
    },
    owner
  )
}
