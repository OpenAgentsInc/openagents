import { Button } from "../Button.ts"
import { control, defineStories } from "../library/story.ts"
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "./Confirmation.ts"

/** The bordered item. `Row` replaces it: flat, no border, at most one control. */
export default defineStories({
  group: "Patterns",
  title: "Item",
  covers: ["ItemActions", "ItemContent", "ItemDescription", "ItemMedia", "ItemTitle"],
  spec: "COMPONENT-LIBRARY.md#43-row",
  status: "deprecated",
  tokens: ["--oa-hairline", "--oa-radius-card"],
  args: {
    variant: control.select(["default", "outline", "muted"], "outline"),
    title: control.text("Run the tests?")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 480px" }).children(
      Item(h, { variant: args.variant }).children(
        ItemMedia(h, { icon: "terminal", size: 16 }),
        ItemContent(h, [ItemTitle(h, h.span(args.title))]),
        ItemActions(h, [
          Button(h, {
            key: "deny",
            color: "secondary",
            variant: "ghost",
            size: "xs",
            onClick: ctx.action("Denied"),
            children: "Deny"
          }),
          Button(h, {
            key: "allow",
            color: "primary",
            variant: "solid",
            size: "xs",
            onClick: ctx.action("Allowed"),
            children: "Allow"
          })
        ])
      )
    ),
  stories: {
    Default: {},
    Variants: { matrix: { variant: "*" } }
  },
  budget: { words: 5 }
})
