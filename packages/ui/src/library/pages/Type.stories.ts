import { defineStories } from "../story.ts"
import { typeTokens } from "../tokens.ts"

/** Type: the seven steps, the two-tone pair, tabular numbers and the mono boundary. */
export default defineStories({
  group: "Foundations",
  title: "Type",
  spec: "DESIGN-BIBLE.md#32-type",
  status: "stable",
  layout: "fill",
  render: (h) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-type" }).children(
      h.section.class("oa-lib-section").children(
        h.h3("Steps"),
        h.ul.class("oa-lib-rows").children(
          typeTokens.map((step) =>
            h.li.key(step.name).class("oa-lib-row").children(
              step.step === "Code"
                ? h.code
                  .attrs({
                    style: `flex: 1; font-size: var(${step.name}, ${step.size}px); line-height: ${step.line}px`
                  })
                  .children("const ring = idle")
                : h.p
                  .class("oa-lib-sample")
                  .attrs({
                    style:
                      `flex: 1; font-size: var(${step.name}, ${step.size}px); line-height: ${step.line}px; font-weight: ${step.weight}`
                  })
                  .children(step.step),
              h.p.class("oa-lib-pair").attrs({ style: "flex: none" }).children(
                h.span(step.role),
                h.span(`${step.size} / ${step.line}`)
              )
            )
          )
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Two tones"),
        h.p.class("oa-lib-pair").attrs({ style: "font-size: var(--text-body, 14px); line-height: 22px" }).children(
          h.span("Credits"),
          h.span("$48.72")
        ),
        h.p.class("oa-lib-pair").attrs({ style: "font-size: var(--text-body, 14px); line-height: 22px" }).children(
          h.span("Model"),
          h.span("Opus")
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Numbers"),
        h.ul.class("oa-lib-rows").children(
          ["$1,111.11", "$48.72", "$900.00"].map((amount) =>
            h.li.key(amount).class("oa-lib-row").attrs({ style: "min-height: 32px" }).children(
              h.span
                .attrs({ style: "flex: 1; text-align: right; font-variant-numeric: tabular-nums" })
                .children(amount)
            )
          )
        )
      )
    ),
  stories: { Default: {} }
})
