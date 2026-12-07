import { CircularProgress, LoadingDots, LoadingIndicator } from "./Indicator.ts"
import { control, defineStories } from "./library/story.ts"

/** Deprecated. `RingGlyph` shows work: a `working` ring, or nested rings for phases. */
export default defineStories({
  group: "Primitives",
  title: "LoadingIndicator",
  covers: ["LoadingDots", "CircularProgress"],
  spec: "COMPONENT-LIBRARY.md#41-ringglyph",
  status: "deprecated",
  args: {
    size: control.select([14, 16, 20], 16),
    progress: control.number(64, { min: 0, max: 100, step: 1 })
  },
  render: (h, args) => LoadingIndicator(h, { size: args.size }),
  stories: {
    Default: {},
    Dots: { render: (h) => LoadingDots(h) },
    Progress: { render: (h, args) => CircularProgress(h, { progress: args.progress, size: args.size }) }
  },
  budget: { words: 0 }
})
