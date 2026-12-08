import { Effect } from "effect"
import { Button, ButtonLink, CopyButton, SubmitButton } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "Button",
  covers: ["SubmitButton", "ButtonLink", "CopyButton"],
  spec: "COMPONENT-LIBRARY.md#48-button",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-ink-inverse", "--oa-hairline", "--oa-radius-control"],
  args: {
    label: control.text("Save"),
    variant: control.select(["solid", "soft", "outline", "ghost"], "solid"),
    color: control.select(
      ["primary", "secondary", "danger", "success", "warning", "caution", "discovery", "info"],
      "primary"
    ),
    size: control.select(["3xs", "xs", "sm", "md", "lg"], "md"),
    pill: control.boolean(false),
    loading: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    Button(h, {
      color: args.color,
      variant: args.variant,
      size: args.size,
      pill: args.pill,
      loading: args.loading,
      disabled: args.disabled,
      onClick: ctx.action("Clicked"),
      attrs: { "data-testid": "story-button" },
      children: args.label
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.andThen(
          play.click(Locator.testId("story-button")),
          play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "Clicked")
        )
    },
    Neutral: { args: { variant: "outline", color: "secondary" } },
    Ghost: { args: { variant: "ghost", color: "secondary" } },
    Danger: { args: { variant: "ghost", color: "danger", label: "Delete" } },
    Busy: { args: { loading: true, label: "Saving" } },
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { variant: "*", size: "*" } },
    Colours: { matrix: { color: "*", variant: "*" } },
    Icon: {
      render: (h, args) =>
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: args.size,
          uniform: true,
          attrs: { "aria-label": "New", title: "New" },
          children: Icon(h, { name: "plus", size: 16 })
        }),
      budget: { words: 0 }
    },
    Link: {
      render: (h, args) =>
        ButtonLink(h, {
          href: "/library",
          color: args.color,
          variant: args.variant,
          size: args.size,
          pill: args.pill,
          disabled: args.disabled,
          children: args.label
        })
    },
    Copy: {
      render: (h, args, ctx) =>
        CopyButton(h, {
          key: ctx.key,
          props: { copyValue: "pnpm verify", label: "Copy", copiedLabel: "Copied", variant: "outline", size: args.size }
        })
    },
    Submit: {
      render: (h, args, ctx) =>
        SubmitButton(h, {
          size: args.size,
          loading: args.loading,
          disabled: args.disabled,
          onClick: ctx.action("Submitted"),
          attrs: { "data-testid": "story-submit-button" },
          children: args.label
        })
    }
  },
  budget: { words: 3 }
})
