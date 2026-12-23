import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  ArcadeButton,
  ArcadeCard,
  ArcadeDrawerIconButton,
  ArcadeEmptyState,
  ArcadeHeader,
  ArcadeListItem,
  ArcadeScreenWithSidebar,
  ArcadeTextField,
  ArcadeToggle
} from "./ArcadeControls.ts"

export default defineStories({
  group: "Patterns",
  title: "ArcadeToggle",
  covers: [
    "ArcadeToggle",
    "ArcadeButton",
    "ArcadeCard",
    "ArcadeDrawerIconButton",
    "ArcadeHeader",
    "ArcadeTextField",
    "ArcadeListItem",
    "ArcadeScreenWithSidebar",
    "ArcadeEmptyState"
  ],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-arcade-tint", "--oa-arcade-border", "--oa-arcade-separator", "--oa-surface-1"],
  args: {
    checked: control.boolean(true),
    variant: control.select(["switch", "checkbox", "radio"], "switch"),
    sidebarOpen: control.boolean(true),
    query: control.text("")
  },
  render: (h, args, ctx) =>
    ArcadeToggle(h, {
      variant: args.variant,
      value: args.checked,
      label: "Live relay",
      onChange: (next) => ctx.set("checked", next),
      testId: "story-arcade-toggle"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("story-arcade-toggle")).toHaveAttribute(
            "aria-checked",
            "true"
          )
          yield* play.click(Locator.testId("story-arcade-toggle"))
          yield* play.expect(Locator.testId("story-arcade-toggle")).toHaveAttribute(
            "aria-checked",
            "false"
          )
        })
    },
    Variants: {
      matrix: { variant: "*", checked: "*" }
    },
    ShellAndControls: {
      render: (h, args, ctx) =>
        ArcadeScreenWithSidebar(h, {
          title: "Console",
          sidebarOpen: args.sidebarOpen,
          onToggleSidebar: ctx.set("sidebarOpen", !args.sidebarOpen),
          pins: [
            {
              id: "channels",
              icon: "globe",
              label: "Channels",
              active: true,
              onClick: ctx.action("channels")
            },
            {
              id: "settings",
              icon: "sliders",
              label: "Settings",
              onClick: ctx.action("settings")
            }
          ],
          children: h.div.style({ display: "flex", flexDirection: "column", gap: "12px" }).children(
            ArcadeTextField(h, {
              value: args.query,
              placeholder: "Filter nodes",
              onInput: (v) => ctx.set("query", v),
              testId: "story-arcade-textfield"
            }),
            ArcadeCard(h, {
              heading: "Cluster",
              content: "4 replicas ready",
              footer: "$18.40",
              verticalAlignment: "force-footer-bottom"
            }),
            ArcadeListItem(h, {
              text: "Primary gateway",
              leftIcon: "cpu",
              rightIcon: "chevron-right",
              topSeparator: true,
              bottomSeparator: true,
              onClick: ctx.action("gateway")
            }),
            h.div.style({ display: "flex", gap: "8px", alignItems: "center" }).children(
              ArcadeButton(h, { preset: "hud", text: "Sync", onClick: ctx.action("sync") }),
              ArcadeDrawerIconButton(h, {
                open: args.sidebarOpen,
                onClick: ctx.set("sidebarOpen", !args.sidebarOpen)
              })
            )
          )
        }),
      budget: { words: 16 }
    },
    HeaderAndEmpty: {
      render: (h, _args, ctx) =>
        h.div.style({ width: "360px" }).children(
          ArcadeHeader(h, {
            title: "Inbox",
            leftIcon: "arrow-left",
            onLeftClick: ctx.action("back"),
            rightText: "New",
            onRightClick: ctx.action("new")
          }),
          ArcadeEmptyState(h, {
            heading: "No messages",
            buttonLabel: "Compose",
            onButtonClick: ctx.action("compose")
          })
        ),
      budget: { words: 6 }
    }
  },
  budget: { words: 4 }
})
