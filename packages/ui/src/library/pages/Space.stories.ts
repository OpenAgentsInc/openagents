import { defineStories } from "../story.ts"
import { radiusTokens, spaceSteps } from "../tokens.ts"

/** Space and radius: the 4 px grid and the five radii. */
export default defineStories({
  group: "Foundations",
  title: "Space and radius",
  spec: "DESIGN-BIBLE.md#33-space-shape-motion",
  status: "stable",
  layout: "fill",
  render: (h, _args, ctx) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-space" }).children(
      h.section.class("oa-lib-section").children(
        h.h3("Grid"),
        h.ul.class("oa-lib-rows").children(
          spaceSteps.map((step) =>
            h.li.key(String(step)).class("oa-lib-row").attrs({ style: "min-height: 32px" }).children(
              h.span
                .attrs({ style: "flex: none; width: 32px; font-variant-numeric: tabular-nums" })
                .children(String(step)),
              h.span.class("oa-lib-bar-sample").attrs({ "aria-hidden": "true", style: `width: ${step}px` })
            )
          )
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Radius"),
        h.ul.class("oa-lib-rows").children(
          radiusTokens.map((radius) =>
            h.li.key(radius.name).class("oa-lib-row").attrs({ style: "min-height: 56px" }).children(
              h.span.class("oa-lib-radius-sample").attrs({
                "aria-hidden": "true",
                style: radius.name.startsWith("--")
                  ? `border-radius: var(${radius.name}, ${radius.px}px)`
                  : `border-radius: ${radius.px}px`
              }),
              h.p.class("oa-lib-pair").children(
                h.span(radius.role),
                radius.name.startsWith("--") ? h.code(radius.name) : h.span(radius.name)
              ),
              h.code(ctx.tokens[radius.name] ?? `${radius.px}px`)
            )
          )
        )
      )
    ),
  stories: { Default: {} }
})
