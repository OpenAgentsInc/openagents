import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { ActivityGroup } from "./ActivityGroup.ts"

/**
 * The thread rail: the steps a turn took, as an `ExecutionRail`. A ring and a
 * 2-word title per step. A step opens to show its command, output, diff and
 * timing. A subagent's ring is ice blue. A step that waits on you is amber.
 */
export default defineStories({
  group: "Patterns",
  title: "ActivityGroup",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "stable",
  tokens: ["--oa-hairline", "--oa-ink-muted", "--oa-sem-info", "--oa-sem-warn", "--oa-sem-alert"],
  args: {
    streaming: control.boolean(false),
    defaultOpen: control.boolean(false),
    waiting: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      ActivityGroup(h, {
        key: `${ctx.key}/${args.defaultOpen ? "open" : "closed"}`,
        props: {
          streaming: args.streaming,
          durationMs: 14_000,
          defaultOpen: args.defaultOpen,
          openableSubagents: true,
          items: [
            { id: "think", kind: "thought", text: "Read the route guard first.", running: false },
            { id: "read", kind: "view", path: "src/Guard.ts", found: true, output: "", running: false },
            {
              id: "sub",
              kind: "subagent",
              subagentId: "ses_1",
              agent: "explore",
              description: "Map sessions",
              status: args.streaming ? "running" : "completed",
              toolCount: 4,
              running: args.streaming,
              waitingPermission: args.waiting
            },
            {
              id: "fail",
              kind: "command",
              command: "pnpm lint",
              exit: 1,
              timedOut: false,
              output: "1 error",
              durationMs: 900,
              running: false
            },
            {
              id: "check",
              kind: "command",
              command: "pnpm test",
              exit: args.streaming ? null : 0,
              timedOut: false,
              output: "12 passed",
              durationMs: 2400,
              running: args.streaming
            }
          ]
        },
        onEmit: {
          SelectedSubagent: ({ id }) => ctx.action("Open", id),
          StopSubagent: ({ id }) => ctx.action("Stop", id)
        }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("act-rail-title-check")).toHaveText("Ran tests")
          yield* play.expect(Locator.testId("act-rail-summary-check")).toHaveText("pnpm test")
          yield* play.expect(Locator.testId("act-rail-step-sub")).toHaveAttribute("data-agent", "true")
          yield* play.expect(Locator.testId("act-tool-check")).toBeAbsent()
          yield* play.click(Locator.testId("act-rail-head-check"))
          yield* play.expect(Locator.testId("act-tool-detail-check")).toExist()
        })
    },
    Running: { args: { streaming: true } },
    Waiting: {
      args: { streaming: true, waiting: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("act-rail-step-sub")).toHaveAttribute("data-state", "waiting")
    },
    Open: { args: { defaultOpen: true } }
  }
  // No budget: step content is the agent's work.
})
