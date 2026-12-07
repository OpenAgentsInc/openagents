import { defineStories } from "../story.ts"
import { screenBudgets, slotBudgets } from "./copyBudgets.ts"

/** Copy: the word budget of each slot with a bad and a good example, then the screen budgets. */
export default defineStories({
  group: "Foundations",
  title: "Copy",
  spec: "DESIGN-BIBLE.md#42-budgets",
  status: "stable",
  layout: "fill",
  render: (h) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-copy" }).children(
      h.section.class("oa-lib-section").children(
        h.h3("Slots"),
        h.div.children(
          slotBudgets.map((entry) =>
            h.div.key(entry.slot).class("oa-lib-budget-pair").children(
              h.span(entry.slot),
              h.span(entry.bad),
              h.span(entry.good),
              h.span(String(entry.words))
            )
          )
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Screens"),
        h.ul.class("oa-lib-rows").children(
          screenBudgets.map((entry) =>
            h.li.key(entry.screen).class("oa-lib-row").attrs({ style: "min-height: 36px" }).children(
              h.p.class("oa-lib-pair").children(
                h.span(entry.screen),
                h.span(entry.words === null ? "Content" : String(entry.words))
              )
            )
          )
        )
      )
    ),
  stories: { Default: {} }
})
