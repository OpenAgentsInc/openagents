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
    { id: "tracker", kind: "tracker", label: "Pirate Face", x: 120, y: 0, color: "#f59e0b" },
    { id: "b:0", kind: "dht-band", label: "DHT: far", x: -120, y: 0, color: "#38bdf8" },
    { id: "b:1", kind: "dht-band", label: "DHT: closest", x: -120, y: 180, color: "#38bdf8" },
    { id: "s:downloading", kind: "peer-state", label: "Downloading", x: -95, y: 360, color: "#3b82f6" },
    { id: "s:seeder", kind: "peer-state", label: "Seeding", x: 95, y: 360, color: "#22c55e" },
    {
      id: "c:Qwen",
      kind: "category",
      label: "Qwen",
      x: 0,
      y: 495,
      color: "#a855f7",
      details: { lines: ["2,100 seeders · 410 downloading"], topModels: ["Qwen/Qwen3-8B"] }
    },
    {
      id: "c:Gemma",
      kind: "category",
      label: "Gemma",
      x: 70,
      y: 495,
      color: "#a855f7",
      details: { lines: ["900 seeders · 80 downloading"], topModels: ["google/gemma-3-4b"] }
    },
    {
      id: "c:DeepSeek",
      kind: "category",
      label: "DeepSeek",
      x: -70,
      y: 495,
      color: "#a855f7",
      details: { lines: ["1,400 seeders · 150 downloading"], topModels: ["deepseek-ai/DeepSeek-R1"] }
    }
  ],
  flows: [
    { from: "tracker", to: "s:seeder", kind: "tracker", count: 4531, color: "#f59e0b" },
    { from: "b:0", to: "b:1", kind: "dht", count: 305965, color: "#38bdf8" },
    { from: "b:1", to: "s:seeder", kind: "dht", count: 2241, color: "#38bdf8" },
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
