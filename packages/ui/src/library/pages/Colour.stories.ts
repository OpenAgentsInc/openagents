import type { StoryH } from "../story.ts"
import { defineStories } from "../story.ts"
import { hairlineTokens, inkTokens, semanticTokens, surfaceTokens, type TokenEntry } from "../tokens.ts"
import { contrastRatio, formatRatio } from "./contrast.ts"

type Shape = "block" | "line" | "ring"

const rows = (
  h: StoryH,
  entries: ReadonlyArray<TokenEntry>,
  shape: Shape,
  tokens: Readonly<Record<string, string>>,
  against?: string | undefined
) =>
  h.ul.class("oa-lib-rows").children(
    entries.map((entry) => {
      const value = tokens[entry.name]
      const ratio = against !== undefined && value !== undefined
        ? formatRatio(contrastRatio(value, tokens[against] ?? ""))
        : ""
      return h.li.key(entry.name).class("oa-lib-row").children(
        h.span
          .class("oa-lib-swatch")
          .attrs({
            "aria-hidden": "true",
            "data-shape": shape === "block" ? undefined : shape,
            style: `--swatch: var(${entry.name})`
          }),
        h.p.class("oa-lib-pair").children(h.span(entry.role), h.code(entry.name)),
        ratio !== "" ? h.span.attrs({ style: "font-variant-numeric: tabular-nums" }).children(ratio) : null,
        value !== undefined ? h.code(value) : null
      )
    })
  )

/** Colour: the surface ladder, hairlines, the ink ladder, semantic hues and contrast on the void. */
export default defineStories({
  group: "Foundations",
  title: "Colour",
  spec: "DESIGN-BIBLE.md#31-colour",
  status: "stable",
  layout: "fill",
  render: (h, _args, ctx) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-colour" }).children(
      h.section.class("oa-lib-section").children(h.h3("Surface"), rows(h, surfaceTokens, "block", ctx.tokens)),
      h.section.class("oa-lib-section").children(h.h3("Hairline"), rows(h, hairlineTokens, "line", ctx.tokens)),
      h.section.class("oa-lib-section").children(
        h.h3("Ink"),
        rows(h, inkTokens, "block", ctx.tokens, "--oa-void")
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Semantic"),
        rows(h, semanticTokens, "ring", ctx.tokens, "--oa-void")
      )
    ),
  stories: { Default: {} }
})
