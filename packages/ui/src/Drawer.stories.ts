import { Button } from "./Button.ts"
import { Drawer, DrawerProvider } from "./Drawer.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Drawer",
  covers: ["DrawerProvider"],
  spec: "COMPONENT-LIBRARY.md#413-dialog-drawer-sheet",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card", "--oa-dur-base"],
  args: {
    open: control.boolean(false),
    direction: control.select(["down", "right", "left", "up"], "down"),
    title: control.text("Session info")
  },
  render: (h, args, ctx) =>
    DrawerProvider(h, {
      key: `${ctx.key}/provider`,
      props: {},
      view: () =>
        h.div.children(
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            onClick: ctx.set("open", true),
            attrs: { "data-testid": "story-drawer-open" },
            children: "Open sheet"
          }),
          Drawer(h, {
            key: `${ctx.key}/drawer`,
            open: args.open,
            onClose: ctx.set("open", false),
            title: args.title,
            swipeDirection: args.direction,
            testId: "story-drawer",
            children: h.div
              .attrs({ style: "display: flex; flex-direction: column; gap: 12px; padding: 16px" })
              .children(
                h.span("3 files changed"),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  onClick: ctx.set("open", false),
                  children: "Done"
                })
              )
          })
        )
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-drawer-open")).toExist()
    },
    Open: { args: { open: true } },
    Right: { args: { open: true, direction: "right" } }
  },
  budget: { words: 10 }
})
