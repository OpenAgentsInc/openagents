import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { control, defineStories } from "../library/story.ts"
import { Reasoning } from "./Reasoning.ts"

const SAMPLE_THINKING_CHUNKS: ReadonlyArray<string> = [
  "The user is asking for a review of open issues across openagents and psionic.",
  " Checking GitHub labels and P0 epics first so the summary groups roofline work clearly.",
  " Let me inspect #14686, #14665, #14655, and #14654 before drafting the overview.",
  " Both repositories have active Wave 3 and Wave 4 inference items — concise bullet summary is best."
]

const SAMPLE_THINKING_FULL = SAMPLE_THINKING_CHUNKS.join("")

const SAMPLE_WORDS = SAMPLE_THINKING_FULL.split(" ")

const LiveReasoningTickerDemo = Html.component({
  name: "LiveReasoningTickerDemo",
  props: Schema.Struct({
    defaultOpen: Schema.Boolean
  }),
  model: Schema.Struct({
    wordCount: Schema.Number
  }),
  message: UiSchema.TaggedEnum({
    Tick: {}
  })
}).make({
  init: () => ({
    wordCount: 16
  }),
  subscriptions: () =>
    typeof window === "undefined"
      ? []
      : [
          Subscription.make(
            "library/reasoning-live-ticker",
            Stream.tick("180 millis").pipe(
              Stream.map(() => ({ _tag: "Tick" as const }))
            )
          )
        ],
  update: {
    Tick: ($) => ({
      wordCount: $.model.wordCount >= SAMPLE_WORDS.length ? 6 : $.model.wordCount + 1
    })
  },
  view: (h, model) =>
    Reasoning(h, {
      key: `live-ticker-${h.props.defaultOpen ? "open" : "closed"}`,
      props: {
        text: SAMPLE_WORDS.slice(0, model.wordCount).join(" "),
        streaming: true,
        defaultOpen: h.props.defaultOpen
      }
    })
})

export default defineStories({
  group: "Patterns",
  title: "Reasoning",
  spec: "COMPONENT-LIBRARY.md#422-executionrail",
  status: "draft",
  tokens: ["--oa-ink-muted", "--oa-hairline"],
  args: {
    streaming: control.boolean(true),
    defaultOpen: control.boolean(false),
    liveDemo: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      args.liveDemo
        ? LiveReasoningTickerDemo(h, {
            key: `${ctx.key}/live/${args.defaultOpen ? "open" : "closed"}`,
            props: { defaultOpen: args.defaultOpen }
          })
        : Reasoning(h, {
            key: `${ctx.key}/${args.defaultOpen ? "open" : "closed"}/${args.streaming ? "live" : "done"}`,
            props: {
              text: SAMPLE_THINKING_FULL,
              streaming: args.streaming,
              durationSeconds: 4,
              defaultOpen: args.defaultOpen
            }
          })
    ),
  stories: {
    Default: { args: { streaming: true, defaultOpen: false, liveDemo: true } },
    Streaming: { args: { streaming: true, defaultOpen: false, liveDemo: false } },
    Expanded: { args: { streaming: false, defaultOpen: true, liveDemo: false } },
    Completed: { args: { streaming: false, defaultOpen: false, liveDemo: false } }
  }
})
