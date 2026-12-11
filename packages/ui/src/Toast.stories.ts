import { Button } from "./Button.ts"
import { control, defineStories } from "./library/story.ts"
import { ToastProvider, ToastStack, ToasterRelay, ToasterStack } from "./Toast.ts"

export default defineStories({
  group: "Primitives",
  title: "ToastStack",
  covers: ["ToasterStack", "ToastProvider", "ToasterRelay"],
  spec: "COMPONENT-LIBRARY.md#415-toast",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-radius-control"],
  args: {
    mode: control.select(["stack", "toaster", "provider"], "stack")
  },
  render: (h, args, ctx) => {
    const trigger = Button(h, {
      color: "secondary",
      variant: "outline",
      size: "sm",
      onClick: ctx.action("Notify"),
      attrs: { "data-testid": "story-toast-trigger" },
      children: "Notify"
    })
    if (args.mode === "toaster") {
      return ToasterStack(h, {
        key: `${ctx.key}/toaster`,
        viewportTestId: "story-toast-viewport",
        children: trigger
      })
    }
    if (args.mode === "provider") {
      return ToastProvider(h, {
        key: `${ctx.key}/provider`,
        props: { limit: 3 },
        view: (provider) =>
          h.div.children(
            ToasterRelay(h, {}),
            trigger,
            provider.viewport(
              h.div.class("oa-toast-viewport").attrs({ "data-testid": "story-toast-viewport" })
            )
          )
      })
    }
    return ToastStack(h, {
      key: `${ctx.key}/stack`,
      viewportTestId: "story-toast-viewport",
      children: trigger
    })
  },
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-toast-viewport")).toExist()
    },
    Toaster: { args: { mode: "toaster" } },
    Provider: { args: { mode: "provider" } }
  },
  budget: { words: 4 }
})
