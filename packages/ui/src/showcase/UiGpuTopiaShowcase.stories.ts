import { defineStories } from "../library/story.ts"
import { UiGpuTopiaShowcase } from "./UiGpuTopiaShowcase.ts"

export default defineStories({
  group: "Screens",
  title: "ModelMeshReboot",
  covers: ["UiGpuTopiaShowcase"],
  spec: "docs/gputopia/02-darklit-model-mesh-ux-spec.md",
  status: "draft",
  layout: "fill",
  render: (h, _args, ctx) =>
    UiGpuTopiaShowcase(h, {
      key: ctx.key,
      props: { theme: "dark" }
    }),
  stories: {
    Earn: {
      play: ({ play, Locator }) => play.expect(Locator.testId("ui-gputopia-showcase")).toExist()
    }
  }
})
