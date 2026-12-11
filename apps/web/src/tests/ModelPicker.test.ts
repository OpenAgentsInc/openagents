import { describe, expect, it } from "vitest"
import {
  buildModelPickerSections,
  cleanModelDisplayName,
  formatComposerModelLabel,
  formatContextCompact,
  inferModelProvider,
  matchesModelSearch,
  pushRecentModelId,
  toggleFavoriteModelId,
  type ModelPickerOption
} from "@openagentsinc/ui/ai"

const SAMPLE_MODELS: ReadonlyArray<ModelPickerOption> = [
  {
    id: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    providerId: "google",
    providerName: "OpenAgents Cloud",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-4-carbon",
    name: "Gemini 4 Carbon",
    providerId: "google",
    providerName: "OpenAgents Cloud",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-3.8-flash",
    name: "Gemini 3.8 Flash",
    providerId: "google",
    providerName: "OpenAgents Cloud",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "psionic/inkling-2-mini",
    name: "Inkling 2 Mini (Local · $0)",
    providerId: "psionic",
    providerName: "Local · Psionic",
    contextLimit: 32_768,
    outputLimit: 8_192,
    local: true,
    ready: true,
    costBadge: "$0",
    statusBadge: "Ready",
    hardwareSummary: "Apple M5 Max · 128 GB unified · Psionic Metal",
    searchTokens: ["inkling", "psionic", "local", "offline", "free", "$0"]
  }
]

