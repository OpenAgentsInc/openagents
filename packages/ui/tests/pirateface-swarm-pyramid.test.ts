import { describe, expect, it } from "vitest"
import {
  computeFlowSvgPath,
  computePirateFacePyramidLayout,
  escapePirateFaceHtml,
  pirateFaceFlowWidth,
  pirateFaceLegendHtml,
  PirateFaceSwarmPyramid,
  type PirateFaceSimpleView
} from "../src/desktop-kit/PirateFaceSwarmPyramid.ts"
import { renderView } from "./darklit-helpers.ts"

const SAMPLE_VIEW: PirateFaceSimpleView = {
  version: 1,
  generatedAt: "2026-12-09T03:40:00.000Z",
  hours: 24,
  totals: { models: 120, peers: 40530, categories: 3 },
  groups: [
    {
      id: "tracker",
      kind: "tracker",
      label: "Pirate Face",
      x: 120,
      y: 0,
      color: "#f59e0b",
      details: { lines: ["Public BEP 52 tracker announcements."] }
    },
    {
      id: "b:0",
      kind: "dht-band",
      label: "DHT: far",
      x: -120,
      y: 0,
      color: "#38bdf8"
    },
    {
      id: "b:1",
      kind: "dht-band",
      label: "DHT: middle",
      x: -120,
      y: 90,
      color: "#38bdf8"
    },
    {
      id: "b:2",
      kind: "dht-band",
      label: "DHT: near",
      x: -120,
      y: 180,
      color: "#38bdf8"
    },
    {
      id: "b:3",
      kind: "dht-band",
      label: "DHT: closest",
      x: -120,
      y: 270,
      color: "#38bdf8"
    },
    {
      id: "s:downloading",
      kind: "peer-state",
      label: "Downloading",
      x: -95,
      y: 360,
      color: "#3b82f6",
      details: { lines: ["5,225 active downloaders."] }
    },
    {
      id: "s:seeder",
      kind: "peer-state",
      label: "Seeding",
      x: 95,
      y: 360,
      color: "#22c55e",
      details: { lines: ["Has every verified piece of the model."] }
    },
    {
      id: "c:Qwen",
      kind: "category",
      label: "Qwen",
      x: 0,
      y: 495,
      color: "#a855f7",
      details: {
        lines: ["2,100 seeders · 410 downloading"],
        topModels: ["Qwen/Qwen3-8B", "Qwen/Qwen3-14B-GGUF"],
        models: 2
      }
    },
    {
      id: "c:Gemma",
      kind: "category",
      label: "Gemma",
      x: 70,
      y: 495,
      color: "#a855f7",
      details: {
        lines: ["900 seeders · 80 downloading"],
        topModels: ["google/gemma-3-4b"],
        models: 1
      }
    },
    {
      id: "c:DeepSeek",
      kind: "category",
      label: "DeepSeek",
      x: -70,
      y: 495,
      color: "#a855f7",
      details: {
        lines: ["1,400 seeders · 150 downloading"],
        topModels: ["deepseek-ai/DeepSeek-R1"],
        models: 1
      }
    }
  ],
  flows: [
    { from: "tracker", to: "s:seeder", kind: "tracker", count: 4531, color: "#f59e0b" },
    { from: "tracker", to: "s:downloading", kind: "tracker", count: 27, color: "#f59e0b" },
    { from: "b:0", to: "b:1", kind: "dht", count: 7327949, color: "#38bdf8" },
    { from: "b:1", to: "b:2", kind: "dht", count: 5538701, color: "#38bdf8" },
    { from: "b:2", to: "b:3", kind: "dht", count: 305965, color: "#38bdf8" },
    { from: "b:2", to: "s:seeder", kind: "dht", count: 2241, color: "#38bdf8" },
    { from: "b:3", to: "s:downloading", kind: "dht", count: 9, color: "#38bdf8" },
    { from: "s:seeder", to: "c:Qwen", kind: "swarm", count: 2100, color: "#22c55e" },
    { from: "s:downloading", to: "c:Qwen", kind: "swarm", count: 410, color: "#3b82f6" },
    { from: "s:seeder", to: "c:Gemma", kind: "swarm", count: 900, color: "#22c55e" },
    { from: "s:seeder", to: "c:DeepSeek", kind: "swarm", count: 1400, color: "#22c55e" }
  ],
  legend: [
    { color: "#f59e0b", label: "Tracker" },
    { color: "#38bdf8", label: "DHT bands" },
    { color: "#22c55e", label: "Seeding" },
    { color: "#3b82f6", label: "Downloading" },
    { color: "#a855f7", label: "Model categories" }
  ]
}

