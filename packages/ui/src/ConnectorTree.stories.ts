import { Effect } from "effect"
import { ConnectorTree, defineConnectorTree } from "./ConnectorTree.ts"
import { control, defineStories } from "./library/story.ts"

const nodes = defineConnectorTree([
  {
    id: "threads",
    label: "Threads",
    icon: "message-square",
    children: [
      { id: "fix-login", label: "Fix login" },
      { id: "ship-docs", label: "Ship docs" }
    ]
  },
  {
    id: "projects",
    label: "Projects",
    icon: "layers",
    children: [
      {
        id: "openagents",
        label: "OpenAgents",
        children: [{ id: "oa-issues", label: "Issues" }, { id: "oa-files", label: "Files" }]
      },
      { id: "website", label: "Website" }
    ]
  },
  { id: "agents", label: "Agents", icon: "bot" },
  {
    id: "settings",
    label: "Settings",
    icon: "sliders",
    children: [{ id: "credits", label: "Credits" }, { id: "profile", label: "Profile" }]
  }
])

export default defineStories({
  group: "Patterns",
  title: "ConnectorTree",
  spec: "COMPONENT-LIBRARY.md#420-connectortree",
  status: "stable",
  tokens: [
    "--oa-tree-row",
    "--oa-tree-indent",
    "--oa-tree-elbow",
    "--oa-tree-line",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-primary",
    "--oa-dur-base",
    "--oa-fade"
  ],
  args: {
    density: control.select(["tree", "rail", "tiles"], "tree"),
    current: control.select(["none", "fix-login", "oa-files", "agents"], "none")
  },
  render: (h, args, ctx) =>
    h.div.style({ width: args.density === "tree" ? "220px" : "360px" }).children(
      ConnectorTree(h, {
        key: `${ctx.key}-tree-${args.density}-${args.current}`,
        props: {
          label: "Navigation",
          nodes,
          density: args.density,
          currentId: args.current === "none" ? undefined : args.current,
          testId: "nav"
        },
        onEmit: { Selected: ({ id }) => ctx.action("Selected", id) }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("nav")).toHaveAttribute("role", "tree")
    },
    OpensOneBranch: {
      budget: { words: 9 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("nav-row-threads"))
          yield* play.expect(Locator.testId("nav-item-threads")).toHaveAttribute("aria-expanded", "true")
          yield* play.click(Locator.testId("nav-row-settings"))
          yield* play.expect(Locator.testId("nav-item-settings")).toHaveAttribute("aria-expanded", "true")
          yield* play.expect(Locator.testId("nav-item-threads")).toHaveAttribute("aria-expanded", "false")
        })
    },
    Keyboard: {
      budget: { words: 9 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.focus(Locator.testId("nav"))
          yield* play.keydown(Locator.testId("nav"), "ArrowRight")
          yield* play.keydown(Locator.testId("nav"), "ArrowDown")
          yield* play.expect(Locator.testId("nav")).toHaveAttribute("aria-activedescendant", "nav-item-fix-login")
        })
    },
    Current: { args: { current: "fix-login" }, budget: { words: 8 } },
    ThreeLevels: { args: { current: "oa-files" }, budget: { words: 10 } },
    Rail: { args: { density: "rail", current: "agents" } },
    Tiles: { args: { density: "tiles", current: "agents" }, budget: { words: 0 } },
    Matrix: { matrix: { density: "*" } }
  },
  budget: { words: 4 }
})
