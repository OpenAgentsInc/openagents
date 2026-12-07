import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { askChannels, AskComposeScreen } from "./screens/askCompose.ts"

/**
 * A thread where the agent stopped on a decision that belongs to someone
 * else. The rail says who it waits on. The sheet holds the questions it
 * pulled out, who they go to and how.
 */
export default defineStories({
  group: "Screens",
  title: "AskCompose",
  status: "draft",
  layout: "fill",
  args: { channel: control.select(askChannels, "email") },
  render: (h, args, ctx) =>
    AskComposeScreen(h, ctx, {
      channel: args.channel,
      onChannel: (value) => {
        const next = askChannels.find((entry) => entry === value)
        return next === undefined ? undefined : ctx.set("channel", next)
      }
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.attr("aria-label", "Waiting on you")).toExist()
          yield* play.click(Locator.testId("ask-send"))
          yield* play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "Sent email")
        })
    },
    Slack: { args: { channel: "slack" } }
  }
  // No budget: the thread and the questions are the agent's own words.
})
