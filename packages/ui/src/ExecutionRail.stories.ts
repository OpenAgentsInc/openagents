import { Effect } from "effect"
import { ExecutionRail, type RailItem } from "./ExecutionRail.ts"
import { control, defineStories, type StoryMessage } from "./library/story.ts"
import { Button, Input } from "./primitives/index.ts"

export default defineStories({
  group: "Patterns",
  title: "ExecutionRail",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "stable",
  tokens: [
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-alert",
    "--oa-sem-warn",
    "--oa-sem-info",
    "--oa-tile",
    "--oa-dur-base"
  ],
  args: {
    current: control.select(["pending", "running", "done", "failed", "waiting", "current"], "running"),
    expanded: control.boolean(false),
    form: control.select(["linear", "typed"], "linear"),
    agent: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const items: ReadonlyArray<RailItem<StoryMessage>> = [
      { id: "plan", title: "Reading code", state: "done", type: "Plan", icon: "list-checks", content: "Move tokens to one file" },
      {
        id: "code",
        title: "Coding agent",
        state: args.current,
        agent: args.agent,
        type: "Edit",
        icon: "code",
        content: "Rename the ink ladder",
        expanded: args.expanded,
        details: h.pre
          .attr("data-words", "skip")
          .style({ margin: "0", fontFamily: 'var(--font-mono, "Psionic Mono", monospace)', fontSize: "12.5px" })
          .children("+ --oa-ink-muted: rgb(120 120 126);")
      },
      { id: "test", title: "Running tests", state: "pending", type: "Test", icon: "terminal", content: "Kit tests" }
    ]
    return h.div.style({ width: "320px" }).children(
      ExecutionRail(h, {
        label: "Steps",
        form: args.form,
        items,
        onToggle: (_id, expanded) => ctx.set("expanded", expanded),
        testId: "rail"
      })
    )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Running")).toExist()
    },
    Expands: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("rail-head-code")).pipe(
          Effect.andThen(play.expect(Locator.testId("rail-head-code")).toHaveAttribute("aria-expanded", "true")),
          Effect.andThen(play.expect(Locator.testId("rail-details-code")).toExist())
        )
    },
    Expanded: { args: { expanded: true } },
    Failed: { args: { current: "failed" } },
    Subagent: {
      args: { agent: true },
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Subagent, running")).toExist()
    },
    Waiting: { args: { current: "waiting" } },
    Done: { args: { current: "done" } },
    Typed: { args: { form: "typed" }, budget: { words: 14 } },
    Branch: {
      budget: { words: 12 },
      render: (h, _args, ctx) =>
        h.div.style({ width: "320px" }).children(
          ExecutionRail(h, {
            label: "Steps",
            items: [
              { id: "plan", title: "Reading code", state: "done" },
              {
                id: "choice",
                title: "Picking approach",
                state: "done",
                options: [
                  { id: "a", label: "One token file", chosen: true },
                  { id: "b", label: "Per theme", chosen: false }
                ]
              },
              { kind: "gap", id: "gap", label: "12 minutes later" },
              { id: "pr", title: "Opening PR", state: "running" }
            ],
            onBranch: ctx.action("Branched")
          })
        )
    },
    Setup: {
      budget: { words: 8 },
      render: (h, _args, ctx) =>
        h.div.style({ width: "420px" }).children(
          ExecutionRail(h, {
            label: "Setup",
            testId: "rail",
            items: [
              {
                id: "create",
                title: "Create app",
                state: "done",
                action: Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  onClick: ctx.action("Opened"),
                  children: "Open"
                })
              },
              {
                id: "pair",
                title: "Pair tokens",
                state: "current",
                body: Input(h, { value: "", placeholder: "xoxb-…", size: "sm", ariaLabel: "Token" })
              }
            ]
          })
        ),
      play: ({ play, Locator }) => play.expect(Locator.testId("rail-body-pair")).toExist()
    },
    Matrix: { matrix: { current: "*", form: "*" }, budget: { words: 14 } }
  },
  budget: { words: 6 }
})
