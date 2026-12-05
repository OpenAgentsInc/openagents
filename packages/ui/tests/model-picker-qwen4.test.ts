// Firm reason: 6 (Unit & SSR tests verifying @openagentsinc/ui Qwen4-35B-A3B ModelPicker verified/bootstrap/contention pills, SettingsViews multi-GPU telemetry, PLE split, and USD-only copy #14339 #14358 #14360).
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  ModelPicker,
  buildModelPickerSections,
  cleanModelDisplayName,
  formatComposerModelLabel,
  formatContextCompact,
  formatPleMemorySplitSubtitle,
  formatQwen4LocalPickerLabel,
  formatVerifiedModelPill,
  inferModelProvider,
  matchesModelSearch,
  type ModelPickerOption
} from "@openagentsinc/ui/ai"
import {
  SettingsLocalHardwareCard,
  formatGpuArchitectureLabel,
  formatGpuVramTelemetry,
  formatHardwareDiagnosticCallout,
  type SettingsLocalGpuDeviceView
} from "@openagentsinc/ui/workbench"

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

  it("renders verified throughput/capability pills, bootstrap upgrade status, and VRAM contention warnings in ModelPicker SSR (#14358, #14360)", async () => {
    expect(
      formatVerifiedModelPill({
        verifiedTools: true,
        measuredTokPerSec: 65.2
      })
    ).toBe("Verified · Tools ✓ · 65 tok/s")

    expect(
      formatVerifiedModelPill({
        verifiedTools: true,
        verifiedVision: true,
        measuredTokPerSec: 64.8
      })
    ).toBe("Verified · Tools ✓ · Vision ✓ · 65 tok/s")

    expect(formatVerifiedModelPill({})).toBeNull()

    const models: ReadonlyArray<ModelPickerOption> = [
      {
        id: "psionic/qwen4-35b-a3b",
        name: "Qwen4 35B-A3B",
        providerId: "psionic",
        providerName: "Local · Psionic",
        contextLimit: 262_144,
        outputLimit: 32_768,
        local: true,
        ready: true,
        supported: true,
        costBadge: "$0.00",
        statusBadge: "Ready",
        measuredTokPerSec: 65,
        verifiedTools: true,
        bootstrapStatusText: "Upgrading to Q4_K_M in background (62%)",
        contentionWarningText:
          "NVIDIA GeForce RTX 4090 has 8.0 GB of 24 GB VRAM in use by other apps. Free 7.1 GB to avoid OOM.",
        supportsImages: true
      }
    ]

    const rendered = await Effect.runPromise(
      HtmlServer.renderToHtml(ModelPicker, {
        open: true,
        selectedModel: "psionic/qwen4-35b-a3b",
        models,
        favoriteModels: [],
        recentModels: []
      })
    )

    expect(rendered.html).toContain('data-testid="model-picker-verified-psionic/qwen4-35b-a3b"')
    expect(rendered.html).toContain("Verified · Tools ✓ · 65 tok/s")
    expect(rendered.html).toContain('data-testid="model-picker-bootstrap-psionic/qwen4-35b-a3b"')
    expect(rendered.html).toContain("Upgrading to Q4_K_M in background (62%)")
    expect(rendered.html).toContain(
      'data-testid="model-picker-contention-badge-psionic/qwen4-35b-a3b"'
    )
    expect(rendered.html).toContain('data-testid="model-picker-contention-warning"')
    expect(rendered.html).toContain("8.0 GB of 24 GB VRAM in use by other apps")
    expect(rendered.html).not.toMatch(/sats|bitcoin|lightning|wallet/i)
  })

  it("renders multi-GPU free/total VRAM telemetry, driver diagnostics, Re-probe Hardware button, and bootstrap toggle in SettingsLocalHardwareCard (#14358, #14360)", async () => {
    const devices: ReadonlyArray<SettingsLocalGpuDeviceView> = [
      {
        index: 0,
        vendor: "nvidia",
        name: "NVIDIA GeForce RTX 5090",
        memoryType: "discrete",
        vramTotalMB: 32_768,
        vramFreeMB: 23_756,
        vramUsedByOthersMB: 9_012,
        contentionWarning: true,
        smMajor: 12,
        smMinor: 0,
        appleFamily: 0,
        integratedIgpu: false,
        interconnectRank: 92,
        supportedByEngine: false,
        diagnosticCode: "windows_driver_update_required"
      },
      {
        index: 1,
        vendor: "amd",
        name: "AMD Radeon Graphics (2-CU)",
        memoryType: "unified",
        vramTotalMB: 512,
        vramFreeMB: 480,
        vramUsedByOthersMB: 32,
        contentionWarning: false,
        smMajor: 0,
        smMinor: 0,
        appleFamily: 0,
        integratedIgpu: true,
        interconnectRank: 0,
        supportedByEngine: false,
        diagnosticCode: null
      }
    ]

    expect(formatGpuVramTelemetry(devices[0]!)).toBe("23.2 / 32.0 GB VRAM free")
    expect(formatGpuArchitectureLabel(devices[0]!, "566.14")).toBe(
      "Blackwell · SM 12.0 · Driver 566.14"
    )
    expect(
      formatHardwareDiagnosticCallout({
        diagnosticCode: "windows_driver_update_required",
        driverVersion: "566.14",
        smMajor: 12
      })?.text
    ).toContain("570+")

    const HostMsg = UiSchema.TaggedEnum({ Noop: {} })
    const HardwareCardHost = Html.component({
      name: "HardwareCardHost",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: HostMsg
    }).make({
      init: () => ({}),
      update: {
        Noop: ($) => $.model
      },
      view: (h) =>
        SettingsLocalHardwareCard(h, {
          supported: false,
          temporarilyBlocked: true,
          verdict: "LM_HW_DRIVER_TOO_OLD",
          reason:
            "NVIDIA GeForce RTX 5090 has NVIDIA driver 566.14, but Qwen4 35B-A3B requires driver 570+ for Blackwell (SM 12.0+).",
          backend: "cuda",
          systemRamGB: 64,
          driverVersion: "566.14",
          cudaDriverFloorOk: false,
          diagnosticCode: "windows_driver_update_required",
          devices,
          onReprobe: HostMsg.Noop(),
          bootstrapEnabled: true,
          bootstrapStatusText: "Compact Inkling ready · Qwen4 Q4_K_M 48%",
          onToggleBootstrap: () => HostMsg.Noop()
        })
    })

    const rendered = await Effect.runPromise(HtmlServer.renderToHtml(HardwareCardHost, {}))
    expect(rendered.html).toContain('data-testid="local-hw-reprobe-btn"')
    expect(rendered.html).toContain("Re-probe Hardware")
    expect(rendered.html).toContain('data-testid="local-hw-device-vram-0"')
    expect(rendered.html).toContain("23.2 / 32.0 GB VRAM free")
    expect(rendered.html).toContain("Secondary iGPU (excluded)")
    expect(rendered.html).toContain('data-testid="local-hw-diagnostic-banner"')
    expect(rendered.html).toContain("requires driver 570+ for Blackwell")
    expect(rendered.html).toContain('data-testid="local-model-bootstrap-switch"')
    expect(rendered.html).toContain('data-testid="local-model-bootstrap-status"')
    expect(rendered.html).toContain("Compact Inkling ready · Qwen4 Q4_K_M 48%")
  })
})
