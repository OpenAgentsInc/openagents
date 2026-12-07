import { control, defineStories } from "./library/story.ts"
import { Card, Surface } from "./Surface.ts"

export default defineStories({
  group: "Primitives",
  title: "Card",
  covers: ["Surface"],
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    elevation: control.select(["surface", "secondary", "elevated"], "surface"),
    text: control.text("Login redirect")
  },
  render: (h, args) =>
    Card(h, { elevation: args.elevation }).children(
      h.div.attrs({ style: "padding: 16px; min-width: 200px" }).children(args.text)
    ),
  stories: {
    Default: {},
    Elevations: { matrix: { elevation: "*" } },
    Surface: {
      render: (h, args) =>
        Surface(h, { elevation: args.elevation === "elevated" ? "elevated" : args.elevation }).children(
          h.div.attrs({ style: "padding: 16px; min-width: 200px" }).children(args.text)
        )
    }
  },
  budget: { words: 4 }
})
