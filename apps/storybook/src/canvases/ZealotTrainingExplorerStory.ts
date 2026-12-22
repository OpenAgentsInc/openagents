import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import {
  ThemeProvider,
  ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
  ZealotTrainingExplorer,
  ZealotTrainingExplorerState
} from "@openagentsinc/ui"

export interface ZealotTrainingExplorerStoryArgs {
  readonly view: "dataflow" | "curves" | "receipts"
  readonly curveScope: "stage2" | "stage1" | "combined"
}

const StoryProps = Schema.Struct({
  view: Schema.Literals(["dataflow", "curves", "receipts"]),
  curveScope: Schema.Literals(["stage2", "stage1", "combined"])
})

const StoryMsg = UiSchema.TaggedEnum({
  Changed: { state: ZealotTrainingExplorerState }
})

export const ZealotTrainingExplorerStoryComponent = Html.component({
  name: "ZealotTrainingExplorerStory",
  props: StoryProps,
  model: ZealotTrainingExplorerState,
  message: StoryMsg
}).make({
  init: ({ props }) => ({
    ...ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
    view: props.view,
    curveScope: props.curveScope
  }),
  update: {
    Changed: ($, { state }) => $.evolve(state)
  },
  view: (h, model) =>
    ThemeProvider(h, {
      theme: "dark",
      className: "min-h-screen bg-surface p-6"
    }).children(
      h.div.style({ maxWidth: "760px", margin: "0 auto" }).children(
        ZealotTrainingExplorer(h, {
          state: model,
          onState: (state) => StoryMsg.Changed({ state }),
          testId: "zealot-training-explorer"
        })
      )
    )
})

export const makeZealotTrainingExplorerStoryTarget = (
  fixed?: Partial<ZealotTrainingExplorerStoryArgs>
): EffectStoryTarget<ZealotTrainingExplorerStoryArgs> => ({
  kind: "component",
  component: ZealotTrainingExplorerStoryComponent,
  propsFromArgs: (args) => ({
    view: fixed?.view ?? args.view ?? "dataflow",
    curveScope: fixed?.curveScope ?? args.curveScope ?? "stage2"
  })
})
