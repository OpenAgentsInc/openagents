import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { ConnectorScreen, connectorToolIds } from "./screens/connector.ts"

const off: ReadonlyArray<string> = ["issue-credit", "change-plan"]

/**
 * A connector to the company's own app. Each tool is a row: a switch, and
 * the roles that may use it. One tool is open to show what it takes. People
 * outside engineering get these tools and nothing else.
 */
export default defineStories({
  group: "Screens",
  title: "Connector",
  status: "draft",
  layout: "fill",
  args: {
    open: control.select(["", ...connectorToolIds], "find-customer"),
    flipped: control.text("")
  },
  render: (h, args, ctx) => {
    // `flipped` lists the tools whose switch a person changed, separated by commas.
    const flipped = args.flipped.split(",").filter((id) => id !== "")
    const on = new Set(connectorToolIds.filter((id) => off.includes(id) === flipped.includes(id)))
    return ConnectorScreen(h, ctx, {
      on,
      open: args.open,
      onOpen: (id) => ctx.set("open", id),
      onToggle: (id) =>
        ctx.set("flipped", (flipped.includes(id) ? flipped.filter((entry) => entry !== id) : [...flipped, id]).join(","))
    })
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("tool-find-customer")).toHaveAttribute("aria-expanded", "true")
          yield* play.expect(Locator.testId("connector-raw")).toHaveText("Raw database access is off")
        })
    },
    Closed: { args: { open: "" } }
  }
  // No budget: tool names are the connector's own.
})
