import { control, defineStories } from "../library/story.ts"
import { DocEditor } from "./DocEditor.ts"
import { docFixtureImages, docFixtureLongBody, docFixtureShortBody } from "./docFixtures.ts"
import { DocPage } from "./DocViews.ts"

export default defineStories({
  group: "Screens",
  title: "DocPage",
  spec: "../team-docs/README.md",
  status: "draft",
  tokens: ["--oa-void", "--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted"],
  layout: "fill",
  args: {
    title: control.text("Relay rollout"),
    content: control.select(["short", "long"], "long"),
    canWrite: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip", style: "height: 100%; min-height: 640px" }).children(
      DocPage(h, {
        title: args.title,
        canWrite: args.canWrite,
        onTitleInput: (value) => ctx.set("title", value),
        onTitleCommit: ctx.action("TitleCommitted"),
        testId: "story-doc-page",
        editor: DocEditor(h, {
          key: `${ctx.key}-${args.content}`,
          docJson: args.content === "long" ? docFixtureLongBody : docFixtureShortBody,
          version: 0,
          canWrite: args.canWrite,
          images: docFixtureImages,
          ariaLabel: args.title,
          onEvent: (event) => ctx.action(event._tag)
        })
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.text("What changes")).toExist()
    },
    Short: { args: { content: "short", title: "Launch notes" } },
    ReadOnly: { args: { canWrite: false } },
    Matrix: { matrix: { content: "*", canWrite: "*" } }
  },
  budget: { words: 0 }
})