describe("ModelPicker helpers (OpenCode-adapted)", () => {
  it("matches normalized and compact search queries", () => {
    expect(matchesModelSearch("", ["Gemini 4 Neon"])).toBe(true)
    expect(matchesModelSearch("neon", ["Gemini 4 Neon"])).toBe(true)
    expect(matchesModelSearch("4neon", ["Gemini 4 Neon"])).toBe(true)
    expect(matchesModelSearch("3.8-flash", ["Gemini 3.8 Flash"])).toBe(true)
    expect(matchesModelSearch("38flash", ["Gemini 3.8 Flash"])).toBe(true)
    expect(matchesModelSearch("2mini", ["Inkling 2 Mini"])).toBe(true)
    expect(matchesModelSearch("claude", ["Gemini 4 Neon", "Inkling 2 Mini"])).toBe(false)
  })

  it("formats concise Provider / Model composer chip labels", () => {
    expect(cleanModelDisplayName("Inkling 2 Mini (Local · $0)")).toBe("Inkling 2 Mini")
    expect(cleanModelDisplayName("DeepSeek V4.1 Flash Ultra-fast (Fireworks)")).toBe(
      "DeepSeek V4.1 Flash Ultra-fast"
    )
    expect(cleanModelDisplayName("Gemini 4 Neon (latest)")).toBe("Gemini 4 Neon")
    expect(inferModelProvider({ id: "fireworks/deepseek-v4p1-flash-1017-ultrafast" })).toEqual({
      id: "fireworks",
      name: "Fireworks AI",
      chipLabel: "Fireworks"
    })
    expect(formatComposerModelLabel(SAMPLE_MODELS[0], "google/gemini-4-neon")).toEqual({
      model: "Gemini 4 Neon"
    })
    expect(formatComposerModelLabel(SAMPLE_MODELS[3], "psionic/inkling-2-mini")).toEqual({
      provider: "Local",
      model: "Inkling 2 Mini"
    })
    expect(formatComposerModelLabel(null, "psionic/inkling-2-mini")).toEqual({
      provider: "Local",
      model: "inkling-2-mini"
    })
    expect(inferModelProvider({ id: "psionic/inkling-2-mini" }).name).toBe("Local · Psionic")
    expect(formatContextCompact(1_000_000)).toBe("1M")
    expect(formatContextCompact(32_768)).toBe("32K")
  })

  it("builds OpenCode-style Favorites, Recent, and Provider sections with deduplication", () => {
    const sections = buildModelPickerSections({
      models: SAMPLE_MODELS,
      favorites: ["psionic/inkling-2-mini"],
      recent: ["psionic/inkling-2-mini", "google/gemini-4-carbon"],
      query: ""
    })

    expect(sections.map((s) => s.key)).toEqual([
      "favorite",
      "recent",
      "provider:google"
    ])
    expect(sections[0]!.items.map((m) => m.id)).toEqual(["psionic/inkling-2-mini"])
    // Favorite is deduplicated out of Recent and out of Local · Psionic.
    expect(sections[1]!.items.map((m) => m.id)).toEqual(["google/gemini-4-carbon"])
    // Recent model is deduplicated out of OpenAgents Cloud.
    expect(sections[2]!.items.map((m) => m.id)).toEqual([
      "google/gemini-4-neon",
      "google/gemini-3.8-flash"
    ])
  })

  it("bypasses Favorites/Recent deduplication while searching and matches local metadata", () => {
    const localSearch = buildModelPickerSections({
      models: SAMPLE_MODELS,
      favorites: ["psionic/inkling-2-mini"],
      recent: ["google/gemini-4-carbon"],
      query: "metal"
    })
    expect(localSearch.map((s) => s.key)).toEqual(["provider:psionic"])
    expect(localSearch[0]!.items.map((m) => m.id)).toEqual(["psionic/inkling-2-mini"])

    const cloudSearch = buildModelPickerSections({
      models: SAMPLE_MODELS,
      favorites: ["psionic/inkling-2-mini"],
      recent: ["google/gemini-4-carbon"],
      query: "4carbon"
    })
    expect(cloudSearch.map((s) => s.key)).toEqual(["provider:google"])
    expect(cloudSearch[0]!.items.map((m) => m.id)).toEqual(["google/gemini-4-carbon"])
  })

  it("updates recent and favorite model lists cleanly", () => {
    let recent: ReadonlyArray<string> = []
    recent = pushRecentModelId(recent, "google/gemini-4-neon")
    recent = pushRecentModelId(recent, "psionic/inkling-2-mini")
    recent = pushRecentModelId(recent, "google/gemini-4-carbon")
    recent = pushRecentModelId(recent, "google/gemini-3.8-flash")
    recent = pushRecentModelId(recent, "google/gemini-4-hydrogen")
    expect(recent).toEqual([
      "google/gemini-4-hydrogen",
      "google/gemini-3.8-flash",
      "google/gemini-4-carbon",
      "psionic/inkling-2-mini"
    ])
    recent = pushRecentModelId(recent, "psionic/inkling-2-mini")
    expect(recent[0]).toBe("psionic/inkling-2-mini")

    let favs: ReadonlyArray<string> = []
    favs = toggleFavoriteModelId(favs, "psionic/inkling-2-mini")
    expect(favs).toEqual(["psionic/inkling-2-mini"])
    favs = toggleFavoriteModelId(favs, "psionic/inkling-2-mini")
    expect(favs).toEqual([])
  })

  it("groups Confidential Cloud Psionic Qwen 4 Abliterated cleanly with composer label and search tokens", () => {
    const confModel: ModelPickerOption = {
      id: "confidential/psionic-qwen4",
      name: "Psionic Qwen 4 Abliterated",
      providerId: "confidential",
      providerName: "Confidential Cloud",
      contextLimit: 1_048_576,
      outputLimit: 16_384,
      local: false,
      ready: true,
      statusBadge: "TDX · H100",
      statusTone: "success",
      detailNote: "Intel TDX + H100 CC · ZDR"
    }
    expect(formatContextCompact(confModel.contextLimit)).toBe("1M")
    expect(inferModelProvider({ id: "confidential/psionic-qwen4" })).toEqual({
      id: "confidential",
      name: "Confidential Cloud",
      chipLabel: "Confidential Cloud"
    })
    expect(formatComposerModelLabel(confModel, "confidential/psionic-qwen4")).toEqual({
      model: "Psionic Qwen 4 Abliterated"
    })
    const sections = buildModelPickerSections({
      models: [...SAMPLE_MODELS, confModel],
      favorites: [],
      recent: [],
      query: ""
    })
    expect(sections.map((s) => s.title)).toEqual([
      "OpenAgents Cloud",
      "Confidential Cloud",
      "Local · Psionic"
    ])
    const tdxSearch = buildModelPickerSections({
      models: [...SAMPLE_MODELS, confModel],
      favorites: [],
      recent: [],
      query: "tdx"
    })
    expect(tdxSearch.map((s) => s.title)).toEqual(["Confidential Cloud"])
    expect(tdxSearch[0]?.items.map((m) => m.id)).toEqual(["confidential/psionic-qwen4"])
  })
})
