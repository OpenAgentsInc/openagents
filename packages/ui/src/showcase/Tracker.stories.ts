import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { trackerCalls, TrackerScreen } from "./screens/tracker.ts"

/**
 * The launch tracker. Every line of work before an opening date gets one
 * call: keep, reduce, defer or cut. The header counts them, and the bar shows
 * the days planned against the days there are.
 */
export default defineStories({
  group: "Screens",
  title: "Tracker",
  status: "draft",
  layout: "fill",
  args: { call: control.select(trackerCalls, "keep") },
  render: (h, args, ctx) =>
    TrackerScreen(h, ctx, {
      call: args.call,
      onCall: (value) => {
        const next = trackerCalls.find((entry) => entry === value)
        return next === undefined ? undefined : ctx.set("call", next)
      }
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("tracker-line")).toHaveText("12 weeks· 31 lines · 19 kept")
          yield* play.expect(Locator.testId("tracker-capacity")).toHaveAttribute("aria-valuenow", "52")
        })
    },
    Reduce: { args: { call: "reduce" } },
    Defer: { args: { call: "defer" } },
    Cut: { args: { call: "cut" } }
  }
  // No budget: the lines of work are the person's own.
})
