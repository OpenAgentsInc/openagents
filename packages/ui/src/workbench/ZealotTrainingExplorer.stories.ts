import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
  ZealotTrainingExplorer,
  type ZealotTrainingCurveScope,
  type ZealotTrainingExplorerState,
  type ZealotTrainingExplorerView
} from "./ZealotTrainingExplorer.ts"

const readState = (
  view: ZealotTrainingExplorerView,
  curveScope: ZealotTrainingCurveScope
): ZealotTrainingExplorerState => ({
  ...ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
  view,
  curveScope
})

export default defineStories({
  group: "Patterns",
  title: "ZealotTrainingExplorer",
  covers: ["ZealotTrainingExplorer"],
  spec: "DESIGN-BIBLE.md#5-the-five-surface-grammar",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-info",
    "--oa-sem-warn"
  ],
  args: {
    view: control.select(["dataflow", "curves", "receipts"], "dataflow"),
    curveScope: control.select(["stage2", "stage1", "combined"], "stage2")
  },
  render: (h, args, ctx) =>
    ZealotTrainingExplorer(h, {
      state: readState(args.view, args.curveScope),
      onState: (next) => {
        if (next.view !== args.view) return ctx.set("view", next.view)
        if (next.curveScope !== args.curveScope) return ctx.set("curveScope", next.curveScope)
        return ctx.action("State", `${next.view}:${next.curveScope}:${next.stepIndex}`)
      },
      testId: "zealot-training-explorer"
    }),
  stories: {
    DefaultDataflow: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("zealot-training-explorer")).toExist()
          yield* play.expect(Locator.testId("zealot-train-df")).toExist()
          yield* play.expect(Locator.testId("zealot-train-df-unit-stage2-midtrain")).toExist()
        })
    },
    MidtrainCurves: {
      args: { view: "curves", curveScope: "stage2" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("zealot-train-curve-svg")).toExist()
          yield* play.expect(Locator.testId("zealot-train-step-inspector")).toExist()
        })
    },
    ReceiptsAndOpenScience: {
      args: { view: "receipts", curveScope: "stage2" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("zealot-train-checkpoints")).toExist()
          yield* play.expect(Locator.testId("zealot-train-uncensored-links")).toExist()
        })
    }
  }
})
