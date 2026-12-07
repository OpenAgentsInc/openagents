import { control, defineStories } from "../library/story.ts"
import { MruThreadSwitcher } from "./MruThreadSwitcher.ts"

const threads = [
  { id: "t1", title: "Login redirect", active: true, shortcutSlot: 1 },
  { id: "t2", title: "Billing webhook", shortcutSlot: 2 },
  { id: "t3", title: "Flaky test", pinned: true, shortcutSlot: 3 }
]

/** The recent-thread switcher: a panel header and one ring and title per thread. */
export default defineStories({
  group: "Screens",
  title: "MruThreadSwitcher",
  spec: "DESIGN-SYSTEM.md#59-thread-views-and-the-view-dock",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-faint"],
  args: {
    open: control.boolean(true),
    count: control.select([0, 3], 3),
    highlightedIndex: control.number(1, { min: 0, max: 2, step: 1 })
  },
  render: (h, args, ctx) =>
    MruThreadSwitcher(h, {
      key: ctx.key,
      props: {
        open: args.open,
        items: threads.slice(0, args.count),
        highlightedIndex: args.highlightedIndex
      },
      onEmit: {
        CommittedThread: ({ id }) => ctx.action("Committed", id),
        HighlightedIndex: ({ index }) => ctx.set("highlightedIndex", index),
        Cancelled: () => ctx.set("open", false)
      }
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("mru-thread-item-t1")).toHaveText("Login redirect⌘1")
    },
    Empty: { args: { count: 0 } },
    Closed: { args: { open: false } }
  },
  // One header word, three thread titles of two words, three shortcuts.
  budget: { words: 10 }
})
