import { control, defineStories } from "../library/story.ts"
import {
  Trace,
  TraceCollapsible,
  TraceDescription,
  TraceDisclosure,
  TraceIcon,
  TraceLine,
  TraceStatusIcon,
  TraceTitle
} from "./Trace.ts"

export default defineStories({
  group: "Patterns",
  title: "Trace",
  covers: [
    "TraceCollapsible",
    "TraceDescription",
    "TraceDisclosure",
    "TraceIcon",
    "TraceLine",
    "TraceStatusIcon",
    "TraceTitle"
  ],
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "stable",
  tokens: ["--oa-ink-body", "--oa-ink-muted", "--oa-hairline", "--oa-sem-ok"],
  args: {
    status: control.select(["done", "running", "error", "pending"], "done"),
    open: control.boolean(true)
  },
  render: (h, args, ctx) => {
    const status = args.status === "done" ? undefined : args.status
    return h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      Trace(h, { testId: "story-trace" }).children(
        TraceLine(h, {
          status,
          children: [
            TraceStatusIcon(h, status),
            TraceTitle(h, "Read Guard.ts"),
            TraceDescription(h, "14ms")
          ]
        }),
        TraceCollapsible(h, {
          key: `${ctx.key}/collapsible`,
          open: args.open,
          onOpenChange: (next) => ctx.set("open", next),
          testId: "story-trace-collapsible",
          trigger: TraceLine(h, {
            status,
            children: [
              TraceIcon(h, { name: "terminal", size: 14 }),
              TraceTitle(h, "Ran pnpm check")
            ]
          }),
          children: h.span("0 errors")
        }),
        TraceDisclosure(h, {
          key: `${ctx.key}/disclosure/${args.status}/${args.open}`,
          props: {
            title: "Build check",
            description: "2s",
            ...(status !== undefined ? { status } : {}),
            defaultOpen: args.open,
            autoOpenWhileRunning: true,
            body: "tsc --noEmit passed",
            bodyKind: "pre",
            testId: "story-trace-disclosure"
          }
        })
      )
    )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-trace")).toExist()
    },
    Running: { args: { status: "running", open: true } },
    States: { matrix: { status: "*" } }
  },
  budget: { words: 24 }
})
