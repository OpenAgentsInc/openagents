import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { ModelPlayground, type PlaygroundProps } from "@openagentsinc/ui/showcase"
import playgroundContent from "../content/playground.json" with { type: "json" }

export const PlaygroundPage = Html.component({
  name: "PlaygroundPage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    ModelPlayground(h, {
      key: "standalone-model-playground",
      props: playgroundContent as PlaygroundProps
    })
})
