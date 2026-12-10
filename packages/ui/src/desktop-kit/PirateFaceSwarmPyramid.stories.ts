import { defineStories } from "../library/story.ts"
import {
  PirateFaceSwarmLegend,
  PirateFaceSwarmPyramid,
  type PirateFaceSimpleView
} from "./PirateFaceSwarmPyramid.ts"

const sampleView: PirateFaceSimpleView = {
  version: 1,
  generatedAt: "2026-12-09T03:40:00.000Z",
  hours: 24,
  totals: { models: 3, peers: 40530, categories: 3 },
  groups: [
    { id: "tracker", kind: "tracker", label: "Pirate Face", x: 120, y: 0, color: "var(--oa-sem-warn)" },
    { id: "b:0", kind: "dht-band", label: "DHT: far", x: -120, y: 0, color: "var(--oa-sem-info)" },
    { id: "b:1", kind: "dht-band", label: "DHT: closest", x: -120, y: 180, color: "var(--oa-sem-info)" },
    { id: "s:downloading", kind: "peer-state", label: "Downloading", x: -95, y: 360, color: "var(--oa-ink-body)" },
    { id: "s:seeder", kind: "peer-state", label: "Seeding", x: 95, y: 360, color: "var(--oa-sem-ok)" },
    {
      id: "c:Qwen",
      kind: "category",
      label: "Qwen",
      x: 0,
      y: 495,
      color: "var(--oa-ink-primary)",
      details: { lines: ["2,100 seeders · 410 downloading"], topModels: ["Qwen/Qwen3-8B"] }
    },
    {
      id: "c:Gemma",
      kind: "category",
      label: "Gemma",
      x: 70,
      y: 495,
      color: "var(--oa-ink-primary)",
      details: { lines: ["900 seeders · 80 downloading"], topModels: ["google/gemma-3-4b"] }
    },
    {
      id: "c:DeepSeek",
      kind: "category",
      label: "DeepSeek",
      x: -70,
      y: 495,
      color: "var(--oa-ink-primary)",
      details: { lines: ["1,400 seeders · 150 downloading"], topModels: ["deepseek-ai/DeepSeek-R1"] }
    }
  ],
  flows: [
    { from: "tracker", to: "s:seeder", kind: "tracker", count: 4531, color: "var(--oa-sem-warn)" },
    { from: "b:0", to: "b:1", kind: "dht", count: 305965, color: "var(--oa-sem-info)" },
    { from: "b:1", to: "s:seeder", kind: "dht", count: 2241, color: "var(--oa-sem-info)" },
    { from: "s:seeder", to: "c:Qwen", kind: "swarm", count: 2100, color: "var(--oa-sem-ok)" },
    { from: "s:downloading", to: "c:Qwen", kind: "swarm", count: 410, color: "var(--oa-ink-body)" },
    { from: "s:seeder", to: "c:Gemma", kind: "swarm", count: 900, color: "var(--oa-sem-ok)" },
    { from: "s:seeder", to: "c:DeepSeek", kind: "swarm", count: 1400, color: "var(--oa-sem-ok)" }
  ],
  legend: [
    { color: "var(--oa-sem-warn)", label: "Tracker" },
    { color: "var(--oa-sem-info)", label: "DHT bands" },
    { color: "var(--oa-sem-ok)", label: "Seeding" },
    { color: "var(--oa-ink-body)", label: "Downloading" },
    { color: "var(--oa-ink-primary)", label: "Model categories" }
  ]
}

export default defineStories({
  group: "Patterns",
  title: "PirateFaceSwarmPyramid",
  covers: ["PirateFaceSwarmPyramid", "PirateFaceSwarmLegend"],
  spec: "COMPONENT-LIBRARY.md#427-spline-graph",
  status: "stable",
  layout: "fill",
  tokens: ["--oa-void", "--oa-hairline", "--oa-hairline-subtle", "--oa-ink-primary", "--oa-ink-muted"],
  render: (h) =>
    PirateFaceSwarmPyramid(h, {
      view: sampleView,
      marked: (g) => g.id === "c:Qwen" || g.id === "s:seeder",
      hoveredId: "c:Qwen"
    }),
  stories: {
    Default: {
      args: {}
    },
    Legend: {
      render: (h) => PirateFaceSwarmLegend(h, sampleView)
    }
  }
})
