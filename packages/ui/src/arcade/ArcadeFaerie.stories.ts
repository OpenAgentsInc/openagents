import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  ArcadeAnimatedTyping,
  ArcadeCopyButton,
  ArcadeFaerieComposer,
  ArcadeFaerieMessage,
  ArcadeSolidScreen
} from "./ArcadeFaerie.ts"

export default defineStories({
  group: "Patterns",
  title: "ArcadeFaerieComposer",
  covers: [
    "ArcadeFaerieComposer",
    "ArcadeFaerieMessage",
    "ArcadeAnimatedTyping",
    "ArcadeCopyButton",
    "ArcadeSolidScreen"
  ],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: [
    "--oa-arcade-wash",
    "--oa-arcade-tint",
    "--oa-arcade-faerie-bg",
    "--oa-arcade-send-bg",
    "--oa-arcade-cursor"
  ],
  args: {
    draft: control.text(""),
    recording: control.boolean(false),
    streaming: control.boolean(false)
  },
  render: (h, args, ctx) =>
    ArcadeSolidScreen(h, {
      testId: "story-faerie-screen",
      children: [
        h.div.style({ display: "flex", flexDirection: "column" }).children(
          ArcadeFaerieMessage(h, {
            sender: "user",
            message: "Status check",
            timestamp: "09:41"
          }),
          ArcadeFaerieMessage(h, {
            sender: "faerie",
            message: "All nodes synced.",
            streaming: args.streaming,
            showCopy: true,
            timestamp: "09:41",
            testId: "story-faerie-reply"
          })
        ),
        ArcadeFaerieComposer(h, {
          value: args.draft,
          recording: args.recording,
          placeholder: "Ask anything",
          onInput: (v) => ctx.set("draft", v),
          onSubmit: ctx.set("draft", ""),
          onToggleRecording: ctx.set("recording", !args.recording),
          testId: "story-faerie-composer"
        })
      ]
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("story-faerie-composer-mic"))
          yield* play.expect(Locator.testId("story-faerie-composer-mic")).toHaveAttribute(
            "aria-pressed",
            "true"
          )
        })
    },
    Typewriter: {
      render: (h, _args, ctx) =>
        h.div.style({ display: "flex", alignItems: "center", gap: "12px" }).children(
          ArcadeAnimatedTyping(h, {
            messages: ["Telemetry online."],
            onComplete: ctx.action("typed"),
            testId: "story-arcade-typing"
          }),
          ArcadeCopyButton(h, {
            text: "Telemetry online.",
            testId: "story-arcade-copy"
          })
        ),
      budget: { words: 4 }
    }
  },
  budget: { words: 12 }
})
