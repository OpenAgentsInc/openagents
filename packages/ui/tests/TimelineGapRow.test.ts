import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { makeTimelineGapItem } from "@openagentsinc/shared/timeline-gaps.ts"
import {
  formatTimelineGapLabel,
  TimelineGapRow,
  type TimelineGapRowEvents
} from "../src/TimelineGapRow.ts"

describe("TimelineGapRow (@openagentsinc/ui, #14418)", () => {
  it("formats singular and plural gap labels accurately across idle and loading states", () => {
    expect(formatTimelineGapLabel(1, false)).toBe("Load 1 earlier turn")
    expect(formatTimelineGapLabel(1, true)).toBe("Loading 1 earlier turn…")
    expect(formatTimelineGapLabel(42, false)).toBe("Load 42 earlier turns")
    expect(formatTimelineGapLabel(1250, true)).toBe("Loading 1,250 earlier turns…")
  })

  it("renders accessible monochrome gap marker HTML and emits LoadRequested on click when not loading", async () => {
    const gap = makeTimelineGapItem(0, 41)

    const idleRendered = await Effect.runPromise(
      HtmlServer.renderToHtml(TimelineGapRow, {
        gap
      })
    )
    expect(idleRendered.html).toContain('data-testid="timeline-gap-row"')
    expect(idleRendered.html).toContain('data-omitted-count="42"')
    expect(idleRendered.html).toContain('data-loading="false"')
    expect(idleRendered.html).toContain("Load 42 earlier turns")
    expect(idleRendered.html).toContain("Turns 1–42")
    expect(idleRendered.html).not.toMatch(
      /\b(?:bg|text|border)-(?:emerald|amber|sky|indigo|violet|rose|zinc|slate)-\d+/
    )

    const loadingRendered = await Effect.runPromise(
      HtmlServer.renderToHtml(TimelineGapRow, {
        gap,
        loading: true
      })
    )
    expect(loadingRendered.html).toContain('aria-busy="true"')
    expect(loadingRendered.html).toContain('data-loading="true"')
    expect(loadingRendered.html).toContain("Loading 42 earlier turns…")

    // Interactive HtmlPlay + TestHost click test -> emits LoadRequested once when idle, ignores click when loading
    const emitted: Array<TimelineGapRowEvents> = []
    const HarnessMessage = UiSchema.TaggedEnum({
      GapRequested: {
        id: Schema.String,
        startOrdinal: Schema.Number,
        endOrdinal: Schema.Number,
        omittedCount: Schema.Number,
        cursor: Schema.String
      }
    })
    const Harness = Html.component({
      name: "TimelineGapRowTestHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({ loading: Schema.Boolean }),
      message: HarnessMessage,
      restore: false
    }).make({
      init: () => ({ loading: false }),
      update: {
        GapRequested: ($, ev) => {
          emitted.push(ev as unknown as TimelineGapRowEvents)
          return $.evolve({ loading: true })
        }
      },
      view: (h, model) =>
        h.div.children(
          TimelineGapRow(h, {
            props: { gap, loading: model.loading },
            onEmit: {
              LoadRequested: (ev) => HarnessMessage.GapRequested(ev)
            }
          })
        )
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.click(Locator.testId("timeline-gap-row-button"))
        // Now model.loading === true -> second click must be inert and emit nothing
        yield* play.expect(Locator.testId("timeline-gap-row")).toHaveAttribute("aria-busy", "true")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({
      startOrdinal: 0,
      endOrdinal: 41,
      omittedCount: 42,
      cursor: "gap:0..41"
    })
  })
})
