import { control, defineStories } from "./library/story.ts"
import { OverflowMenu } from "./OverflowMenu.ts"
import { ShellHeader } from "./ShellHeader.ts"

export default defineStories({
  group: "Patterns",
  title: "ShellHeader",
  spec: "DESIGN-SYSTEM.md#53-active-thread--execution-rail-oa-devicepng-right",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-surface-2",
    "--oa-hairline-strong",
    "--oa-radius-control",
    "--text-heading",
    "--oa-dur-fast"
  ],
  args: {
    title: control.text("Fix login"),
    leading: control.select(["expand", "mark", "none"], "expand"),
    ring: control.select(["none", "working", "waiting"], "none"),
    focus: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: ctx.viewport === 390 ? "390px" : "720px" }).children(
      ShellHeader(h, {
        title: args.title,
        leading: args.leading,
        onLeading: ctx.action("Leading", args.leading),
        leadingTestId: "header-leading",
        titleTestId: "header-title",
        ring: args.ring === "working"
          ? { state: "working" }
          : args.ring === "waiting"
          ? { state: "semantic", tone: "warn" }
          : undefined,
        focus: args.focus,
        testId: "header",
        menu: OverflowMenu(h, {
          key: `${ctx.key}-menu`,
          props: {
            label: "Thread actions",
            testId: "header-menu",
            items: [
              { value: "voice", label: "Voice", icon: "audio-lines" },
              { value: "jobs", label: "Jobs", icon: "terminal", detail: "2" },
              { value: "subagents", label: "Subagents", icon: "bot", detail: "1" },
              { value: "rename", label: "Rename", icon: "pencil" },
              { value: "copy", label: "Copy", icon: "copy" }
            ]
          },
          onEmit: { Picked: ({ value }) => ctx.action("Picked", value) }
        })
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("header-title")).toHaveText("Fix login")
    },
    SidebarOpen: { args: { leading: "none" } },
    Working: { args: { ring: "working" } },
    Phone: { args: { leading: "mark" } },
    Focus: {
      args: { leading: "mark", focus: true },
      play: ({ play, Locator }) => play.expect(Locator.testId("header-menu")).toBeAbsent()
    },
    Matrix: { matrix: { leading: "*", focus: "*" } }
  },
  // A two-word title, five one-word menu items and two counts.
  budget: { words: 9 }
})
