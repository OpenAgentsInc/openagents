import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import { SuggestionCard, SuggestionStack } from "./SuggestionCard.ts"

export default defineStories({
  group: "Patterns",
  title: "SuggestionCard",
  covers: ["SuggestionStack"],
  spec: "COMPONENT-LIBRARY.md#426-suggestioncard",
  status: "stable",
  tokens: [
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-radius-card",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-hairline-strong",
    "--oa-dur-base"
  ],
  args: {
    title: control.text("Fix the failing login test"),
    body: control.text("One test in auth has failed since the last merge."),
    loading: control.boolean(false),
    leaving: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "340px" }).children(
      SuggestionCard(h, {
        title: args.title,
        body: args.body === "" ? undefined : args.body,
        loading: args.loading,
        leaving: args.leaving,
        onOpen: ctx.action("Opened"),
        onDismiss: ctx.set("leaving", true),
        testId: "card"
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Dismiss")).toExist()
    },
    Dismisses: {
      play: ({ play, Locator }) =>
        play.click(Locator.attr("aria-label", "Dismiss")).pipe(
          Effect.andThen(play.expect(Locator.testId("card")).toHaveAttribute("data-leaving", "true"))
        )
    },
    Skeleton: {
      args: { loading: true },
      budget: { words: 0 },
      play: ({ play, Locator }) => play.expect(Locator.testId("card")).toHaveAttribute("aria-busy", "true")
    },
    Leaving: { args: { leaving: true } },
    TitleOnly: { args: { body: "" } },
    Stack: {
      budget: { words: 40 },
      render: (h, args, ctx) =>
        h.div.style({ width: "340px" }).children(
          SuggestionStack(h, {
            source: "From this repo",
            testId: "stack",
            cards: [
              {
                id: "a",
                title: args.title,
                body: args.body,
                leaving: args.leaving,
                onOpen: ctx.action("Opened", "a"),
                onDismiss: ctx.set("leaving", true)
              },
              {
                id: "b",
                title: "Update the README install steps",
                body: "The install command changed in the last release.",
                onOpen: ctx.action("Opened", "b"),
                onDismiss: ctx.action("Dismissed", "b")
              },
              {
                id: "c",
                title: "Loading",
                loading: true,
                onOpen: ctx.action("Opened", "c"),
                onDismiss: ctx.action("Dismissed", "c")
              }
            ]
          })
        )
    },
    Matrix: { matrix: { loading: "*", leaving: "*" } }
  },
  budget: { words: 24 }
})
