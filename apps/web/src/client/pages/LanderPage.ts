import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { LandingPage, type LandingBentoSection } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }

export const LanderPage = Html.component({
  name: "LanderPage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    LandingPage(h, {
      ...landerContent,
      bentos: landerContent.bentos as ReadonlyArray<LandingBentoSection>,
      standalone: true,
      testId: "lander-page"
    })
})
