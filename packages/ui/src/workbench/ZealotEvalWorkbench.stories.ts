import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  ZEALOT_EVAL_WORKBENCH_INITIAL_STATE,
  ZealotEvalWorkbench,
  type ZealotEvalWorkbenchState
} from "./ZealotEvalWorkbench.ts"

const readState = (
  view: "trajectory" | "thresholds" | "funnel",
  split: "dev" | "confirm" | "vault"
): ZealotEvalWorkbenchState => ({
  ...ZEALOT_EVAL_WORKBENCH_INITIAL_STATE,
  view,
  selectedSplit: split
})

export default defineStories({
  group: "Patterns",
  title: "ZealotEvalWorkbench",
  covers: ["ZealotEvalWorkbench"],
  spec: "DESIGN-BIBLE.md#5-the-five-surface-grammar",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-alert"
  ],
  args: {
    view: control.select(["trajectory", "thresholds", "funnel"], "trajectory"),
    split: control.select(["dev", "confirm", "vault"], "confirm")
  },
  render: (h, args, ctx) =>
    ZealotEvalWorkbench(h, {
      state: readState(args.view, args.split),
      onState: (next) => {
        if (next.view !== args.view) return ctx.set("view", next.view)
        if (next.selectedSplit !== args.split) return ctx.set("split", next.selectedSplit)
        return ctx.action("State", `${next.view}:${next.taskSlug}:${next.roundIndex}`)
      },
      testId: "zealot-eval-workbench"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("zealot-eval-workbench")).toExist()
          yield* play.expect(Locator.testId("zealot-round-inspector")).toExist()
        })
    },
    Thresholds: {
      args: { view: "thresholds" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("zealot-bio-preview")).toExist()
          yield* play.expect(Locator.testId("zealot-cf-metrics")).toExist()
        })
    },
    FunnelSealed: {
      args: { view: "funnel", split: "confirm" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("zealot-funnel-rungs")).toExist()
          yield* play.expect(Locator.testId("zealot-split-inspector")).toExist()
        })
    }
  }
})
