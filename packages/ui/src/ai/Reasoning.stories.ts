import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { control, defineStories } from "../library/story.ts"
import { Reasoning } from "./Reasoning.ts"

const SAMPLE_THINKING_FULL =
  "The user is asking for a review of open issues across openagents and psionic. " +
  "Checking GitHub labels and P0 epics first so the summary groups roofline work clearly. " +
  "Let me inspect #14686, #14665, #14655, and #14654 before drafting the overview. " +
  "Both repositories have active Wave 3 and Wave 4 inference items — concise bullet summary is best."

const SAMPLE_WORDS = SAMPLE_THINKING_FULL.split(" ")

const LiveReasoningLifecycleDemo = Html.component({
  name: "LiveReasoningLifecycleDemo",
  props: Schema.Struct({}),
  model: Schema.Struct({
    step: Schema.Number
  }),
  message: UiSchema.TaggedEnum({
    Tick: {}
  })
}).make({
  init: () => ({ step: 8 }),
  subscriptions: () =>
    typeof window === "undefined"
      ? []
      : [
          Subscription.make(
            "library/reasoning-live-lifecycle",
            Stream.tick("220 millis").pipe(
              Stream.map(() => ({ _tag: "Tick" as const }))
            )
          )
        ],
  update: {
    Tick: ($) => ({
      step: $.model.step >= SAMPLE_WORDS.length + 24 ? 6 : $.model.step + 1
    })
  },
  view: (h, model) => {
    const streaming = model.step < SAMPLE_WORDS.length
    const wordCount = Math.min(model.step, SAMPLE_WORDS.length)
    return Reasoning(h, {
      key: "live-reasoning-lifecycle",
      props: {
        text: SAMPLE_WORDS.slice(0, wordCount).join(" "),
        streaming,
        durationSeconds: 3
      }
    })
  }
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
        ? LiveReasoningLifecycleDemo(h, {
            key: `${ctx.key}/live`,
            props: {}
          })
        : Reasoning(h, {
            key: `${ctx.key}/${args.defaultOpen ? "open" : "closed"}/${args.streaming ? "live" : "done"}`,
            props: {
              text: SAMPLE_THINKING_FULL,
              streaming: args.streaming,
              durationSeconds: 4,
              ...(args.defaultOpen ? { defaultOpen: true } : {})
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
