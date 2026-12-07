import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { type ProjectRowItem, ProjectRows } from "./ProjectRows.ts"

const base = { current: false, paused: false, archived: false, publicHref: null }

const fixtures: ReadonlyArray<ProjectRowItem> = [
  { ...base, id: "web", name: "Web app", current: true, repos: ["acme/web"] },
  { ...base, id: "engine", name: "Engine", repos: ["acme/engine", "acme/kernels"] },
  { ...base, id: "docs", name: "Docs", paused: true, repos: ["acme/docs"] },
  { ...base, id: "site", name: "Site", repos: [], publicHref: "/p" },
  { ...base, id: "old", name: "Launch film", archived: true, repos: [] }
]

export default defineStories({
  group: "Patterns",
  title: "ProjectRows",
  spec: "COMPONENT-LIBRARY.md#43-row",
  status: "draft",
  tokens: ["--oa-hairline-subtle", "--oa-ink-primary", "--oa-ink-muted", "--oa-sem-warn"],
  args: {
    count: control.select([1, 3, 5], 5),
    busy: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "100%", maxWidth: "640px" }).children(
      ProjectRows(h, {
        items: fixtures.slice(0, args.count),
        testIdPrefix: `${ctx.key}-project`,
        busy: args.busy,
        onOpen: (id) => ctx.action("Opened", id),
        onPick: (id, action) => ctx.action(action, id)
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.text("Web app")).toExist()
          yield* play.expect(Locator.text("2 repos")).toExist()
          yield* play.expect(Locator.text("Paused")).toExist()
        })
    },
    One: { args: { count: 1 } },
    Busy: { args: { busy: true } },
    Matrix: { matrix: { count: "*", busy: "*" } }
  },
  // Five names, four muted values and the closed menus of five rows.
  budget: { words: 30 }
})
