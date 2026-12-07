import { control, defineStories } from "./library/story.ts"
import { TextLink } from "./TextLink.ts"

export default defineStories({
  group: "Primitives",
  title: "TextLink",
  spec: "DESIGN-BIBLE.md#31-colour",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-hairline-strong"],
  args: {
    label: control.text("Pricing"),
    color: control.select(["primary", "secondary"], "primary"),
    underline: control.boolean(true)
  },
  render: (h, args) =>
    TextLink(h, { href: "/library", color: args.color, underline: args.underline, children: args.label }),
  stories: {
    Default: {},
    Matrix: { matrix: { color: "*", underline: "*" } }
  },
  budget: { words: 3 }
})
