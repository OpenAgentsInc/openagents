import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect } from "vitest"
import { runKbExec } from "../src/server/kbExec.ts"
import { pathRank } from "../src/server/memory.ts"
import {
  coalesceAdjacentTextDeltas,
  materializeStreamEvents,
  type StreamDeltaEvent
} from "../src/server/streamReplay.ts"

describe("Effuse Workspace — @anomaly/tear Property-Based Invariants", () => {
  propTest(
    "OWUI-A6: coalesceAdjacentTextDeltas preserves exact materialized text for all chunk sequences",
    property(
      gen.array(gen.string({ minLength: 0, maxLength: 32 }), { minLength: 0, maxLength: 40 }),
      (chunks) => {
        const events: Array<StreamDeltaEvent> = chunks.map((delta, i) => ({
          seq: i + 1,
          kind: "text",
          delta
        }))
        const compacted = coalesceAdjacentTextDeltas(events)
        expect(materializeStreamEvents(compacted).content).toBe(
          materializeStreamEvents(events).content
        )
        expect(compacted.length).toBeLessThanOrEqual(events.length)
        if (events.length > 0) {
          expect(compacted.length).toBe(1)
        }
      }
    )
  )

  propTest(
    "OWUI-A2: kb_exec always rejects shell control operators",
    property(
      gen.oneOf(
        gen.constant(";"),
        gen.constant("&&"),
        gen.constant(">"),
        gen.constant("<"),
        gen.constant("`")
      ),
      gen.string({ minLength: 1, maxLength: 16 }),
      (op, tail) => {
        const res = runKbExec(`ls / ${op} ${tail}`, [])
        expect(res.ok).toBe(false)
        expect(res.stderr.length).toBeGreaterThan(0)
      }
    )
  )

  propTest(
    "OWUI-A10: pathRank always returns [0, 100] and gives exact matches score 100",
    property(
      gen.oneOf(gen.constant("workspace"), gen.constant("docs"), gen.constant("projects")),
      gen.oneOf(gen.constant("effuse"), gen.constant("security"), gen.constant("theme")),
      (segA, segB) => {
        const full = `/${segA}/${segB}`
        expect(pathRank(full, full)).toBe(100)
        const parentScore = pathRank(full, `/${segA}`)
        expect(parentScore).toBeGreaterThan(0)
        expect(parentScore).toBeLessThan(100)
      }
    )
  )
})
