import { control, defineStories } from "./library/story.ts"
import { PanelHeader } from "./PanelHeader.ts"

export default defineStories({
  group: "Primitives",
  title: "PanelHeader",
  spec: "COMPONENT-LIBRARY.md#425-viewdock-and-panelheader",
  status: "stable",
  tokens: ["--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted", "--oa-hairline-strong", "--text-heading"],
  args: {
    title: control.text("Changes"),
    icon: control.select(["git-diff", "folder", "terminal", "layers"], "git-diff"),
    closable: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "320px" }).children(
      PanelHeader(h, {
        icon: args.icon,
        title: args.title,
        onClose: args.closable ? ctx.action("Closed") : undefined,
        testId: "panel-header"
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Close")).toExist()
    },
    Closes: {
      play: ({ play, Locator }) => play.click(Locator.attr("aria-label", "Close"))
    },
    Fixed: { args: { closable: false } },
    Thread: {
      render: (h, _args, ctx) =>
        h.div.style({ width: "320px" }).children(
          PanelHeader(h, { ring: { state: "working" }, title: "Thread", onClose: ctx.action("Closed") })
        )
    },
    Matrix: { matrix: { icon: "*", closable: "*" } }
  },
  budget: { words: 1 }
})
