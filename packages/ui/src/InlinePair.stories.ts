import { InlinePair } from "./InlinePair.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "InlinePair",
  spec: "COMPONENT-LIBRARY.md#42-inlinepair",
  status: "stable",
  tokens: ["--oa-ink-primary", "--oa-ink-muted", "--oa-ink-faint", "--text-ui", "--text-body"],
  args: {
    primary: control.text("Local models"),
    muted: control.text("run on your GPU"),
    separator: control.text(""),
    size: control.select(["ui", "body"], "ui")
  },
  render: (h, args) =>
    InlinePair(h, {
      primary: args.primary,
      muted: args.muted === "" ? undefined : args.muted,
      separator: args.separator === "" ? undefined : args.separator,
      size: args.size
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.text("Local models")).toExist()
    },
    Statement: { args: { size: "body", primary: "Cloud", muted: "pay as you go" } },
    Separator: { args: { primary: "GitHub", muted: "@atlantispleb", separator: "·" } },
    Amount: { args: { primary: "Credits", muted: "$48.72" } },
    PrimaryOnly: { args: { muted: "" } },
    Truncated: {
      render: (h, args) =>
        h.div.style({ width: "160px" }).children(
          InlinePair(h, { primary: args.primary, muted: "run on your GPU at $0", size: args.size })
        )
    },
    Matrix: { matrix: { size: "*" } }
  },
  budget: { words: 9 }
})
