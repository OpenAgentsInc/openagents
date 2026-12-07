import { Icon, IconName } from "../../Icon.ts"
import { control, defineStories } from "../story.ts"

/** Icons: every glyph in the kit, at 14, 16 or 20 px. */
export default defineStories({
  group: "Foundations",
  title: "Icons",
  spec: "DESIGN-BIBLE.md#34-icons",
  status: "stable",
  layout: "fill",
  args: {
    size: control.select([14, 16, 20], 16)
  },
  render: (h, args) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-icons" }).children(
      h.ul.class("oa-lib-icon-grid").children(
        IconName.literals.map((name) =>
          h.li.key(name).class("oa-lib-icon-cell").children(
            Icon(h, { name, size: args.size }),
            h.span(name)
          )
        )
      )
    ),
  stories: { Default: {}, Small: { args: { size: 14 } }, Large: { args: { size: 20 } } }
})
