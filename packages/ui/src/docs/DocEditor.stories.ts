import { control, defineStories } from "../library/story.ts"
import { DocEditor } from "./DocEditor.ts"
import { docFixtureImages, docFixtureLong, docFixtureShort } from "./docFixtures.ts"
import { EMPTY_TEAM_DOC_JSON } from "@openagentsinc/shared/team-docs.ts"

export default defineStories({
  group: "Patterns",
  title: "DocEditor",
  covers: ["DocStatic"],
  spec: "../team-docs/README.md",
  status: "draft",
  tokens: ["--oa-ink-body", "--oa-ink-primary", "--oa-hairline", "--oa-surface-1", "--oa-radius-card"],
  layout: "fill",
  args: {
    content: control.select(["short", "long", "empty"], "short"),
    canWrite: control.boolean(true)
  },
  render: (h, args, ctx) =>
    // The words of a document are the person's, not the interface's.
    h.div
      .attrs({ "data-words": "skip", style: "max-width: 720px; margin: 0 auto; padding: 24px" })
      .children(
        DocEditor(h, {
          key: `${ctx.key}-${args.content}`,
          docJson: args.content === "long" ? docFixtureLong : args.content === "empty" ? EMPTY_TEAM_DOC_JSON : docFixtureShort,
          version: 0,
          canWrite: args.canWrite,
          images: docFixtureImages,
          ariaLabel: "Document",
          testId: "story-doc-editor",
          onEvent: (event) => ctx.action(event._tag)
        })
      ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.text("Launch notes")).toExist()
    },
    ReadOnly: { args: { canWrite: false } },
    Empty: { args: { content: "empty" } },
    LongWithImages: {
      args: { content: "long" },
      play: ({ play, Locator }) => play.expect(Locator.text("Share of reads served by each stage of the rollout.")).toExist()
    },
    Matrix: { matrix: { content: ["short", "empty"], canWrite: "*" } }
  },
  budget: { words: 0 }
})
