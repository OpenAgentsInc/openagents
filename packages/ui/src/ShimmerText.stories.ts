import { control, defineStories } from "./library/story.ts"
import { ShimmerText } from "./ShimmerText.ts"

/** Deprecated. The Ring shows work, and nothing shimmers. */
export default defineStories({
  group: "Primitives",
  title: "ShimmerText",
  spec: "DESIGN-BIBLE.md#33-space-shape-motion",
  status: "deprecated",
  args: {
    idle: control.boolean(false),
    text: control.text("Reading files")
  },
  render: (h, args) => ShimmerText(h, { idle: args.idle, children: args.text }),
  stories: {
    Default: {},
    Idle: { args: { idle: true } }
  },
  budget: { words: 2 }
})
