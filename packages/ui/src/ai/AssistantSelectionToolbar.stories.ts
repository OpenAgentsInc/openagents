import { defineStories } from "../library/story.ts"
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar.ts"

export default defineStories({
  group: "Patterns",
  title: "AssistantSelectionToolbar",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-pill"],
  render: (h, _args, ctx) =>
    h.div
      .class("relative rounded-xl border border-subtle bg-surface-secondary p-4 text-xs text-primary")
      .attrs({ style: "width: 100%; max-width: 440px" })
      .children(
        h.p
          .attrs({
            "data-assistant-citation-source": "true",
            "data-message-id": "msg-1"
          })
          .children("Select any phrase here to cite in composer."),
        AssistantSelectionToolbar(h, {
          key: `${ctx.key}-toolbar`,
          props: {
            testId: `${ctx.key}-selection-anchor`
          },
          onEmit: {
            Cited: ({ text }) => ctx.action("Cited", text)
          }
        })
      ),
  stories: {
    Default: {}
  },
  budget: { words: 12 }
})
