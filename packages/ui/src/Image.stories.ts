import { Image } from "./Image.ts"
import { control, defineStories } from "./library/story.ts"

// A neutral 16:9 frame, so the story needs no network.
const frame =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 9'%3E%3Crect width='16' height='9' fill='gray'/%3E%3C/svg%3E"

export default defineStories({
  group: "Primitives",
  title: "Image",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-radius-card", "--oa-hairline"],
  args: {
    width: control.select([160, 320, 480], 320)
  },
  render: (h, args) =>
    Image(h, { src: frame, alt: "Preview", width: args.width, height: (args.width * 9) / 16 }),
  stories: {
    Default: {},
    Widths: { matrix: { width: "*" } }
  },
  budget: { words: 0 }
})
