import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { agentIds, AgentToAgentScreen } from "./screens/agentToAgent.ts"

/**
 * The agents of one team, with the line between two of them lit: a session
 * asked a teammate's agent a question. Under the graph is the exchange, the
 * sources the answer used and the sharing rule that allowed it.
 */
export default defineStories({
  group: "Screens",
  title: "AgentToAgent",
  status: "draft",
  layout: "fill",
  args: { asked: control.select(["", ...agentIds], "mara") },
  render: (h, args, ctx) =>
    AgentToAgentScreen(h, ctx, {
      asked: args.asked,
      onState: (state) => ctx.set("asked", state.selectedId ?? "")
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("team-graph")).toExist()
          yield* play.expect(Locator.testId("team-rule")).toHaveText("AllowedMara shares customer commitments")
        })
    }
  }
  // No budget: the exchange is two agents' words.
})
