import { defineStories } from "../story.ts"

const blueprints: ReadonlyArray<{
  readonly section: string
  readonly name: string
  readonly summary: string
}> = [
  { section: "§5.1", name: "App shell", summary: "Fixed viewport, hairline sidebar, focus mode with exit, bottom composer scrim." },
  { section: "§5.2", name: "Voice stage", summary: "Presence orb in obsidian void, icon-only controls, no telemetry strips." },
  { section: "§5.3", name: "Lists and rows", summary: "Flat hairline rows, RingGlyph lead, 4-word budget, inspector on selection." },
  { section: "§5.4", name: "Graphs", summary: "SplineGraph with Bezier edges, radial or tree layout, InspectorCard, list fallback." },
  { section: "§5.5", name: "Settings", summary: "SettingsShell with flat SettingsRow, SettingsAdvanced fold, no marketing chrome." },
  { section: "§5.9", name: "Thread views", summary: "ViewDock tiles (Structure, Changes, Files, Terminal, Doc) beside the transcript." },
  { section: "§5.11", name: "Empty chat", summary: "Centered composer on void, optional sourced dismissable SuggestionStack." }
]

/** Blueprints: the recurring surface layouts across OpenAgents. */
export default defineStories({
  group: "Foundations",
  title: "Blueprints",
  spec: "DESIGN-SYSTEM.md#5-surface-blueprints",
  status: "stable",
  layout: "fill",
  render: (h) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-blueprints" }).children(
      h.section.class("oa-lib-section").children(
        h.h3("Surface blueprints"),
        h.ul.class("oa-lib-rows").children(
          blueprints.map((bp) =>
            h.li.key(bp.section).class("oa-lib-row").children(
              h.code(bp.section),
              h.p.class("oa-lib-pair").children(
                h.span(bp.name),
                h.span(bp.summary)
              )
            )
          )
        )
      )
    ),
  stories: { Default: {} }
})
