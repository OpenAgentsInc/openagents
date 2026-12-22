import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import {
  ThemeProvider,
  ZEALOT_EVAL_WORKBENCH_INITIAL_STATE,
  ZealotEvalWorkbench,
  ZealotEvalWorkbenchState
} from "@openagentsinc/ui"

export interface ZealotEvalWorkbenchStoryArgs {
  readonly view: "trajectory" | "thresholds" | "funnel"
  readonly taskSlug: "session-window-debug" | "html-js-filter" | "production-planning"
  readonly baselineArm: "pq4a_off" | "pq4a_nemotron"
  readonly selectedSplit: "dev" | "confirm" | "vault"
}

const StoryProps = Schema.Struct({
  view: Schema.Literals(["trajectory", "thresholds", "funnel"]),
  taskSlug: Schema.String,
  baselineArm: Schema.Literals(["pq4a_off", "pq4a_nemotron"]),
  selectedSplit: Schema.Literals(["dev", "confirm", "vault"])
})

const StoryMsg = UiSchema.TaggedEnum({
  Changed: { state: ZealotEvalWorkbenchState }
})

export const ZealotEvalWorkbenchStoryComponent = Html.component({
  name: "ZealotEvalWorkbenchStory",
  props: StoryProps,
  model: ZealotEvalWorkbenchState,
  message: StoryMsg
}).make({
  init: ({ props }) => ({
    ...ZEALOT_EVAL_WORKBENCH_INITIAL_STATE,
    view: props.view,
    taskSlug: props.taskSlug,
    baselineArm: props.baselineArm,
    selectedSplit: props.selectedSplit,
    selectedCartridgeId: ZEALOT_EVAL_WORKBENCH_INITIAL_STATE.selectedCartridgeId ?? "zealot-gate"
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
        ZealotEvalWorkbench(h, {
          state: model,
          onState: (state) => StoryMsg.Changed({ state }),
          testId: "zealot-eval-workbench"
        })
      )
    )
})

export const makeZealotEvalWorkbenchStoryTarget = (
  fixed?: Partial<ZealotEvalWorkbenchStoryArgs>
): EffectStoryTarget<ZealotEvalWorkbenchStoryArgs> => ({
  kind: "component",
  component: ZealotEvalWorkbenchStoryComponent,
  propsFromArgs: (args) => ({
    view: fixed?.view ?? args.view ?? "trajectory",
    taskSlug: fixed?.taskSlug ?? args.taskSlug ?? "session-window-debug",
    baselineArm: fixed?.baselineArm ?? args.baselineArm ?? "pq4a_nemotron",
    selectedSplit: fixed?.selectedSplit ?? args.selectedSplit ?? "confirm"
  })
})
