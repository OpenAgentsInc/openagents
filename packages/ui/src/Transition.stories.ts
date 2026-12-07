import { control, defineStories } from "./library/story.ts"
import { TransitionBox, TransitionGroup } from "./Transition.ts"

export default defineStories({
  group: "Primitives",
  title: "TransitionBox",
  covers: ["TransitionGroup"],
  spec: "DESIGN-BIBLE.md#33-space-shape-motion",
  status: "draft",
  tokens: ["--oa-ease", "--oa-dur-fast", "--oa-dur-base"],
  args: {
    state: control.select(["entering", "entered", "exiting"], "entered"),
    durationMs: control.select([140, 220], 220)
  },
  render: (h, args) =>
    TransitionGroup(h, {
      children: TransitionBox(h, {
        state: args.state,
        durationMs: args.durationMs,
        children: h.div.attrs({ style: "padding: 16px" }).children("Login redirect")
      })
    }),
  stories: {
    Default: {},
    States: { matrix: { state: "*", durationMs: "*" } }
  },
  budget: { words: 2 }
})
