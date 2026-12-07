import { control, defineStories } from "../library/story.ts"
import { docFixtureSummaries } from "./docFixtures.ts"
import { DocsList } from "./DocViews.ts"

/** A fixed instant, so the relative times never change. */
const NOW = Date.UTC(2026, 11, 7, 18, 0, 0)

export default defineStories({
  group: "Patterns",
  title: "DocsList",
  spec: "../team-docs/README.md",
  status: "draft",
  tokens: ["--oa-ink-primary", "--oa-ink-muted", "--oa-hairline-subtle"],
  layout: "fill",
  args: {
    state: control.select(["docs", "empty", "loading"], "docs"),
    canCreate: control.boolean(true)
  },
  render: (h, args, ctx) =>
    DocsList(h, {
      docs: args.state === "docs" ? docFixtureSummaries(NOW) : [],
      nowMs: NOW,
      loading: args.state === "loading",
      canCreate: args.canCreate,
      onOpen: (docId) => ctx.action("Opened", docId),
      onCreate: ctx.action("Created")
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("docs-open-doc_launch")).pipe(
          (clicked) => clicked
        )
    },
    Empty: {
      args: { state: "empty" },
      play: ({ play, Locator }) => play.expect(Locator.text("No docs")).toExist(),
      budget: { words: 2 }
    },
    Loading: { args: { state: "loading" }, budget: { words: 0 } },
    Viewer: { args: { canCreate: false } },
    Matrix: { matrix: { state: "*", canCreate: "*" } }
  },
  // Titles and names are the team's. The interface adds only the times.
  budget: { words: 24 }
})
