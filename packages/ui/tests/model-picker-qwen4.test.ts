// Firm reason: 6 (Unit tests verifying @openagentsinc/ui Qwen4-35B-A3B ModelPicker helpers, honest MTP/Vision badges, PLE memory split, and USD-only copy #14339).
import { describe, expect, it } from "vitest"
import {
  buildModelPickerSections,
  cleanModelDisplayName,
  formatComposerModelLabel,
  formatContextCompact,
  formatPleMemorySplitSubtitle,
  formatQwen4LocalPickerLabel,
  inferModelProvider,
  matchesModelSearch,
  type ModelPickerOption
} from "@openagentsinc/ui/ai"

describe("Qwen4-35B-A3B ModelPicker helpers, PLE memory split, and honest companion badges (#14339)", () => {
  it("keeps the Qwen4 picker label concise without cluttering with quant, MTP, or Vision suffixes", () => {
    expect(
      formatQwen4LocalPickerLabel({
        installed: false,
        quantization: "Q4_K_M",
        mtpActive: true,
        visionReady: true
      })
    ).toBe("Qwen4 35B-A3B")

    expect(
      formatQwen4LocalPickerLabel({
        installed: false,
        quantization: null,
        mtpActive: false,
        visionReady: false
      })
    ).toBe("Qwen4 35B-A3B")

    expect(
      formatQwen4LocalPickerLabel({
        installed: true,
        quantization: "Q4_K_M",
        mtpActive: false,
        visionReady: false
      })
    ).toBe("Qwen4 35B-A3B")

    expect(
      formatQwen4LocalPickerLabel({
        installed: true,
        quantization: "Q4_K_M",
        mtpActive: true,
        visionReady: true
      })
    ).toBe("Qwen4 35B-A3B")

    expect(
      formatQwen4LocalPickerLabel({
        installed: true,
        quantization: "UD-IQ2_XS",
        mtpActive: true,
        visionReady: false
      })
    ).toBe("Qwen4 35B-A3B")
  })

  it("formats Qwen4 GPU-resident MoE/QSA vs disk-mapped PLE memory split subtitles accurately", () => {
    expect(
      formatPleMemorySplitSubtitle({
        gpuResidentBytes: 24_700_000_000,
        pleMmapBytes: 13_960_000_000
      })
    ).toBe("~23 GB GPU + 13 GB disk-mapped n-gram table")

    expect(
      formatPleMemorySplitSubtitle({
        gpuResidentBytes: 12_880_000_000,
        pleMmapBytes: 11_810_000_000
      })
    ).toBe("~12 GB GPU + 11 GB disk-mapped n-gram table")

    expect(
      formatPleMemorySplitSubtitle({
        gpuResidentBytes: 40_800_000_000,
        pleMmapBytes: 18_250_000_000
      })
    ).toBe("~38 GB GPU + 17 GB disk-mapped n-gram table")

    expect(formatPleMemorySplitSubtitle({})).toBeNull()
    expect(formatPleMemorySplitSubtitle({ gpuResidentBytes: 0, pleMmapBytes: 13_960_000_000 })).toBeNull()
  })

  it("formats 256K (262,144) and 1M (1,048,576) Qwen4 context windows cleanly", () => {
    expect(formatContextCompact(131_072)).toBe("128K")
    expect(formatContextCompact(262_144)).toBe("256K")
    expect(formatContextCompact(1_048_576)).toBe("1M")
  })

  it("groups psionic/qwen4-35b-a3b alongside Inkling 2 Mini and Ergo E32 Maya-S with strict USD-only $0.00 metadata", () => {
    const models: ReadonlyArray<ModelPickerOption> = [
      {
        id: "google/gemini-4-neon",
        name: "Gemini 4 Neon",
        providerId: "google",
        providerName: "OpenAgents Cloud",
        contextLimit: 1_000_000,
        outputLimit: 65_536
      },
      {
        id: "psionic/inkling-2-mini",
        name: "Inkling 2 Mini (Local · $0.00)",
        providerId: "psionic",
        providerName: "Local · Psionic",
        contextLimit: 32_768,
        outputLimit: 8_192,
        local: true,
        ready: true,
        costBadge: "$0.00",
        statusBadge: "Ready",
        supportsImages: false
      },
      {
        id: "psionic/ergo-e32-maya-s",
        name: "Ergo E32 Maya-S (Local · $0.00)",
        providerId: "psionic",
        providerName: "Local · Psionic",
        contextLimit: 32_768,
        outputLimit: 8_192,
        local: true,
        ready: true,
        costBadge: "$0.00",
        statusBadge: "Ready",
        supportsImages: false
      },
      {
        id: "psionic/qwen4-35b-a3b",
        name: formatQwen4LocalPickerLabel({
          installed: true,
          quantization: "Q4_K_M",
          mtpActive: true,
          visionReady: true
        }),
        providerId: "psionic",
        providerName: "Local · Psionic",
        contextLimit: 262_144,
        outputLimit: 32_768,
        local: true,
        ready: true,
        costBadge: "$0.00",
        statusBadge: "Ready",
        detailNote:
          formatPleMemorySplitSubtitle({
            gpuResidentBytes: 24_700_000_000,
            pleMmapBytes: 13_960_000_000
          }) ?? undefined,
        supportsImages: true,
        searchTokens: ["qwen4", "35b", "a3b", "ple", "mtp", "vision", "local", "$0.00"]
      }
    ]

    const sections = buildModelPickerSections({
      models,
      favorites: [],
      recent: [],
      query: ""
    })
    const psionicSection = sections.find((s) => s.key === "provider:psionic")
    expect(psionicSection).toBeDefined()
    expect(psionicSection!.items.map((m) => m.id)).toEqual([
      "psionic/inkling-2-mini",
      "psionic/ergo-e32-maya-s",
      "psionic/qwen4-35b-a3b"
    ])

    const qwenOpt = psionicSection!.items[2]!
    expect(inferModelProvider(qwenOpt)).toEqual({
      id: "psionic",
      name: "Local · Psionic",
      chipLabel: "Local"
    })
    expect(cleanModelDisplayName("Inkling 2 Mini (Local · $0.00)")).toBe("Inkling 2 Mini")
    expect(formatComposerModelLabel(qwenOpt, qwenOpt.id)).toEqual({
      provider: "Local",
      model: "Qwen4 35B-A3B"
    })

    for (const q of ["qwen4", "35ba3b", "disk mapped", "mtp", "vision", "$0.00"]) {
      const filtered = buildModelPickerSections({
        models,
        favorites: [],
        recent: [],
        query: q
      })
      expect(
        filtered.flatMap((s) => s.items).some((m) => m.id === "psionic/qwen4-35b-a3b"),
        `expected query "${q}" to match psionic/qwen4-35b-a3b`
      ).toBe(true)
    }

    expect(matchesModelSearch("sats", [JSON.stringify(qwenOpt)])).toBe(false)
    for (const opt of psionicSection!.items) {
      const serialized = JSON.stringify(opt)
      expect(serialized).not.toMatch(/sats|bitcoin|lightning|wallet/i)
      expect(opt.costBadge).toBe("$0.00")
    }
  })
})
