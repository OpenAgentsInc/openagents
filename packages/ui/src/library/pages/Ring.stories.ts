import { RingGlyph, type RingGlyphState, type RingGlyphTone } from "../../RingGlyph.ts"
import { defineStories } from "../story.ts"

const states: ReadonlyArray<{
  readonly state: RingGlyphState
  readonly tone?: RingGlyphTone | undefined
  readonly label: string
  readonly role: string
}> = [
  { state: "idle", label: "Idle", role: "Empty ring. Waiting or inactive." },
  { state: "working", label: "Working", role: "White arc sweeping on its track for active work." },
  { state: "active", label: "Active", role: "Solid white dot. Completed or active selection." },
  { state: "person", label: "Person", role: "Human actor ring." },
  { state: "phase", label: "Phase", role: "Step or milestone phase indicator." },
  { state: "mark", label: "Mark", role: "Power symbol mark ring." },
  { state: "semantic", tone: "ok", label: "Semantic ok", role: "Green ring for passing checks or connected hosts." },
  { state: "semantic", tone: "warn", label: "Semantic warn", role: "Amber ring for paused, degraded, or needs attention." },
  { state: "semantic", tone: "alert", label: "Semantic alert", role: "Red ring for failures or stopped processes." }
]

/** Ring: the single status glyph across OpenAgents. */
export default defineStories({
  group: "Foundations",
  title: "Ring",
  spec: "DESIGN-BIBLE.md#34-one-status-glyph",
  status: "stable",
  layout: "fill",
  render: (h, _args, ctx) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-ring" }).children(
      h.section.class("oa-lib-section").children(
        h.h3("States"),
        h.ul.class("oa-lib-rows").children(
          states.map((entry) =>
            h.li.key(entry.label).class("oa-lib-row").children(
              RingGlyph(h, {
                state: entry.state === "working" && ctx.reducedMotion ? "idle" : entry.state,
                ...(entry.tone !== undefined ? { tone: entry.tone } : {}),
                size: 14,
                label: entry.label
              }),
              h.p.class("oa-lib-pair").children(
                h.span(entry.label),
                h.span(entry.role)
              )
            )
          )
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Sizes"),
        h.ul.class("oa-lib-rows").children(
          ([10, 12, 14] as const).map((size) =>
            h.li.key(String(size)).class("oa-lib-row").children(
              RingGlyph(h, { state: "active", size, label: `${size}px ring` }),
              h.p.class("oa-lib-pair").children(
                h.span(`${size} px`),
                h.span(size === 10 ? "Dense status" : size === 12 ? "Row lead" : "Header and graph node")
              )
            )
          )
        )
      )
    ),
  stories: { Default: {} }
})
