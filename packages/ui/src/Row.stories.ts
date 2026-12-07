import { control, defineStories } from "./library/story.ts"
import { Row, RowList } from "./Row.ts"

export default defineStories({
  group: "Primitives",
  title: "Row",
  covers: ["RowList"],
  spec: "COMPONENT-LIBRARY.md#43-row",
  status: "stable",
  tokens: [
    "--oa-ink-body",
    "--oa-ink-primary",
    "--oa-ink-faint",
    "--oa-surface-1",
    "--oa-hairline-subtle",
    "--oa-hairline-strong",
    "--oa-radius-control",
    "--oa-dur-fast"
  ],
  args: {
    label: control.text("Fix login"),
    size: control.select(["nav", "settings"], "nav"),
    ring: control.select(["none", "idle", "working", "active", "semantic"], "idle"),
    selected: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "260px" }).children(
      RowList(h, {
        label: "Threads",
        dividers: false,
        children: [
          Row(h, {
            label: args.label,
            size: args.size,
            ring: args.ring === "none" ? undefined : { state: args.ring },
            selected: args.selected,
            disabled: args.disabled,
            onSelect: ctx.action("Selected", args.label),
            testId: "row"
          })
        ]
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("row")).toHaveAttribute("data-size", "nav")
    },
    Working: { args: { ring: "working" } },
    Selected: {
      args: { selected: true, ring: "active" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("row")).toHaveAttribute("data-selected", "true")
    },
    Disabled: { args: { disabled: true } },
    Setting: {
      budget: { words: 6 },
      render: (h, args, ctx) =>
        h.div.style({ width: "360px" }).children(
          RowList(h, {
            label: "Accounts",
            children: [
              Row(h, {
                pair: { primary: "GitHub", muted: "@atlantispleb" },
                size: "settings",
                disabled: args.disabled,
                describedBy: `${ctx.key}-hint`,
                control: h.button
                  .class("oa-advanced-trigger")
                  .attr("type", "button")
                  .on("click", ctx.action("Disconnected"))
                  .children("Disconnect")
              }),
              Row(h, {
                pair: { primary: "Slack", muted: "openagents" },
                size: "settings",
                control: h.button
                  .class("oa-advanced-trigger")
                  .attr("type", "button")
                  .on("click", ctx.action("Disconnected"))
                  .children("Disconnect")
              })
            ]
          })
        )
    },
    Navigation: {
      budget: { words: 6 },
      render: (h, _args, ctx) =>
        h.div.style({ width: "260px" }).children(
          RowList(h, {
            label: "Threads",
            dividers: false,
            children: [
              Row(h, { label: "Fix login", ring: { state: "working" }, onSelect: ctx.action("Selected", "a") }),
              Row(h, {
                label: "Ship docs",
                ring: { state: "active" },
                selected: true,
                onSelect: ctx.action("Selected", "b")
              }),
              Row(h, { label: "Rename tokens", ring: {}, onSelect: ctx.action("Selected", "c") })
            ]
          })
        )
    },
    Title: {
      budget: { words: 7 },
      render: (h, _args, ctx) =>
        h.div.style({ width: "260px" }).children(
          Row(h, {
            title: "Fix the login redirect on mobile Safari",
            ring: {},
            onSelect: ctx.action("Selected", "a")
          })
        )
    },
    Link: {
      render: (h, args) =>
        h.div.style({ width: "260px" }).children(
          Row(h, { label: args.label, icon: "layers", href: "#projects", selected: args.selected })
        )
    },
    Matrix: { matrix: { size: "*", selected: "*", disabled: "*" } }
  },
  budget: { words: 4 }
})
