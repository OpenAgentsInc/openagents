import { Kbd } from "./Kbd.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Kbd",
  spec: "COMPONENT-LIBRARY.md#32-primitives",
  status: "draft",
  tokens: ["--oa-surface-2", "--oa-hairline", "--oa-ink-body"],
  args: {
    keys: control.select(["K", "Enter", "Esc", "Shift"], "K")
  },
  render: (h, args) => Kbd(h, args.keys),
  stories: {
    Default: {},
    Keys: { matrix: { keys: "*" } }
  },
  budget: { words: 1 }
})
