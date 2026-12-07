import { Input } from "../Input.ts"
import { defineStories } from "../library/story.ts"
import { EmptyChat } from "./EmptyChat.ts"

/** The empty chat: the orb above the composer. The input stands in for the composer. */
export default defineStories({
  group: "Screens",
  title: "EmptyChat",
  spec: "2026-12-07-TRANSITION-ROADMAP.md#47-empty-chat",
  status: "stable",
  tokens: ["--oa-void", "--oa-ink-primary", "--oa-dim"],
  args: {},
  render: (h) =>
    h.div
      .style({ display: "flex", flexDirection: "column", width: "min(560px, 100%)", height: "420px" })
      .children(
        EmptyChat(h),
        Input(h, { placeholder: "Ask anything", ariaLabel: "Message", value: "" }),
        h.div.style({ flex: "1 1 0" })
      ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("transcript-empty")).toExist()
    }
  },
  // The orb has no words.
  budget: { words: 0 }
})
