import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { decisions, DecisionsScreen } from "./screens/decisions.ts"

const none = "" as const

/**
 * Every open decision of one session: the options, the agent's pick, a note
 * and one action that sends the answers back. The second dot in the header is
 * a teammate with the same page open.
 */
export default defineStories({
  group: "Screens",
  title: "Decisions",
  status: "draft",
  layout: "fill",
  args: {
    refunded: control.select([none, "yes", "no", "sheet"], "yes"),
    month: control.select([none, "issued", "paid"], "paid"),
    access: control.select([none, "admins", "leads", "team", "anyone"], "leads"),
    format: control.select([none, "csv", "sheet", "both"], none),
    schedule: control.select([none, "manual", "monthly", "weekly"], none),
    note: control.text("Paid date: finance closes the month on cash received.")
  },
  render: (h, args, ctx) =>
    DecisionsScreen(h, ctx, {
      answers: args,
      note: args.note,
      onAnswer: (id, value) => {
        const decision = decisions.find((entry) => entry.id === id)
        const known = decision?.options.some(([option]) => option === value) === true
        return known ? ctx.set(id as "refunded", value as "yes") : undefined
      },
      onNote: (note) => ctx.set("note", note)
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("decisions-count")).toHaveText("3 of 5answered")
          yield* play.expect(Locator.attr("aria-label", "Recommended")).toHaveCount(5)
          yield* play.expect(Locator.testId("decisions-presence")).toExist()
        })
    },
    Unanswered: { args: { refunded: none, month: none, access: none, note: "" } }
  }
  // No budget: the questions and the note are the agent's and the person's words.
})
