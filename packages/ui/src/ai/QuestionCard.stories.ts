import { control, defineStories } from "../library/story.ts"
import { QuestionCard, type QuestionFieldProp } from "./QuestionCard.ts"

const fields: Record<"choice" | "text", ReadonlyArray<QuestionFieldProp>> = {
  choice: [
    {
      key: "target",
      type: "string",
      title: "Deploy target",
      options: [
        { value: "staging", label: "Staging" },
        { value: "production", label: "Production" }
      ]
    }
  ],
  text: [{ key: "name", type: "string", title: "Branch name", placeholder: "feature/login" }]
}

/** A question from the agent: an amber ring, one line, the choices. */
export default defineStories({
  group: "Patterns",
  title: "QuestionCard",
  spec: "COMPONENT-LIBRARY.md#41-ringglyph",
  status: "stable",
  tokens: ["--oa-sem-warn", "--oa-hairline", "--oa-ink-primary"],
  args: {
    title: control.text("Where to deploy?"),
    kind: control.select(["choice", "text"], "choice"),
    submitting: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      QuestionCard(h, {
        key: ctx.key,
        props: {
          questionId: "story-question",
          sessionId: "story-session",
          title: args.title,
          fields: [...fields[args.kind]],
          submitting: args.submitting
        },
        onEmit: {
          Submitted: () => ctx.action("Submitted"),
          Cancelled: () => ctx.action("Cancelled")
        }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("question-card-ring")).toExist()
    },
    Text: { args: { kind: "text" } },
    Submitting: { args: { submitting: true } },
    Matrix: { matrix: { kind: "*", submitting: "*" } }
  },
  budget: { words: 14 }
})
