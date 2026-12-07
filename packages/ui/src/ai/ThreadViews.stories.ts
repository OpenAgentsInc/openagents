import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { Row } from "../Row.ts"
import { ThreadStructure } from "./ThreadStructure.ts"
import { threadStructureFixture } from "./threadStructureFixture.ts"
import { ThreadViewDock, type ThreadViewName, ThreadViewPane } from "./ThreadViews.ts"

const files = ["docs", "packages", "apps", "package.json", "README.md"]

/** The views of one thread: the dock, and the view that replaces the stream. */
export default defineStories({
  group: "Screens",
  title: "ThreadViewDock",
  covers: ["ThreadViewPane"],
  spec: "DESIGN-SYSTEM.md#59-thread-views-and-the-view-dock",
  status: "draft",
  tokens: ["--oa-void", "--oa-hairline", "--oa-dock-tile", "--oa-ink-primary", "--oa-ink-inverse", "--oa-ease"],
  args: {
    view: control.select(["thread", "structure", "changes", "files", "terminal", "preview", "doc"], "thread"),
    split: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const phone = ctx.viewport === 390
    const view: ThreadViewName = args.view
    const dock = ThreadViewDock(h, {
      view,
      onSelect: (next) => ctx.set("view", next),
      canSplit: !phone,
      split: args.split,
      onToggleSplit: ctx.set("split", !args.split),
      ...(phone ? { menuSide: "top" as const } : {}),
      more: [
        { value: "side-chat", label: "Side chat", icon: "message-square" },
        { value: "environment", label: "Environment", icon: "box" }
      ],
      onMore: (value) => ctx.action("Picked", value),
      testId: "views"
    })
    const stream = h.p
      .style({ margin: "0", padding: "12px 24px", flex: "1 1 0" })
      .children("Move the tokens to one file.")
    const pane = view === "thread"
      ? null
      : ThreadViewPane(h, {
        view,
        column: args.split && !phone,
        onClose: ctx.set("view", "thread"),
        testId: "views",
        children: h.div.class("oa-thread-view-scroll").children(
          view === "structure"
            ? ThreadStructure(h, {
              messages: threadStructureFixture({ running: false }),
              onOpen: (target) => ctx.action("Opened", target.messageId),
              testId: "structure"
            })
            : view === "files"
            ? h.div.class("oa-thread-view-rows").children(
              ...files.map((name) =>
                Row(h, {
                  key: name,
                  icon: name.includes(".") ? "file-text" : "folder",
                  title: name,
                  size: "nav",
                  onSelect: ctx.action("Opened", name)
                })
              )
            )
            : h.div.class("oa-thread-view-skeleton").attrs({ role: "status", "aria-label": "Loading" })
        )
      })
    return h.div
      .style({
        display: "flex",
        flexDirection: "column",
        width: "100%",
        maxWidth: phone ? "390px" : "1120px",
        height: "560px"
      })
      .children(
        phone ? null : h.div
          .style({ display: "flex", justifyContent: "flex-end", padding: "8px 16px" })
          .children(dock),
        h.div.style({ display: "flex", flex: "1 1 0", minHeight: "0" }).children(
          view === "thread" || (args.split && !phone) ? stream : null,
          pane
        ),
        phone ? dock : null
      )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("views-dock-thread")).toHaveAttribute("aria-selected", "true")
          yield* play.expect(Locator.testId("views-pane")).toBeAbsent()
        })
    },
    Structure: { args: { view: "structure" } },
    Switches: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("views-dock-files"))
          yield* play.expect(Locator.testId("views-pane")).toHaveAttribute("data-view", "files")
          yield* play.expect(Locator.attr("aria-selected", "true")).toHaveCount(1)
        })
    },
    Files: { args: { view: "files" } },
    Split: { args: { view: "structure", split: true } }
  }
  // No budget: row content is the person's prompts and the agent's work.
})