describe("PirateFaceSwarmPyramid (port of pirateface/swarm-graph)", () => {
  it("computes deterministic centered layout and filters band-to-band DHT flows when bandBar is enabled", () => {
    const withBar = computePirateFacePyramidLayout(SAMPLE_VIEW, {
      width: 920,
      height: 540,
      fontSize: 11,
      fitPadding: 44,
      labelAngle: 45,
      bandBar: true
    })
    expect(withBar.scale).toBeGreaterThan(0)
    expect(withBar.dhtBands).toHaveLength(4)
    expect(withBar.visibleFlows).toHaveLength(8)
    expect(
      withBar.visibleFlows.some(
        (f) => f.kind === "dht" && f.from.startsWith("b:") && f.to.startsWith("b:")
      )
    ).toBe(false)

    const withoutBar = computePirateFacePyramidLayout(SAMPLE_VIEW, {
      width: 920,
      height: 540,
      fontSize: 11,
      fitPadding: 44,
      labelAngle: 45,
      bandBar: false
    })
    expect(withoutBar.visibleFlows).toHaveLength(11)

    expect(pirateFaceFlowWidth({ from: "a", to: "b", kind: "swarm", count: 1, color: "#fff" })).toBe(1)
    expect(pirateFaceFlowWidth({ from: "a", to: "b", kind: "swarm", count: 8, color: "#fff" })).toBe(4)

    const curved = computeFlowSvgPath(100, 100, 300, 260, 200, 0.1, 200, 160)
    expect(curved).toContain(" Q ")
    const straight = computeFlowSvgPath(100, 100, 100, 260, 200, 0.1, 0, 160)
    expect(straight).toContain(" L ")
  })

  it("renders groups, flows, DHT band bar, slanted category labels, ring style, You mark, pulses, and legend", async () => {
    const html = await renderView((h) =>
      PirateFaceSwarmPyramid(h, {
        view: SAMPLE_VIEW,
        nodeStyle: "ring",
        bandBar: true,
        flowCurve: 0.1,
        flowGradient: (f) => (f.kind === "swarm" ? ["#22c55e", "#a855f7"] : undefined),
        marked: (g) => g.id === "c:Qwen" || g.id === "s:seeder",
        pulses: [{ id: "c:Qwen", text: "+2", progress: 0.2 }]
      })
    )

    expect(html).toContain('data-testid="pirateface-swarm-pyramid"')
    expect(html).toContain('data-state="ready"')
    expect(html).toContain('data-testid="pirateface-swarm-pyramid-band-bar"')
    expect(html.match(/oa-pf-pyramid-band-tick/g)?.length).toBe(4)
    expect(html).toContain("oa-pf-pyramid-ring-stroke")
    expect(html).toContain("<linearGradient")

    // Slanted 45° category labels
    expect(html.match(/oa-pf-pyramid-label--category/g)?.length).toBe(3)
    expect(html).toContain("rotate(45)")

    // "You" marks above marked groups only
    expect(html).toContain('data-testid="pirateface-swarm-pyramid-mark-c_Qwen"')
    expect(html).toContain('data-testid="pirateface-swarm-pyramid-mark-s_seeder"')
    expect(html).not.toContain('data-testid="pirateface-swarm-pyramid-mark-c_Gemma"')

    // Pulse ring + rising "+2" text
    expect(html).toContain('data-testid="pirateface-swarm-pyramid-pulse-c_Qwen"')
    expect(html).toContain("+2")

    // Legend
    expect(html).toContain('data-testid="pirateface-swarm-pyramid-legend"')
    expect(html).toContain("Tracker")
    expect(html).toContain("DHT bands")
    expect(html).toContain("Model categories")

    // legendHtml helper matches swarm-graph format & escapes HTML
    expect(pirateFaceLegendHtml(SAMPLE_VIEW)).toContain("swarm-graph-legend-item")
    expect(escapePirateFaceHtml(`<b>"x"</b>`)).toBe("&#60;b&#62;&#34;x&#34;&#60;/b&#62;")
  })

  it("applies hoverFade to non-neighbors and shows inspector with Busiest models on hover/selection", async () => {
    const html = await renderView((h) =>
      PirateFaceSwarmPyramid(h, {
        view: SAMPLE_VIEW,
        hoveredId: "c:Qwen",
        hoverFade: 0.15
      })
    )

    expect(html).toMatch(/data-testid="pirateface-swarm-pyramid-group-c_Qwen"[^>]*data-in-focus="true"/)
    expect(html).toMatch(/data-testid="pirateface-swarm-pyramid-group-s_seeder"[^>]*data-in-focus="true"/)
    expect(html).toMatch(/opacity="0\.15"[^>]*data-testid="pirateface-swarm-pyramid-group-c_Gemma"/)
    expect(html).toContain('data-testid="pirateface-swarm-pyramid-inspector"')
    expect(html).toContain("2,100 seeders")
    expect(html).toContain("Busiest models")
    expect(html).toContain("Qwen/Qwen3-8B")
  })

  it("renders dot nodeStyle and loading, error, and empty states cleanly", async () => {
    const dotHtml = await renderView((h) =>
      PirateFaceSwarmPyramid(h, {
        view: SAMPLE_VIEW,
        nodeStyle: "dot",
        bandBar: false,
        flowCurve: 0
      })
    )
    expect(dotHtml.match(/oa-pf-pyramid-dot/g)?.length).toBe(SAMPLE_VIEW.groups.length)
    expect(dotHtml).toContain("<marker")

    const loadingHtml = await renderView((h) =>
      PirateFaceSwarmPyramid(h, { view: null, loading: true })
    )
    expect(loadingHtml).toContain('data-state="loading"')

    const errorHtml = await renderView((h) =>
      PirateFaceSwarmPyramid(h, { view: null, error: "Network offline", onRetry: { _tag: "Noop" } })
    )
    expect(errorHtml).toContain('data-state="error"')
    expect(errorHtml).toContain("Network offline")
    expect(errorHtml).toContain('data-testid="pirateface-swarm-pyramid-retry"')

    const emptyHtml = await renderView((h) =>
      PirateFaceSwarmPyramid(h, { view: null })
    )
    expect(emptyHtml).toContain('data-state="empty"')
  })
})
