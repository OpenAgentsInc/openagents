import { Badge } from "./Badge.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Badge",
  spec: "COMPONENT-LIBRARY.md#49-badge",
  status: "draft",
  tokens: ["--oa-ink-body", "--oa-hairline", "--oa-radius-control"],
  args: {
    label: control.text("Beta"),
    variant: control.select(["outline", "soft", "solid"], "outline"),
    color: control.select(["secondary", "success", "warning", "danger", "info", "discovery"], "secondary"),
    size: control.select(["sm", "md", "lg"], "sm"),
    pill: control.boolean(false)
  },
  render: (h, args) =>
    Badge(h, {
      color: args.color,
      variant: args.variant,
      size: args.size,
      pill: args.pill,
      children: args.label
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.text("Beta")).toExist()
    },
    Count: { args: { label: "12" } },
    Matrix: { matrix: { variant: "*", size: "*" } },
    Colours: { matrix: { color: "*", variant: "*" } }
  },
  budget: { words: 2 }
})
