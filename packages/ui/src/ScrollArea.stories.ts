import { control, defineStories } from "./library/story.ts"
import { ScrollArea } from "./ScrollArea.ts"

const threads = [
  "Login redirect",
  "Billing page",
  "Search index",
  "Dark launch",
  "Push tokens",
  "Mark geometry",
  "Voice latency",
  "Diff view",
  "Team invites",
  "Usage chart",
  "Sandbox image",
  "Route guard"
]

export default defineStories({
  group: "Primitives",
  title: "ScrollArea",
  spec: "DESIGN-BIBLE.md#33-space-shape-motion",
  status: "draft",
  tokens: ["--oa-hairline-subtle", "--oa-ink-body"],
  args: {
    fadeEdges: control.boolean(true),
    orientation: control.select(["vertical", "horizontal", "both"], "vertical")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 220px; height: 180px; display: flex" }).children(
      ScrollArea(h, {
        key: ctx.key,
        orientation: args.orientation,
        fadeEdges: args.fadeEdges,
        testId: "story-scroll",
        children: h.ul.attrs({ style: "margin: 0; padding: 0; list-style: none" }).children(
          threads.map((thread) =>
            h.li.key(thread).attrs({ style: "height: 32px; display: flex; align-items: center" }).children(thread)
          )
        )
      })
    ),
  stories: {
    Default: {},
    Hard: { args: { fadeEdges: false } }
  }
  // No budget: the rows are a person's thread titles.
})
