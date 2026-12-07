import { HintTiles, HintTriad } from "./HintTriad.ts"
import { control, defineStories } from "./library/story.ts"

const items = [
  { id: "projects", icon: "layers", name: "Projects", sentence: "Group threads that share a repo." },
  { id: "files", icon: "folder", name: "Files", sentence: "Browse what the agent changed." },
  { id: "terminal", icon: "terminal", name: "Terminal", sentence: "Run a command in the workspace." }
] as const

export default defineStories({
  group: "Primitives",
  title: "HintTriad",
  covers: ["HintTiles"],
  spec: "COMPONENT-LIBRARY.md#45-hinttriad",
  status: "stable",
  tokens: ["--oa-ink-primary", "--oa-ink-muted", "--oa-tile", "--text-micro", "--oa-dur-fast"],
  args: {
    open: control.boolean(true),
    name: control.text("Projects"),
    sentence: control.text("Group threads that share a repo.")
  },
  render: (h, args, ctx) =>
    HintTriad(h, {
      id: `${ctx.key}-hint`,
      icon: "layers",
      name: args.name,
      sentence: args.sentence,
      open: args.open,
      testId: "hint"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("hint")).toHaveAttribute("role", "tooltip")
    },
    Closed: {
      args: { open: false },
      play: ({ play, Locator }) => play.expect(Locator.testId("hint")).toHaveAttribute("data-open", "false")
    },
    Longest: {
      args: { name: "Connected accounts", sentence: "Link the services your agents may read from and write to today." }
    },
    Tiles: {
      // Three hints are in the page. One shows at a time.
      budget: { words: 21 },
      render: (h, _args, ctx) =>
        HintTiles(h, {
          key: `${ctx.key}-tiles`,
          props: { label: "Views", items, activeId: "files", activeAs: "current", testId: "tiles" },
          onEmit: { Selected: ({ id }) => ctx.action("Selected", id) }
        }),
      play: ({ play, Locator }) =>
        play.focus(Locator.testId("tiles-tile-projects"))
    },
    Beside: {
      budget: { words: 21 },
      render: (h, _args, ctx) =>
        HintTiles(h, {
          key: `${ctx.key}-tiles`,
          props: { label: "Views", items, placement: "beside", testId: "tiles" },
          onEmit: { Selected: ({ id }) => ctx.action("Selected", id) }
        })
    },
    Matrix: { matrix: { open: "*" } }
  },
  budget: { words: 14 }
})
