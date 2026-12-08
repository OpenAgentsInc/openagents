import { ConnectorTree, defineConnectorTree } from "./ConnectorTree.ts"
import { control, defineStories } from "./library/story.ts"
import { NavTree } from "./NavTree.ts"

const nodes = defineConnectorTree([
  {
    id: "threads",
    label: "Threads",
    icon: "message-square",
    children: [
      { id: "fix-login", label: "Fix login" },
      { id: "ship-docs", label: "Ship docs" },
      { id: "all-threads", label: "More" }
    ]
  },
  { id: "projects", label: "Projects", icon: "layers", children: [{ id: "website", label: "Website" }] },
  {
    id: "agents",
    label: "Agents",
    icon: "bot",
    children: [{ id: "teams", label: "Teams" }, { id: "environments", label: "Environments" }]
  },
  {
    id: "settings",
    label: "Settings",
    icon: "sliders",
    children: [{ id: "profile", label: "Profile" }, { id: "credits", label: "Credits" }]
  }
])

export default defineStories({
  group: "Patterns",
  title: "NavTree",
  spec: "DESIGN-SYSTEM.md#57-connector-tree-navigation",
  status: "stable",
  tokens: ["--oa-dim", "--oa-void", "--oa-ink-primary", "--oa-surface-2", "--oa-dur-base", "--oa-ease"],
  args: {
    open: control.boolean(true),
    current: control.select(["none", "fix-login", "teams", "credits"], "fix-login")
  },
  render: (h, args, ctx) =>
    h.div.style({ position: "relative", height: "420px", transform: "translateZ(0)" }).children(
      h.p.class(args.open ? "oa-dimmed" : "").attr("data-words", "skip").children("Content behind the tree"),
      NavTree(h, {
        open: args.open,
        onClose: ctx.set("open", false),
        testId: "story-nav",
        tree: ConnectorTree(h, {
          key: `${ctx.key}-tree-${args.current}`,
          props: {
            label: "Navigation",
            nodes: [...nodes],
            testId: "story-nav-tree",
            ...(args.current === "none" ? {} : { currentId: args.current })
          },
          onEmit: { Selected: ({ id }) => ctx.action("Selected", id) }
        })
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-nav")).toHaveAttribute("aria-modal", "true")
    },
    Closed: {
      args: { open: false },
      play: ({ play, Locator }) => play.expect(Locator.testId("story-nav")).toBeAbsent()
    },
    Matrix: { matrix: { current: "*" } }
  },
  // Four roots and the three children of the open branch.
  budget: { words: 9 }
})
