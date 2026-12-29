import {
  ZK_FONT_BODY,
  ZK_FONT_BODY_MED,
  ZK_FONT_CAPTION,
  ZK_FONT_CAPTION_MED,
  ZK_FONT_DISPLAY,
  ZK_FONT_H1,
  ZK_FONT_H2,
  ZK_FONT_HEADING,
  ZK_FONT_LABEL,
  ZK_FONT_LABEL_SEMI,
  ZK_FONT_MONO,
  ZK_FONT_MONO_SM,
  ZK_FONT_MONO_XS,
  ZK_FONT_TITLE,
  ZK_ICO_ARROW_UP,
  ZK_ICO_BOLT,
  ZK_ICO_CHECK,
  ZK_ICO_CHECK_CIRCLE,
  ZK_ICO_CHEVRON_LEFT,
  ZK_ICO_COMMAND,
  ZK_ICO_DOTS,
  ZK_ICO_FILE_CODE,
  ZK_ICO_FOLDER,
  ZK_ICO_GIT_BRANCH,
  ZK_ICO_MIC,
  ZK_ICO_PLUS,
  ZK_ICO_SETTINGS,
  ZK_ICO_SHIELD,
  ZK_ICO_SPARKLE,
  ZK_ICO_TERMINAL,
  ZK_R_2XL,
  ZK_R_LG,
  ZK_R_MD,
  ZK_R_PILL,
  ZK_R_SM,
  ZK_R_XL,
  ZK_THEME_PSIONIC_UNN,
  type V4,
  type ZeronFrameBuilder,
  type ZeronThemeId,
  zkAlpha,
  zkEffortColor,
  zkEffortDensity,
  zkHex
} from "@openagentsinc/coalesce-zeron-gpu"
import {
  evaluateZeratulRoutePreview,
  type ZeratulProfileId,
  type ZeratulRoutePreviewReceipt,
  type ZeratulRuntimeId
} from "../shared/pageSchema.ts"

export interface ZeratulLandingState {
  themeId: ZeronThemeId
  frosted: boolean
  desktopTab: "session" | "runtime" | "diff"
  mobileTab: "session" | "voice" | "runtime"
  stepIdx: number
  runtime: ZeratulRuntimeId
  effortLevel: number
  profile: ZeratulProfileId
  promptPreset: number
  voiceActive: boolean
  operatorNumber: number
  installCopiedUntil: number
  cartridges: Record<string, boolean>
  routeReceipt: ZeratulRoutePreviewReceipt
  routeSource: "local" | "effuse-api"
  routeBusy: boolean
  backend: "webgpu" | "canvas2d"
  fps: number
  instances: number
  glyphs: number
}

const RUNTIME_OPTIONS: ReadonlyArray<{
  readonly id: ZeratulRuntimeId
  readonly title: string
  readonly subtitle: string
  readonly meta: string
  readonly iconId: number
  readonly meter5h: number
  readonly meter7d: number
  readonly traceCost: string
  readonly traceModel: string
}> = [
  {
    id: "local-metal",
    title: "Local Metal GPU",
    subtitle: "Zero latency, private PQ4A weights.",
    meta: "$0.00/turn · 2.18 ms Metal 4",
    iconId: ZK_ICO_BOLT,
    meter5h: 0.14,
    meter7d: 0.28,
    traceCost: "$0.00",
    traceModel: "PQ4A · Metal 4"
  },
  {
    id: "openagents-cloud",
    title: "OpenAgents Cloud",
    subtitle: "Gemini 4 Neon & Carbon via API.",
    meta: "$0.176/task · 91.7% Pass@1",
    iconId: ZK_ICO_SPARKLE,
    meter5h: 0.62,
    meter7d: 0.86,
    traceCost: "$0.176",
    traceModel: "Neon + Carbon"
  },
  {
    id: "hybrid-routing",
    title: "Hybrid Routing",
    subtitle: "Local drafts with frontier escalation.",
    meta: "3.73x lower published GA cost",
    iconId: ZK_ICO_GIT_BRANCH,
    meter5h: 0.38,
    meter7d: 0.54,
    traceCost: "$0.112",
    traceModel: "PQ4A -> Neon"
  },
  {
    id: "air-gapped-tee",
    title: "Air-gapped TEE",
    subtitle: "Confidential H100 ZDR enclave.",
    meta: "0 bytes retained · Attested",
    iconId: ZK_ICO_SHIELD,
    meter5h: 0.24,
    meter7d: 0.41,
    traceCost: "$0.00",
    traceModel: "H100 ZDR TEE"
  }
]

const STEP_META = [
  { eyebrow: "STEP 1 OF 5 · REFLEX", title: "Mount Zealot-96M encoders" },
  { eyebrow: "STEP 2 OF 5 · CARTRIDGES", title: "Stack orthogonal ZCT1 heads" },
  { eyebrow: "STEP 3 OF 5 · WORKSPACE", title: "Choose your runtime" },
  { eyebrow: "STEP 4 OF 5 · SANDBOX", title: "Bind /dev/tassadar VM" },
  { eyebrow: "STEP 5 OF 5 · FEDERATION", title: "Configure System-Two budget" }
] as const

const EFFORT_LABELS = ["None", "Min", "Low", "Med", "High", "XHigh", "Max"] as const

const PROMPT_PRESETS = [
  {
    title: "Audit 12-file concurrency race",
    prompt: "Scan packages/agent for timer leaks, patch fiber teardown, verify tear DST."
  },
  {
    title: "Port Coax SDF shader to WGSL",
    prompt: "Compile zeron_ui.coax to Metal + SPIR-V + WGSL and verify zero-NaN forall."
  },
  {
    title: "Forensics on 359-turn runaway loop",
    prompt: "Attribute Vigenere loop regressions across ATIF trace and isolate root diff."
  }
] as const

const CARTRIDGE_NAMES = [
  "oa.zealot.evidence",
  "oa.zealot.flag-sec",
  "oa.zealot.metaattn",
  "oa.zealot.verify",
  "oa.zealot.route-agy",
  "/dev/tassadar"
] as const

export function createInitialZeratulState(opts: {
  readonly initialRuntime: ZeratulRuntimeId
}): ZeratulLandingState {
  const runtime = opts.initialRuntime
  const profile: ZeratulProfileId = "balanced"
  const effortLevel = 4
  const promptPreset = 0
  return {
    themeId: ZK_THEME_PSIONIC_UNN,
    frosted: true,
    desktopTab: "session",
    mobileTab: "session",
    stepIdx: 2,
    runtime,
    effortLevel,
    profile,
    promptPreset,
    voiceActive: true,
    operatorNumber: 42,
    installCopiedUntil: 0,
    cartridges: {
      "oa.zealot.evidence": true,
      "oa.zealot.flag-sec": true,
      "oa.zealot.metaattn": true,
      "oa.zealot.verify": true,
      "oa.zealot.route-agy": true,
      "/dev/tassadar": true
    },
    routeReceipt: evaluateZeratulRoutePreview({
      runtime,
      profile,
      effortLevel,
      promptPreset
    }),
    routeSource: "local",
    routeBusy: false,
    backend: "canvas2d",
    fps: 120,
    instances: 0,
    glyphs: 0
  }
}

export interface ZeratulSceneActions {
  readonly setFrosted: (f: boolean) => void
  readonly scrollTo: (y: number) => void
  readonly runServerRoutePreview: () => void
  readonly copyInstallCmd: () => void
}

// UNN atmospheric deep-navy / cerulean / ice-cyan card wallpaper
function drawUnnWallpaperPanel(
  ctx: ZeronFrameBuilder,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  variant: "center" | "right"
): void {
  const base = variant === "center" ? zkHex(13, 33, 68, 1) : zkHex(16, 30, 66, 1)
  const rim = zkHex(107, 195, 216, 0.22)
  ctx.box(x, y, w, h, r, base, rim, 1)

  // Clip inner atmospheric UNN light layers inside the rounded card
  ctx.withClip([x + 1, y + 1, x + w - 1, y + h - 1], () => {
    // Coax wallpaper shader (subtle ordered dither between UNN cobalt & ice-cyan)
    const c0 = variant === "center" ? zkHex(26, 74, 146, 0.65) : zkHex(34, 62, 138, 0.62)
    const c1 = variant === "center" ? zkHex(107, 195, 216, 0.58) : zkHex(86, 166, 214, 0.52)
    ctx.wallpaper(x, y, w, h, r, 0, c0, c1)

    // Soft UNN cyan/cobalt top-left and bottom-right ambient wash
    ctx.box(
      x - w * 0.1,
      y - h * 0.1,
      w * 0.72,
      h * 0.52,
      w * 0.35,
      zkHex(107, 195, 216, variant === "center" ? 0.18 : 0.13)
    )
    ctx.box(
      x + w * 0.35,
      y + h * 0.45,
      w * 0.85,
      h * 0.65,
      w * 0.35,
      zkHex(38, 86, 178, 0.22)
    )
    // Subtle dark vignette near edges for depth behind floating hardware
    ctx.glass(x, y, w, h, r, zkHex(6, 16, 34, 0.16), rim, [0, 0, 0, 0])
  })
}

export function renderZeratulLandingFrame(
  ctx: ZeronFrameBuilder,
  state: ZeratulLandingState,
  actions: ZeratulSceneActions
): number {
  const pal = ctx.pal
  const vw = ctx.vw
  const vh = ctx.vh
  const scrollY = ctx.scrollY

  // UNN accent constants
  const unnBg = zkHex(3, 6, 11, 1) // #03060b
  const unnWindowBg = zkHex(7, 14, 26, 0.96) // #070e1a
  const unnPaneBg = zkHex(5, 10, 20, 0.98)
  const unnCyan = zkHex(107, 195, 216, 1) // #6bc3d8
  const unnIce = zkHex(180, 232, 248, 1)
  const unnMuted = zkHex(130, 156, 184, 1)
  const unnBorder = zkHex(107, 195, 216, 0.18)
  const unnGreen = zkHex(64, 214, 156, 1)
  const unnRed = zkHex(244, 118, 124, 1)
  const unnAmber = zkHex(245, 186, 78, 1)

  const sy = (docY: number) => docY - scrollY

  // =========================================================================
  // ABOVE-THE-FOLD: 3-PANEL FULL-VIEWPORT BENTO HERO (100% STRUCTURAL MATCH)
  // =========================================================================
  const pad = 10
  const heroH = Math.max(660, vh - pad * 2)
  const heroTop = sy(pad)

  const leftW = Math.max(304, Math.round(vw * 0.255))
  const rightW = Math.max(280, Math.round(vw * 0.245))
  const centerX = leftW + pad
  const centerW = Math.max(480, vw - leftW - rightW - pad * 3)
  const rightX = centerX + centerW + pad

  // Below-the-fold anchor
  const runtimeDocY = heroH + pad * 2 + 44
  const benchDocY = runtimeDocY + 608
  const accessDocY = benchDocY + 392

  // -------------------------------------------------------------------------
  // PANEL 1 (LEFT): MINIMAL EDITORIAL HERO ANCHORED AT BOTTOM-LEFT
  // -------------------------------------------------------------------------
  {
    ctx.box(0, heroTop - pad, leftW, heroH + pad * 2, 0, unnBg)

    const lx = 30
    // Subtle top-left UNN status micro-badge
    ctx.pillBadge({
      x: lx,
      y: heroTop + 20,
      h: 24,
      label: state.backend === "webgpu" ? "UNN · WebGPU · Coax" : "UNN · Coax GPU",
      tone: "accent",
      dot: true
    })

    // Bottom-anchored brand block (exact vertical rhythm of reference)
    const bottomAnchorY = heroTop + heroH - 40
    const iconsY = bottomAnchorY - 18
    const buttonsY = iconsY - 66
    const headlineY = buttonsY - 148
    const squircleY = headlineY - 76

    // Glowing UNN Squircle App Icon (56x56, r=14)
    ctx.boxShadow(
      lx,
      squircleY,
      56,
      56,
      14,
      zkHex(15, 38, 72, 1),
      zkHex(127, 216, 255, 0.55),
      1.5,
      [22, 6, 0.5, 0.14]
    )
    ctx.withClip([lx + 1, squircleY + 1, lx + 55, squircleY + 55], () => {
      ctx.wallpaper(
        lx,
        squircleY,
        56,
        56,
        14,
        0,
        zkHex(24, 92, 168, 0.9),
        zkHex(127, 224, 248, 0.95)
      )
      ctx.box(lx, squircleY, 56, 56, 14, zkHex(6, 16, 34, 0.28))
    })
    ctx.agentLoader(lx + 14, squircleY + 14, 28, false, [1, 1, 1, 0.96])

    // 3-line Display Headline (`Meet Zeratul.` / `The reflex,` / `GPU agent.`)
    ctx.textIn(lx, headlineY, 44, ZK_FONT_DISPLAY, [0.95, 0.98, 1.0, 1], "Meet Zeratul.")
    ctx.textIn(lx, headlineY + 44, 44, ZK_FONT_DISPLAY, unnMuted, "The sovereign,")
    ctx.textIn(lx, headlineY + 88, 44, ZK_FONT_DISPLAY, unnMuted, "reflex agent.")

    // Primary Pill (`↓ Install`) + Secondary Glass Pill (`Docs`)
    const copied = performance.now() < state.installCopiedUntil
    const installW = 136
    ctx.boxShadow(
      lx,
      buttonsY,
      installW,
      42,
      ZK_R_PILL,
      copied ? unnCyan : [0.95, 0.98, 1.0, 1],
      [0, 0, 0, 0],
      0,
      pal.shadowMd
    )
    ctx.icon(lx + 18, buttonsY + 13, 16, copied ? ZK_ICO_CHECK : ZK_ICO_BOLT, zkHex(3, 6, 11, 1))
    ctx.textIn(
      lx + 40,
      buttonsY,
      42,
      ZK_FONT_HEADING,
      zkHex(3, 6, 11, 1),
      copied ? "Copied!" : "Install"
    )
    ctx.hit("left:install", lx, buttonsY, installW, 42, "Copy install command", () => {
      actions.copyInstallCmd()
    })

    const docsX = lx + installW + 12
    const docsW = 86
    const docsHover = ctx.isHover("left:docs")
    ctx.box(
      docsX,
      buttonsY,
      docsW,
      42,
      ZK_R_PILL,
      docsHover ? zkHex(18, 38, 66, 0.9) : zkHex(11, 23, 42, 0.85),
      unnBorder,
      1
    )
    ctx.textCenter(docsX, buttonsY, docsW, 42, ZK_FONT_HEADING, unnIce, "Docs")
    ctx.hit("left:docs", docsX, buttonsY, docsW, 42, "Scroll to architecture & runtime", () => {
      actions.scrollTo(runtimeDocY - 18)
    })

    // Subtle command hint when copied
    if (copied) {
      ctx.textIn(
        lx,
        buttonsY + 46,
        16,
        ZK_FONT_MONO_XS,
        unnCyan,
        "npm i -g psionic-code && psionic --agent zeratul"
      )
    }

    // Bottom 5 crisp platform SDF icons (macOS/Desktop, Mobile, Terminal, Metal 4, Cloud TEE)
    const platIcons = [ZK_ICO_TERMINAL, ZK_ICO_BOLT, ZK_ICO_GIT_BRANCH, ZK_ICO_SHIELD, ZK_ICO_SPARKLE]
    for (let i = 0; i < platIcons.length; i++) {
      ctx.icon(lx + i * 32, iconsY, 17, platIcons[i]!, zkHex(130, 156, 184, 0.65))
    }
  }

  // -------------------------------------------------------------------------
  // PANEL 2 (CENTER): UNN WALLPAPER CARD + FLOATING DESKTOP WINDOW + DOCK
  // -------------------------------------------------------------------------
  {
    drawUnnWallpaperPanel(ctx, centerX, heroTop, centerW, heroH, 18, "center")

    // Clip floating macOS window strictly inside center panel so right panes bleed cleanly at edge!
    ctx.withClip([centerX, heroTop, centerX + centerW, heroTop + heroH], () => {
      const winX = centerX + Math.max(38, Math.round(centerW * 0.085))
      const winY = heroTop + Math.max(54, Math.round(heroH * 0.115))
      const winH = Math.min(heroH - 178, 592)
      const winW = centerW + 140 // Intentionally bleeds ~90px past center card's right edge like reference!

      // Main macOS Window Shell
      ctx.boxShadow(
        winX,
        winY,
        winW,
        winH,
        14,
        unnWindowBg,
        zkHex(127, 216, 255, 0.24),
        1,
        [44, 18, 0.68, 0.08]
      )

      // Window Titlebar (42px)
      ctx.box(winX, winY + 42, winW, 1, 0, unnBorder)
      ctx.box(winX + 16, winY + 16, 11, 11, ZK_R_PILL, zkHex(255, 95, 86, 0.95))
      ctx.box(winX + 35, winY + 16, 11, 11, ZK_R_PILL, zkHex(255, 189, 46, 0.95))
      ctx.box(winX + 54, winY + 16, 11, 11, ZK_R_PILL, zkHex(39, 201, 63, 0.95))

      ctx.icon(winX + 82, winY + 14, 14, ZK_ICO_TERMINAL, unnCyan)
      ctx.textIn(winX + 102, winY + 6, 16, ZK_FONT_CAPTION_MED, [0.93, 0.97, 1, 1], "openagents")
      ctx.textIn(winX + 102, winY + 21, 14, ZK_FONT_LABEL, unnMuted, "Zeratul Studio")

      // Interactive Window Tabs matching reference pill tabs!
      const tabs: ReadonlyArray<{
        readonly id: ZeratulLandingState["desktopTab"]
        readonly label: string
        readonly iconId: number
        readonly w: number
      }> = [
        { id: "session", label: "Zeratul · z1", iconId: ZK_ICO_SPARKLE, w: 124 },
        { id: "runtime", label: "Allow all", iconId: ZK_ICO_BOLT, w: 108 },
        { id: "diff", label: "Git Diff · +18", iconId: ZK_ICO_GIT_BRANCH, w: 126 }
      ]
      let tabX = winX + 196
      for (const tab of tabs) {
        const active = state.desktopTab === tab.id
        ctx.box(
          tabX,
          winY + 8,
          tab.w,
          26,
          ZK_R_LG,
          active ? zkHex(24, 52, 88, 0.95) : zkHex(12, 25, 46, 0.72),
          active ? unnCyan : unnBorder,
          active ? 1.2 : 1
        )
        ctx.icon(tabX + 9, winY + 14, 14, tab.iconId, active ? unnCyan : unnMuted)
        ctx.textIn(
          tabX + 28,
          winY + 8,
          26,
          ZK_FONT_CAPTION_MED,
          active ? [0.95, 0.98, 1, 1] : unnMuted,
          tab.label
        )
        ctx.hit(`dtab:${tab.id}`, tabX, winY + 8, tab.w, 26, tab.label, () => {
          state.desktopTab = tab.id
        })
        tabX += tab.w + 8
      }

      // Split geometry inside desktop window
      const mainPaneW = Math.round(centerW * 0.59)
      const splitX = winX + mainPaneW
      const bodyY = winY + 43
      const bodyH = winH - 43

      // Main Left Pane Background
      ctx.box(winX + 1, bodyY, mainPaneW - 1, bodyH - 1, 0, unnPaneBg)
      ctx.box(splitX, bodyY, 1, bodyH, 0, unnBorder)

      if (state.desktopTab === "runtime") {
        // Live interactive Onboarding & Settings right inside the desktop window!
        const px = winX + 22
        const pw = mainPaneW - 44
        ctx.textIn(px, bodyY + 18, 14, ZK_FONT_LABEL_SEMI, unnCyan, "STEP 3 OF 5 · WORKSPACE")
        ctx.textIn(px, bodyY + 34, 30, ZK_FONT_H1, [0.95, 0.98, 1, 1], "Choose your runtime")
        ctx.textIn(
          px,
          bodyY + 66,
          18,
          ZK_FONT_CAPTION,
          unnMuted,
          "Switch between local Metal 4 weights and OpenAgents Cloud at any time."
        )

        const ocW = (pw - 12) * 0.5
        for (let oi = 0; oi < RUNTIME_OPTIONS.length; oi++) {
          const opt = RUNTIME_OPTIONS[oi]!
          const col = oi % 2
          const row = Math.floor(oi / 2)
          ctx.optionCard({
            id: `winrt:${opt.id}`,
            x: px + col * (ocW + 12),
            y: bodyY + 98 + row * 88,
            w: ocW,
            h: 76,
            iconId: opt.iconId,
            title: opt.title,
            subtitle: opt.subtitle,
            selected: state.runtime === opt.id,
            onClick: () => {
              state.runtime = opt.id
              state.routeReceipt = evaluateZeratulRoutePreview({
                runtime: state.runtime,
                profile: state.profile,
                effortLevel: state.effortLevel,
                promptPreset: state.promptPreset
              })
            }
          })
        }

        // Settings group preview
        const sgY = bodyY + 286
        const activeRt =
          RUNTIME_OPTIONS.find((r) => r.id === state.runtime) ?? RUNTIME_OPTIONS[1]!
        ctx.box(px, sgY, pw, 162, ZK_R_XL, pal.settingsCard, unnBorder, 1)
        ctx.textIn(px + 16, sgY + 14, 18, ZK_FONT_BODY_MED, [0.94, 0.98, 1, 1], "Frosted glass surfaces")
        ctx.textIn(px + 16, sgY + 32, 16, ZK_FONT_CAPTION, unnMuted, "UNN translucent floating islands.")
        ctx.switchControl({
          id: "winrt:frosted",
          x: px + pw - 56,
          y: sgY + 16,
          checked: state.frosted,
          label: "Toggle frosted glass",
          onToggle: () => actions.setFrosted(!state.frosted)
        })
        ctx.box(px + 16, sgY + 56, pw - 32, 1, 0, unnBorder)
        ctx.textIn(px + 16, sgY + 68, 18, ZK_FONT_BODY_MED, [0.94, 0.98, 1, 1], "OpenAgents API · Pro")
        ctx.textIn(px + 16, sgY + 86, 16, ZK_FONT_CAPTION, unnMuted, "Resets in 3h 18m")
        ctx.usageMeterRow({
          x: px + pw - 182,
          y: sgY + 68,
          w: 166,
          label: "5h",
          pct: activeRt.meter5h,
          color: unnCyan
        })
        ctx.usageMeterRow({
          x: px + pw - 182,
          y: sgY + 88,
          w: 166,
          label: "7d",
          pct: activeRt.meter7d,
          color: unnAmber
        })
        ctx.box(px + 16, sgY + 114, pw - 32, 1, 0, unnBorder)
        ctx.textIn(px + 16, sgY + 128, 18, ZK_FONT_BODY_MED, [0.94, 0.98, 1, 1], "Default permission mode")
        ctx.pillBadge({
          x: px + pw - 100,
          y: sgY + 125,
          h: 24,
          label: "Allow all",
          tone: "success",
          dot: true
        })
      } else {
        // Default Zeratul System-One Live Coding Session (EXACT structural cadence of reference!)
        ctx.withClip([winX + 1, bodyY, splitX - 8, winY + winH - 1], () => {
        const tx = winX + 18
        const tw = mainPaneW - 36
        let ty = bodyY + 10

        // Pane Header
        ctx.icon(tx, ty + 3, 14, ZK_ICO_SPARKLE, unnCyan)
        ctx.textIn(tx + 20, ty, 20, ZK_FONT_MONO_SM, [0.94, 0.98, 1, 1], "Zeratul")
        ctx.textIn(tx + 78, ty, 20, ZK_FONT_MONO_SM, unnMuted, "~/work/openagents")
        ctx.agentLoader(winX + mainPaneW - 38, ty + 2, 16, false, unnCyan)
        ty += 28

        // Prompt & Reflex Transcript Lines
        ctx.textIn(tx + 4, ty, 16, ZK_FONT_MONO_XS, unnMuted, "└ Read 96 lines (0.4ms · /dev/tassadar)")
        ty += 24
        ctx.textIn(
          tx,
          ty,
          16,
          ZK_FONT_MONO_XS,
          zkHex(184, 210, 236, 0.9),
          "> Compile zeron_ui.coax and wire 120Hz WebGPU."
        )
        ty += 24

        // Agent summary bullet
        ctx.box(tx + 1, ty + 6, 5, 5, ZK_R_PILL, [0.92, 0.96, 1, 0.9])
        ctx.textIn(
          tx + 13,
          ty,
          16,
          ZK_FONT_MONO_XS,
          [0.92, 0.96, 1, 0.95],
          "I'll lower zeron_ui.coax to WGSL and bind it."
        )
        ty += 24

        // Tool 1: Zealot.select
        ctx.box(tx + 1, ty + 6, 5, 5, ZK_R_PILL, unnGreen)
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, [0.94, 0.98, 1, 1], 'Zealot.select("zeron_ui.coax")')
        ty += 17
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, unnMuted, "└ 2.18ms Metal 4 · 3 files matched")
        ty += 22

        // Tool 2: Read
        ctx.box(tx + 1, ty + 6, 5, 5, ZK_R_PILL, unnGreen)
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, [0.94, 0.98, 1, 1], "Read(packages/coalesce-zeron-gpu/src/webgpuHost.ts)")
        ty += 17
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, unnMuted, "└ Read 214 lines · 1.9K micro-context")
        ty += 22

        // Tool 3: Tassadar.update + Inline Green/Red Code Diff!
        ctx.box(tx + 1, ty + 6, 5, 5, ZK_R_PILL, unnGreen)
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, [0.94, 0.98, 1, 1], "Tassadar.update(src/webgpuHost.ts)")
        ty += 17
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, unnMuted, "└ Updated with 18 additions and 3 removals")
        ty += 20

        // Inline Diff Block (green additions + red removal, matching reference!)
        const diffRows: ReadonlyArray<{ readonly num: string; readonly kind: "ctx" | "add" | "del"; readonly code: string }> = [
          { num: "42  ", kind: "ctx", code: "  for (let L = 0; L < 4; L++) {" },
          { num: "43 +", kind: "add", code: "    pass.setPipeline(uiPipeline)" },
          { num: "44 +", kind: "add", code: "    pass.draw(6, slabCount[L], 0, slabStart[L])" },
          { num: "45 +", kind: "add", code: "    pass.setPipeline(glyphPipeline)" },
          { num: "46 -", kind: "del", code: "    quadsF32[o + 8] = q.clipRect[0]" },
          { num: "46 +", kind: "add", code: "    quadsF32[o + 8] = q.color[0] // ABI exact" }
        ]
        for (const dr of diffRows) {
          const rowBg =
            dr.kind === "add"
              ? zkHex(22, 92, 68, 0.36)
              : dr.kind === "del"
                ? zkHex(138, 36, 48, 0.36)
                : zkHex(14, 28, 52, 0.25)
          ctx.box(tx + 10, ty, tw - 14, 18, 2, rowBg)
          ctx.textIn(
            tx + 16,
            ty + 1,
            16,
            ZK_FONT_MONO_XS,
            dr.kind === "add" ? unnGreen : dr.kind === "del" ? unnRed : unnMuted,
            dr.num
          )
          ctx.textIn(
            tx + 54,
            ty + 1,
            16,
            ZK_FONT_MONO_XS,
            dr.kind === "add"
              ? zkHex(174, 242, 214, 1)
              : dr.kind === "del"
                ? zkHex(252, 182, 186, 1)
                : zkHex(180, 204, 228, 0.85),
            dr.code
          )
          ty += 18
        }
        ty += 10

        // Tool 4: Verify
        ctx.box(tx + 1, ty + 6, 5, 5, ZK_R_PILL, unnGreen)
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, [0.94, 0.98, 1, 1], "Verify(pnpm --dir apps/zeratul-site build)")
        ty += 17
        ctx.textIn(tx + 13, ty, 16, ZK_FONT_MONO_XS, unnGreen, "└ ✓ 0 errors (104ms) · 120 fps WebGPU")
        ty += 24

        // Pulsing status line
        const pulse = 0.65 + 0.35 * Math.sin(ctx.timeSec * 4.2)
        ctx.textIn(
          tx,
          ty,
          16,
          ZK_FONT_MONO_XS,
          zkAlpha(unnCyan, pulse),
          "✦ S1 verify ALLOW_STOP  (14.6ms · 54 tok/s · $0.00 GA)"
        )

        // Bottom Composer Box inside Terminal (exact match to reference's `> █` prompt!)
        const inpY = winY + winH - 64
        ctx.box(tx, inpY, tw, 34, ZK_R_MD, zkHex(8, 18, 34, 0.95), unnBorder, 1)
        ctx.textIn(tx + 12, inpY, 34, ZK_FONT_MONO_SM, unnCyan, ">")
        if (Math.floor(ctx.timeSec * 2) % 2 === 0) {
          ctx.box(tx + 26, inpY + 9, 8, 16, 1, [0.95, 0.98, 1, 0.92])
        }
        ctx.textIn(
          tx + 42,
          inpY,
          34,
          ZK_FONT_MONO_XS,
          zkHex(130, 156, 184, 0.6),
          "ask zeratul or click tabs above..."
        )
        ctx.textIn(
          tx + 2,
          inpY + 38,
          16,
          ZK_FONT_MONO_XS,
          unnCyan,
          "» allow all on"
        )
        ctx.textIn(
          tx + 114,
          inpY + 38,
          16,
          ZK_FONT_MONO_XS,
          unnMuted,
          "· scroll for benchmarks & Effuse router"
        )
        })
      }

      // ---------------------------------------------------------------------
      // RIGHT SPLIT PANES INSIDE DESKTOP WINDOW (CLIPPED AT RIGHT CARD EDGE)
      // ---------------------------------------------------------------------
      const rpX = splitX + 1
      const rpW = winW - mainPaneW - 2
      const topPaneH = Math.round(bodyH * 0.56)
      const botPaneY = bodyY + topPaneH

      // Top Right Pane: Zealot-96M Metal 4 Live Stream
      ctx.box(rpX, bodyY, rpW, topPaneH, 0, zkHex(6, 13, 25, 0.96))
      ctx.box(rpX, botPaneY, rpW, 1, 0, unnBorder)
      ctx.icon(rpX + 14, bodyY + 13, 14, ZK_ICO_BOLT, unnCyan)
      ctx.textIn(rpX + 34, bodyY + 10, 20, ZK_FONT_MONO_SM, [0.94, 0.98, 1, 1], "Zealot-96M")
      ctx.textIn(rpX + 118, bodyY + 10, 20, ZK_FONT_MONO_XS, unnMuted, "Metal 4")
      ctx.textIn(rpX + 14, bodyY + 38, 16, ZK_FONT_MONO_XS, unnCyan, "~/openagents feat/zeron-gpu")
      ctx.textIn(rpX + 14, bodyY + 60, 16, ZK_FONT_MONO_XS, unnMuted, "> zealot-serve --feq8")
      ctx.textIn(rpX + 14, bodyY + 86, 16, ZK_FONT_MONO_SM, unnGreen, "ZEALOT v4.11 ready in 2.18ms")
      ctx.textIn(rpX + 14, bodyY + 112, 16, ZK_FONT_MONO_XS, unnIce, "-> Single:  400+ probes/s")
      ctx.textIn(rpX + 14, bodyY + 130, 16, ZK_FONT_MONO_XS, unnIce, "-> Packed:  4,418 probes/s")
      ctx.textIn(rpX + 14, bodyY + 158, 16, ZK_FONT_MONO_XS, unnMuted, "14:24:01 [zct1] evidence OK")
      ctx.textIn(rpX + 14, bodyY + 176, 16, ZK_FONT_MONO_XS, unnMuted, "14:24:01 [zct1] flag-sec OK")
      ctx.textIn(rpX + 14, bodyY + 194, 16, ZK_FONT_MONO_XS, unnMuted, "14:24:02 [zct1] route-agy OK")
      ctx.textIn(rpX + 14, bodyY + 212, 16, ZK_FONT_MONO_XS, unnCyan, "14:24:02 [tass] 640/640 exact")

      // Bottom Right Pane: Hybrid DayToDay-24 Proof
      ctx.box(rpX, botPaneY + 1, rpW, bodyH - topPaneH - 2, 0, zkHex(5, 11, 22, 0.98))
      ctx.textIn(rpX + 14, botPaneY + 12, 20, ZK_FONT_MONO_SM, [0.94, 0.98, 1, 1], "▲ Hybrid · DayToDay-24")
      ctx.textIn(rpX + 14, botPaneY + 40, 16, ZK_FONT_MONO_XS, unnCyan, "~/openagents --hybrid")
      ctx.textIn(rpX + 14, botPaneY + 62, 16, ZK_FONT_MONO_XS, unnMuted, "OpenAgents API · Neon/Carbon")
      ctx.textIn(rpX + 14, botPaneY + 90, 16, ZK_FONT_MONO_XS, [0.94, 0.98, 1, 1], "Verified Clean-Room")
      ctx.textIn(rpX + 18, botPaneY + 110, 16, ZK_FONT_MONO_XS, unnGreen, "✓ Pass@1: 91.7% (22/24)")
      ctx.textIn(rpX + 18, botPaneY + 128, 16, ZK_FONT_MONO_XS, unnGreen, "✓ GA USD: $4.22 vs $15.73")
      ctx.textIn(rpX + 18, botPaneY + 146, 16, ZK_FONT_MONO_XS, unnGreen, "✓ 3.73x cheaper than Neon")
      ctx.textIn(rpX + 18, botPaneY + 164, 16, ZK_FONT_MONO_XS, unnCyan, "✓ Ready on Metal 4 + WebGPU")

      // ---------------------------------------------------------------------
      // FLOATING FROSTED GLASS DOCK (BOTTOM CENTER OF CENTER PANEL)
      // ---------------------------------------------------------------------
      const dockW = 292
      const dockH = 58
      const dockX = centerX + Math.round((centerW - dockW) * 0.5)
      const dockY = heroTop + heroH - dockH - 22
      ctx.glass(
        dockX,
        dockY,
        dockW,
        dockH,
        18,
        zkHex(16, 36, 68, 0.52),
        zkHex(160, 224, 248, 0.28),
        [24, 8, 0.45, 0.12]
      )

      const dockItems: ReadonlyArray<{
        readonly id: string
        readonly iconId: number
        readonly bg: V4
        readonly fg: V4
        readonly active?: boolean
        readonly onClick: () => void
      }> = [
        {
          id: "dock:files",
          iconId: ZK_ICO_FOLDER,
          bg: zkHex(42, 134, 226, 0.95),
          fg: [1, 1, 1, 1],
          onClick: () => {
            state.desktopTab = "diff"
          }
        },
        {
          id: "dock:terminal",
          iconId: ZK_ICO_TERMINAL,
          bg: zkHex(18, 42, 78, 0.96),
          fg: unnIce,
          active: state.desktopTab === "session",
          onClick: () => {
            state.desktopTab = "session"
          }
        },
        {
          id: "dock:zeratul",
          iconId: ZK_ICO_SPARKLE,
          bg: zkHex(107, 195, 216, 0.96),
          fg: zkHex(3, 6, 11, 1),
          active: true,
          onClick: () => {
            state.desktopTab = "session"
          }
        },
        {
          id: "dock:settings",
          iconId: ZK_ICO_SETTINGS,
          bg: zkHex(34, 56, 86, 0.95),
          fg: [0.92, 0.96, 1, 1],
          active: state.desktopTab === "runtime",
          onClick: () => {
            state.desktopTab = state.desktopTab === "runtime" ? "session" : "runtime"
          }
        },
        {
          id: "dock:bench",
          iconId: ZK_ICO_BOLT,
          bg: zkHex(26, 52, 90, 0.95),
          fg: unnCyan,
          onClick: () => actions.scrollTo(benchDocY - 24)
        }
      ]

      for (let di = 0; di < dockItems.length; di++) {
        const item = dockItems[di]!
        const dx = dockX + 14 + di * 54 + (di === 4 ? 10 : 0)
        const dy = dockY + 9
        if (di === 4) {
          ctx.box(dx - 8, dockY + 14, 1, 30, 0, zkHex(160, 224, 248, 0.25))
        }
        ctx.boxShadow(dx, dy, 40, 40, 11, item.bg, zkHex(255, 255, 255, 0.2), 1, pal.shadowSm)
        ctx.icon(dx + 11, dy + 11, 18, item.iconId, item.fg)
        if (item.active) {
          ctx.box(dx + 18, dockY + dockH - 6, 4, 4, ZK_R_PILL, unnIce)
        }
        ctx.hit(item.id, dx, dy, 40, 40, item.id, item.onClick)
      }
    })
  }

  // -------------------------------------------------------------------------
  // PANEL 3 (RIGHT): UNN WALLPAPER CARD + FLOATING TITANIUM IPHONE MOCKUP
  // -------------------------------------------------------------------------
  {
    drawUnnWallpaperPanel(ctx, rightX, heroTop, rightW, heroH, 18, "right")

    const phoneW = Math.min(rightW - 36, 286)
    const phoneH = Math.min(heroH - 110, 576)
    const phoneX = rightX + Math.round((rightW - phoneW) * 0.5)
    const phoneY = heroTop + Math.round((heroH - phoneH) * 0.5)

    // Titanium Metallic Outer Rim + Dark Glass Bezel
    ctx.boxShadow(
      phoneX,
      phoneY,
      phoneW,
      phoneH,
      46,
      zkHex(10, 16, 28, 1),
      zkHex(168, 206, 232, 0.55),
      2,
      [48, 22, 0.68, 0.14]
    )

    // Inner UNN OLED Screen
    const scX = phoneX + 9
    const scY = phoneY + 9
    const scW = phoneW - 18
    const scH = phoneH - 18
    ctx.box(scX, scY, scW, scH, 38, zkHex(5, 10, 20, 1), zkHex(107, 195, 216, 0.14), 1)

    ctx.withClip([scX + 1, scY + 1, scX + scW - 1, scY + scH - 1], () => {
      // iOS Status Bar (`09:41` + Dynamic Island + battery/signal)
      ctx.textIn(scX + 22, scY + 12, 18, ZK_FONT_CAPTION_MED, [0.95, 0.98, 1, 1], "09:41")
      const diW = 78
      ctx.box(scX + Math.round((scW - diW) * 0.5), scY + 10, diW, 22, ZK_R_PILL, [0, 0, 0, 1])
      // Signal bars + battery outline
      const batX = scX + scW - 44
      ctx.box(batX - 18, scY + 21, 3, 5, 1, [0.92, 0.96, 1, 0.9])
      ctx.box(batX - 13, scY + 19, 3, 7, 1, [0.92, 0.96, 1, 0.9])
      ctx.box(batX - 8, scY + 16, 3, 10, 1, [0.92, 0.96, 1, 0.9])
      ctx.box(batX, scY + 16, 20, 10, 3, [0.92, 0.96, 1, 0.92], [1, 1, 1, 0.4], 1)

      // Mobile App Header (`<` · Zeratul · `•••`)
      const mhY = scY + 46
      ctx.box(scX + 14, mhY, 28, 28, ZK_R_PILL, zkHex(16, 34, 62, 0.9), unnBorder, 1)
      ctx.icon(scX + 21, mhY + 7, 14, ZK_ICO_CHEVRON_LEFT, unnIce)

      ctx.box(scX + 50, mhY + 2, 24, 24, 7, zkHex(26, 92, 168, 0.95), zkHex(127, 216, 255, 0.5), 1)
      ctx.icon(scX + 55, mhY + 7, 14, ZK_ICO_SPARKLE, [1, 1, 1, 1])
      ctx.textIn(scX + 80, mhY + 1, 14, ZK_FONT_CAPTION_MED, [0.95, 0.98, 1, 1], "Zeratul · z1")
      ctx.textIn(scX + 80, mhY + 15, 12, ZK_FONT_LABEL, unnMuted, "openagents ∨")

      ctx.box(scX + scW - 42, mhY, 28, 28, ZK_R_PILL, zkHex(16, 34, 62, 0.9), unnBorder, 1)
      ctx.icon(scX + scW - 35, mhY + 7, 14, ZK_ICO_DOTS, unnIce)

      // Mobile Screen Body
      const mbY = mhY + 44
      const mx = scX + 16
      const mw = scW - 32

      if (state.mobileTab === "voice") {
        // Pure-GPU Voice Call / Dictation Mode
        ctx.box(mx, mbY, mw, 168, ZK_R_XL, zkHex(10, 22, 42, 0.9), unnBorder, 1)
        ctx.textCenter(mx, mbY + 18, mw, 16, ZK_FONT_LABEL_SEMI, unnCyan, "ZERATUL VOICE · METAL 4")
        ctx.agentLoader(mx + Math.round((mw - 38) * 0.5), mbY + 48, 38, false, unnCyan)
        ctx.voiceWave(mx + 22, mbY + 106, mw - 44, 34, 0.92, unnIce)
        ctx.textCenter(mx, mbY + 146, mw, 14, ZK_FONT_MONO_XS, unnGreen, "15ms Mimi · On-device .pq8")

        ctx.box(mx, mbY + 184, mw, 94, ZK_R_XL, zkHex(8, 18, 34, 0.85), unnBorder, 1)
        ctx.textIn(mx + 14, mbY + 196, 16, ZK_FONT_CAPTION_MED, [0.95, 0.98, 1, 1], "Live Transcript")
        ctx.textIn(mx + 14, mbY + 218, 16, ZK_FONT_CAPTION, unnIce, '"Run the WebGPU build and')
        ctx.textIn(mx + 14, mbY + 236, 16, ZK_FONT_CAPTION, unnIce, 'verify 120Hz frame timing."')
        ctx.textIn(mx + 14, mbY + 256, 14, ZK_FONT_MONO_XS, unnCyan, "-> S1_LOCAL_FAST ($0.00)")
      } else if (state.mobileTab === "runtime") {
        ctx.textIn(mx, mbY, 14, ZK_FONT_LABEL_SEMI, unnCyan, "ACTIVE RUNTIME")
        for (let i = 0; i < RUNTIME_OPTIONS.length; i++) {
          const opt = RUNTIME_OPTIONS[i]!
          const sel = state.runtime === opt.id
          const ry = mbY + 22 + i * 62
          ctx.box(
            mx,
            ry,
            mw,
            52,
            ZK_R_LG,
            sel ? zkHex(18, 42, 74, 0.95) : zkHex(9, 19, 36, 0.85),
            sel ? unnCyan : unnBorder,
            sel ? 1.5 : 1
          )
          ctx.icon(mx + 12, ry + 18, 16, opt.iconId, sel ? unnCyan : unnMuted)
          ctx.textIn(mx + 36, ry + 10, 16, ZK_FONT_CAPTION_MED, [0.95, 0.98, 1, 1], opt.title)
          ctx.textIn(mx + 36, ry + 28, 14, ZK_FONT_MONO_XS, sel ? unnCyan : unnMuted, opt.traceCost)
          ctx.hit(`mobrt:${opt.id}`, mx, ry, mw, 52, opt.title, () => {
            state.runtime = opt.id
          })
        }
      } else {
        // Default Mobile Live Session Feed (clean, ultra-minimal UNN aesthetic)
        ctx.box(mx, mbY, mw, 86, ZK_R_XL, zkHex(10, 22, 42, 0.86), unnBorder, 1)
        ctx.ring(mx + 14, mbY + 20, 44, 0.94, 3, unnCyan, zkHex(255, 255, 255, 0.08))
        ctx.textIn(mx + 70, mbY + 18, 22, ZK_FONT_H2, [0.95, 0.98, 1, 1], "2.18 ms")
        ctx.textIn(mx + 70, mbY + 42, 16, ZK_FONT_CAPTION, unnMuted, "Zealot-96M reflex")
        ctx.textIn(mx + 70, mbY + 58, 14, ZK_FONT_MONO_XS, unnGreen, "● Allow all · 54 tok/s")

        // Live streaming turn cards
        const mobLines: ReadonlyArray<{ readonly dot: V4; readonly t: string; readonly s: string }> = [
          { dot: unnGreen, t: "Zealot.select", s: "zeron_ui.coax · 2.1ms" },
          { dot: unnCyan, t: "Tassadar.diff", s: "+18 -3 · bit-exact" },
          { dot: unnGreen, t: "Verify build", s: "0 errors · 120 fps" }
        ]
        for (let i = 0; i < mobLines.length; i++) {
          const ml = mobLines[i]!
          const my = mbY + 102 + i * 54
          ctx.box(mx, my, mw, 46, ZK_R_LG, zkHex(8, 18, 34, 0.8), unnBorder, 1)
          ctx.box(mx + 12, my + 19, 7, 7, ZK_R_PILL, ml.dot)
          ctx.textIn(mx + 26, my + 8, 16, ZK_FONT_MONO_XS, [0.94, 0.98, 1, 1], ml.t)
          ctx.textIn(mx + 26, my + 24, 14, ZK_FONT_MONO_XS, unnMuted, ml.s)
        }

        // Subtle live VoiceWave preview strip
        const vwY = mbY + 272
        ctx.box(mx, vwY, mw, 52, ZK_R_XL, zkHex(10, 24, 46, 0.82), unnBorder, 1)
        ctx.voiceWave(mx + 14, vwY + 10, mw - 28, 32, 0.52, unnCyan)
      }

      // Bottom Floating iPhone Glass Pill (4 crisp icon buttons, exact match to reference!)
      const pillW = 148
      const pillH = 36
      const pillX = scX + Math.round((scW - pillW) * 0.5)
      const pillY = scY + scH - pillH - 22
      ctx.glass(
        pillX,
        pillY,
        pillW,
        pillH,
        ZK_R_PILL,
        zkHex(16, 36, 66, 0.82),
        zkHex(127, 216, 255, 0.3),
        pal.shadowMd
      )

      const mobBtns: ReadonlyArray<{
        readonly id: string
        readonly iconId: number
        readonly active: boolean
        readonly onClick: () => void
      }> = [
        {
          id: "mob:session",
          iconId: ZK_ICO_SPARKLE,
          active: state.mobileTab === "session",
          onClick: () => {
            state.mobileTab = "session"
          }
        },
        {
          id: "mob:runtime",
          iconId: ZK_ICO_BOLT,
          active: state.mobileTab === "runtime",
          onClick: () => {
            state.mobileTab = "runtime"
          }
        },
        {
          id: "mob:voice",
          iconId: ZK_ICO_MIC,
          active: state.mobileTab === "voice",
          onClick: () => {
            state.mobileTab = "voice"
          }
        },
        {
          id: "mob:more",
          iconId: ZK_ICO_PLUS,
          active: false,
          onClick: () => actions.scrollTo(accessDocY - 24)
        }
      ]
      for (let bi = 0; bi < mobBtns.length; bi++) {
        const b = mobBtns[bi]!
        const bx = pillX + 10 + bi * 33
        const by = pillY + 4
        if (b.active) {
          ctx.box(bx, by, 28, 28, ZK_R_PILL, zkHex(107, 195, 216, 0.24), unnCyan, 1)
        }
        ctx.icon(bx + 7, by + 7, 14, b.iconId, b.active ? unnIce : unnMuted)
        ctx.hit(b.id, bx, by, 28, 28, b.id, b.onClick)
      }

      // iOS Home Indicator
      ctx.box(scX + Math.round((scW - 96) * 0.5), scY + scH - 9, 96, 4, ZK_R_PILL, zkHex(255, 255, 255, 0.35))
    })
  }

  // =========================================================================
  // BELOW-THE-FOLD (UNN THEME): INTERACTIVE RUNTIME, BENCHMARKS & COMPOSER
  // =========================================================================
  const maxW = Math.min(vw - 64, 1140)
  const colX = Math.round((vw - maxW) * 0.5)

  // Section 2: Onboarding & Settings (UNN)
  {
    const y0 = sy(runtimeDocY)
    ctx.sectionLabel(
      colX,
      y0,
      "ZERATUL WORKSPACE · CHOOSE YOUR RUNTIME & LIVE SYSTEM-ONE TRACE (UNN THEME)"
    )

    const winY = y0 + 24
    const winH = 548
    ctx.glass(colX, winY, maxW, winH, ZK_R_2XL, zkHex(8, 16, 30, 0.92), unnBorder, pal.shadowLg)

    ctx.box(colX, winY + 42, maxW, 1, 0, unnBorder)
    ctx.box(colX + 16, winY + 16, 10, 10, ZK_R_PILL, zkHex(255, 95, 86, 0.9))
    ctx.box(colX + 34, winY + 16, 10, 10, ZK_R_PILL, zkHex(255, 189, 46, 0.9))
    ctx.box(colX + 52, winY + 16, 10, 10, ZK_R_PILL, zkHex(39, 201, 63, 0.9))
    ctx.textIn(colX + 78, winY, 42, ZK_FONT_BODY_MED, [0.94, 0.98, 1, 1], "Onboarding & Settings")

    const activeRt =
      RUNTIME_OPTIONS.find((r) => r.id === state.runtime) ?? RUNTIME_OPTIONS[1]!
    ctx.pillBadge({
      x: colX + maxW - 186,
      y: winY + 9,
      h: 24,
      label: activeRt.title,
      tone: "accent",
      dot: true
    })

    const lx = colX + 28
    const lw = Math.min(640, maxW - 416)
    let cy = winY + 62

    // Steps indicator
    let stepX = lx
    for (let si = 0; si < 5; si++) {
      const act = si === state.stepIdx
      const reached = si <= state.stepIdx
      const sw = act ? 20 : 6
      ctx.box(stepX, cy + 4, sw, 6, ZK_R_PILL, reached ? unnIce : pal.borderStrong)
      ctx.hit(`step:${si}`, stepX - 3, cy, sw + 6, 16, `Step ${si + 1}`, () => {
        state.stepIdx = si
      })
      stepX += sw + 6
    }
    cy += 24

    const stepMeta = STEP_META[state.stepIdx] ?? STEP_META[2]
    ctx.textIn(lx, cy, 16, ZK_FONT_LABEL_SEMI, unnCyan, stepMeta.eyebrow)
    ctx.textIn(lx, cy + 18, 34, ZK_FONT_TITLE, [0.95, 0.98, 1, 1], stepMeta.title)
    ctx.textIn(
      lx,
      cy + 54,
      20,
      ZK_FONT_BODY,
      unnMuted,
      "Switch between local Metal weights and OpenAgents Cloud at any time."
    )
    cy += 88

    const ocGap = 14
    const ocW = (lw - ocGap) * 0.5
    const ocH = 78
    for (let oi = 0; oi < RUNTIME_OPTIONS.length; oi++) {
      const opt = RUNTIME_OPTIONS[oi]!
      const col = oi % 2
      const row = Math.floor(oi / 2)
      ctx.optionCard({
        id: `runtime:${opt.id}`,
        x: lx + col * (ocW + ocGap),
        y: cy + row * (ocH + 12),
        w: ocW,
        h: ocH,
        iconId: opt.iconId,
        title: opt.title,
        subtitle: opt.subtitle,
        meta: opt.meta,
        selected: state.runtime === opt.id,
        onClick: () => {
          state.runtime = opt.id
          state.routeReceipt = evaluateZeratulRoutePreview({
            runtime: state.runtime,
            profile: state.profile,
            effortLevel: state.effortLevel,
            promptPreset: state.promptPreset
          })
          state.routeSource = "local"
        }
      })
    }
    cy += ocH * 2 + 28

    ctx.textIn(
      lx,
      cy,
      16,
      ZK_FONT_LABEL,
      unnMuted,
      "SETTINGS GROUP (MEASURE 640, ROW 52) & PROVIDER CARD USAGE METERS"
    )
    cy += 22
    const sgH = 170
    ctx.box(lx, cy, lw, sgH, ZK_R_XL, pal.settingsCard, unnBorder, 1)

    ctx.box(lx + 16, cy + 14, 28, 28, ZK_R_LG, pal.secondaryBg)
    ctx.icon(lx + 22, cy + 20, 16, ZK_ICO_SPARKLE, unnCyan)
    ctx.textIn(lx + 56, cy + 10, 18, ZK_FONT_BODY_MED, [0.95, 0.98, 1, 1], "Frosted glass surfaces")
    ctx.textIn(
      lx + 56,
      cy + 29,
      16,
      ZK_FONT_CAPTION,
      unnMuted,
      "Translucent menus, composer, and floating islands."
    )
    ctx.switchControl({
      id: "settings:frosted",
      x: lx + lw - 56,
      y: cy + 16,
      checked: state.frosted,
      label: "Toggle frosted glass surfaces",
      onToggle: () => actions.setFrosted(!state.frosted)
    })

    ctx.box(lx + 16, cy + 56, lw - 32, 1, 0, unnBorder)

    ctx.box(lx + 16, cy + 70, 32, 32, ZK_R_PILL, pal.secondaryBg)
    ctx.icon(lx + 24, cy + 78, 16, ZK_ICO_BOLT, unnCyan)
    ctx.textIn(lx + 60, cy + 68, 18, ZK_FONT_BODY_MED, [0.95, 0.98, 1, 1], "OpenAgents API · Pro")
    ctx.textIn(lx + 60, cy + 87, 16, ZK_FONT_CAPTION, unnMuted, "Resets in 3h 18m")

    const meterW = Math.min(200, lw * 0.34)
    const meterX = lx + lw - meterW - 18
    ctx.usageMeterRow({
      x: meterX,
      y: cy + 68,
      w: meterW,
      label: "5h",
      pct: activeRt.meter5h,
      color: unnCyan
    })
    ctx.usageMeterRow({
      x: meterX,
      y: cy + 88,
      w: meterW,
      label: "7d",
      pct: activeRt.meter7d,
      color: unnAmber
    })

    ctx.box(lx + 16, cy + 116, lw - 32, 1, 0, unnBorder)

    ctx.textIn(lx + 16, cy + 124, 18, ZK_FONT_BODY_MED, [0.95, 0.98, 1, 1], "Default permission mode")
    ctx.textIn(
      lx + 16,
      cy + 143,
      16,
      ZK_FONT_CAPTION,
      unnMuted,
      "New sessions run without approval prompts."
    )
    ctx.pillBadge({
      x: lx + lw - 102,
      y: cy + 131,
      h: 24,
      label: "Allow all",
      tone: "success",
      dot: true
    })

    // Right Column: Live `z1` Trace & ZCT1 Cartridges
    const rx = lx + lw + 22
    const rw = colX + maxW - rx - 24
    const ry = winY + 62
    const termH = 264
    ctx.box(rx, ry, rw, termH, ZK_R_XL, unnPaneBg, unnBorder, 1)
    ctx.icon(rx + 14, ry + 14, 15, ZK_ICO_TERMINAL, unnCyan)
    ctx.textIn(rx + 36, ry + 12, 18, ZK_FONT_MONO_SM, [0.95, 0.98, 1, 1], "z1 · System-One Trace")
    ctx.agentLoader(rx + rw - 38, ry + 14, 18, true, unnGreen)
    ctx.box(rx + 12, ry + 40, rw - 24, 1, 0, unnBorder)

    const traceLines: ReadonlyArray<{ readonly tag: string; readonly body: string; readonly col: V4 }> = [
      { tag: "R1", body: "S1 select   2.1ms  zealot-96m", col: unnCyan },
      { tag: "R2", body: "S1 probe    1.8ms  ZCT1 flag-sec", col: unnIce },
      { tag: "R3", body: "vm exec     0.4ms  /dev/tassadar", col: unnAmber },
      { tag: "R4", body: "S1 apply    9.3ms  dragoon-300m", col: pal.synKeyword },
      { tag: "R5", body: "S1 verify  14.6ms  ALLOW_STOP", col: unnGreen },
      { tag: "->", body: `${activeRt.traceModel} · ${activeRt.traceCost}`, col: [0.95, 0.98, 1, 1] }
    ]
    for (let ti = 0; ti < traceLines.length; ti++) {
      const line = traceLines[ti]!
      const ly = ry + 54 + ti * 30
      if (ti === 4) {
        ctx.box(rx + 10, ly - 3, rw - 20, 24, ZK_R_SM, pal.successWash)
      }
      ctx.textIn(rx + 16, ly, 18, ZK_FONT_MONO_XS, unnMuted, line.tag)
      ctx.textIn(rx + 46, ly, 18, ZK_FONT_MONO_XS, line.col, line.body)
    }

    const zctY = ry + termH + 16
    const zctH = winH - (zctY - winY) - 20
    ctx.box(rx, zctY, rw, zctH, ZK_R_XL, pal.settingsCard, unnBorder, 1)
    ctx.textIn(rx + 16, zctY + 12, 16, ZK_FONT_LABEL_SEMI, unnMuted, "ORTHOGONAL ZCT1 CARTRIDGES")
    const activeCount = CARTRIDGE_NAMES.filter((c) => state.cartridges[c]).length
    ctx.textRight(rx + rw - 16, zctY + 12, 16, ZK_FONT_MONO_XS, unnCyan, `${activeCount}/6 loaded`)

    for (let ci = 0; ci < CARTRIDGE_NAMES.length; ci++) {
      const name = CARTRIDGE_NAMES[ci]!
      const cCol = ci % 2
      const cRow = Math.floor(ci / 2)
      ctx.checkboxRow({
        id: `cartridge:${name}`,
        x: rx + 16 + cCol * ((rw - 32) * 0.5),
        y: zctY + 42 + cRow * 32,
        checked: Boolean(state.cartridges[name]),
        label: name.replace("oa.zealot.", ""),
        onToggle: () => {
          state.cartridges[name] = !state.cartridges[name]
        }
      })
    }
    ctx.textIn(rx + 16, zctY + zctH - 28, 16, ZK_FONT_CAPTION, unnMuted, "Null(U) rank-16 superposition")
  }

  // Section 3: Effort Shader Field & Published GA Cost Chart
  {
    const y0 = sy(benchDocY)
    ctx.sectionLabel(
      colX,
      y0,
      "ADAPTIVE EFFORT SHADER (ZK_KIND_EFFORT) & PUBLISHED GA BENCHMARK (ZK_KIND_FX7)"
    )
    const cardY = y0 + 24
    const cardH = 336
    const leftWCard = Math.round(maxW * 0.45)
    const rightWCard = maxW - leftWCard - 18
    const rightXCard = colX + leftWCard + 18

    ctx.glass(colX, cardY, leftWCard, cardH, ZK_R_2XL, zkHex(8, 16, 30, 0.92), unnBorder, pal.shadowMd)

    const efX = colX + 24
    const efW = leftWCard - 48
    const efColor = zkEffortColor(state.effortLevel, false)
    const efDens = zkEffortDensity(state.effortLevel)

    ctx.textIn(efX, cardY + 20, 24, ZK_FONT_H2, [0.95, 0.98, 1, 1], "Adaptive Reasoning Effort")
    ctx.textIn(
      efX,
      cardY + 46,
      18,
      ZK_FONT_CAPTION,
      unnMuted,
      "Live Coax procedural density shader — click any level to steer escalation."
    )

    ctx.effortField(efX, cardY + 78, efW, 118, ZK_R_XL, state.effortLevel)
    ctx.box(efX + 12, cardY + 90, 290, 62, ZK_R_LG, zkHex(5, 11, 22, 0.86), unnBorder, 1)
    ctx.textIn(
      efX + 24,
      cardY + 96,
      24,
      ZK_FONT_H1,
      [0.95, 0.98, 1, 1],
      `Level ${state.effortLevel + 1} · ${EFFORT_LABELS[state.effortLevel]}`
    )
    ctx.textIn(
      efX + 24,
      cardY + 124,
      18,
      ZK_FONT_MONO_SM,
      efColor,
      `density=${efDens.toFixed(2)}  ·  ${
        state.effortLevel <= 2
          ? "S1_LOCAL_FAST ($0.00)"
          : state.effortLevel <= 4
            ? "S1_SURVEY -> NEON"
            : "S2_CARBON_DEEP"
      }`
    )

    const btnGap = 6
    const btnW = (efW - btnGap * 6) / 7
    for (let li = 0; li < EFFORT_LABELS.length; li++) {
      const bx = efX + li * (btnW + btnGap)
      const by = cardY + 212
      const active = state.effortLevel === li
      const col = zkEffortColor(li, false)
      ctx.box(
        bx,
        by,
        btnW,
        34,
        ZK_R_MD,
        active ? zkAlpha(col, 0.24) : pal.secondaryBg,
        active ? col : unnBorder,
        active ? 1.5 : 1
      )
      ctx.textCenter(
        bx,
        by,
        btnW,
        34,
        ZK_FONT_CAPTION_MED,
        active ? [0.96, 0.98, 1, 1] : unnMuted,
        EFFORT_LABELS[li]!
      )
      ctx.hit(`effort:${li}`, bx, by, btnW, 34, `Effort ${EFFORT_LABELS[li]}`, () => {
        state.effortLevel = li
        state.routeReceipt = evaluateZeratulRoutePreview({
          runtime: state.runtime,
          profile: state.profile,
          effortLevel: state.effortLevel,
          promptPreset: state.promptPreset
        })
        state.routeSource = "local"
      })
    }

    ctx.box(efX, cardY + 266, efW, 48, ZK_R_LG, unnPaneBg, unnBorder, 1)
    ctx.textIn(efX + 14, cardY + 274, 16, ZK_FONT_MONO_XS, unnMuted, "ROUTER CARTRIDGE")
    ctx.textIn(
      efX + 14,
      cardY + 292,
      16,
      ZK_FONT_MONO_SM,
      unnIce,
      "oa.zealot.route-agy.v2  (conformal abstention)"
    )

    // Right Card: Published GA Spend AA Chart
    ctx.glass(rightXCard, cardY, rightWCard, cardH, ZK_R_2XL, zkHex(8, 16, 30, 0.92), unnBorder, pal.shadowMd)

    const cx = rightXCard + 24
    const cw = rightWCard - 48
    ctx.textIn(cx, cardY + 20, 24, ZK_FONT_H2, [0.95, 0.98, 1, 1], "DayToDay-24 Clean-Room GA Spend")
    ctx.textIn(
      cx,
      cardY + 46,
      18,
      ZK_FONT_CAPTION,
      unnMuted,
      "Cumulative published Google GA On-Demand USD across 24 real engineering tasks."
    )

    const l1 = ctx.pillBadge({
      x: cx,
      y: cardY + 74,
      h: 24,
      label: "Zeratul Hybrid · $4.22 (91.7%)",
      tone: "accent",
      dot: true
    })
    ctx.pillBadge({
      x: cx + l1 + 10,
      y: cardY + 74,
      h: 24,
      label: "Bare Neon · $15.73 (87.5%)",
      tone: "warning",
      dot: true
    })

    const plotX = cx + 44
    const plotY = cardY + 114
    const plotW = cw - 54
    const plotH = 166
    ctx.box(plotX, plotY, plotW, plotH, ZK_R_LG, unnPaneBg, unnBorder, 1)

    const ticks = ["$16", "$12", "$8", "$4", "$0"]
    for (let ti = 0; ti < ticks.length; ti++) {
      const gy = plotY + (ti / (ticks.length - 1)) * plotH
      ctx.box(plotX, gy, plotW, 1, 0, zkHex(107, 195, 216, 0.1))
      ctx.textRight(plotX - 8, gy - 8, 16, ZK_FONT_MONO_XS, unnMuted, ticks[ti]!)
    }

    const neonUsd = [0.42, 1.85, 3.6, 5.9, 8.2, 10.4, 12.1, 13.9, 15.73]
    const zeratulUsd = [0.0, 0.31, 0.78, 1.29, 1.82, 2.38, 2.95, 3.58, 4.22]
    const maxUsd = 16.0
    const ptAt = (arr: ReadonlyArray<number>, i: number): readonly [number, number] => [
      plotX + 10 + (i / (arr.length - 1)) * (plotW - 20),
      plotY + plotH - 6 - (arr[i]! / maxUsd) * (plotH - 14)
    ]

    for (let i = 0; i < neonUsd.length - 1; i++) {
      const [x0, yA] = ptAt(neonUsd, i)
      const [x1, yB] = ptAt(neonUsd, i + 1)
      ctx.chartSeg(x0, yA, x1, yB, 2.4, unnAmber)
    }
    for (let i = 0; i < zeratulUsd.length - 1; i++) {
      const [x0, yA] = ptAt(zeratulUsd, i)
      const [x1, yB] = ptAt(zeratulUsd, i + 1)
      ctx.chartSeg(x0, yA, x1, yB, 2.8, unnCyan)
    }
    const [nx, ny] = ptAt(neonUsd, neonUsd.length - 1)
    ctx.box(nx - 4, ny - 4, 8, 8, ZK_R_PILL, unnAmber)
    const [zx, zy] = ptAt(zeratulUsd, zeratulUsd.length - 1)
    ctx.box(zx - 4.5, zy - 4.5, 9, 9, ZK_R_PILL, unnCyan)

    ctx.textIn(
      cx,
      cardY + 296,
      18,
      ZK_FONT_MONO_XS,
      unnMuted,
      "Published GA: Neon $3/$0.15/$15 · Carbon $4/$0.20/$20 per 1M"
    )
  }

  // Section 4: MemberCard + Live Effuse Route Preview Composer
  {
    const y0 = sy(accessDocY)
    ctx.sectionLabel(
      colX,
      y0,
      "FOUNDING OPERATOR PASS (ZK_KIND_FX7 HOLO SKY) & LIVE EFFUSE ROUTE PREVIEW"
    )
    const rowY = y0 + 24

    const mcW = 300
    const mcH = 420
    ctx.memberSky(colX, rowY, mcW, mcH, ZK_R_2XL, state.operatorNumber * 0.13)
    ctx.textIn(colX + 20, rowY + 18, 16, ZK_FONT_LABEL_SEMI, [1, 1, 1, 0.85], "OPENAGENTS · ZERATUL")
    ctx.box(colX + mcW - 30, rowY + 21, 8, 8, ZK_R_PILL, unnGreen)
    ctx.agentLoader(colX + 20, rowY + 52, 24, false, [1, 1, 1, 0.92])
    ctx.textIn(colX + 54, rowY + 50, 26, ZK_FONT_H2, [1, 1, 1, 0.96], "System-One")

    const darkInk = zkHex(27, 27, 29, 1)
    const darkMuted = zkHex(27, 27, 29, 0.62)
    const opTag = `#${String(state.operatorNumber).padStart(4, "0")}`
    ctx.textIn(colX + 20, rowY + 280, 16, ZK_FONT_LABEL_SEMI, darkMuted, "FOUNDING OPERATOR PASS")
    ctx.textIn(colX + 20, rowY + 300, 32, ZK_FONT_TITLE, darkInk, opTag)
    ctx.textIn(
      colX + 20,
      rowY + 338,
      18,
      ZK_FONT_BODY_MED,
      darkInk,
      `Runtime: ${RUNTIME_OPTIONS.find((r) => r.id === state.runtime)?.title ?? "OpenAgents Cloud"}`
    )
    ctx.textIn(
      colX + 20,
      rowY + 360,
      16,
      ZK_FONT_MONO_XS,
      darkMuted,
      `Effort: ${EFFORT_LABELS[state.effortLevel]}  ·  UNN Glass`
    )
    ctx.box(colX + 20, rowY + 384, mcW - 40, 1, 0, zkHex(0, 0, 0, 0.12))
    ctx.textIn(colX + 20, rowY + 392, 16, ZK_FONT_MONO_XS, darkMuted, "Coax GPU · Metal 4 / WebGPU")

    ctx.hit("member:cycle", colX, rowY, mcW, mcH, "Cycle operator pass seed", () => {
      state.operatorNumber = ((state.operatorNumber + 37) % 999) + 1
    })

    // Live Effuse Composer
    const cx = colX + mcW + 24
    const cw = maxW - mcW - 24
    ctx.glass(cx, rowY, cw, mcH, ZK_R_2XL, zkHex(8, 16, 30, 0.92), unnBorder, pal.shadowMd)

    const px = cx + 26
    const pw = cw - 52
    ctx.textIn(
      px,
      rowY + 20,
      16,
      ZK_FONT_LABEL_SEMI,
      unnCyan,
      "LIVE EFFUSE + COALESCE ENDPOINT · POST /api/zeratul/route-preview"
    )
    ctx.textIn(px, rowY + 40, 30, ZK_FONT_H1, [0.95, 0.98, 1, 1], "Preview 4-way hybrid routing")

    const profiles: ReadonlyArray<{ readonly id: ZeratulProfileId; readonly label: string }> = [
      { id: "frugal", label: "Frugal" },
      { id: "balanced", label: "Balanced" },
      { id: "max-speed", label: "Max-Speed" }
    ]
    const segW = 294
    const segY = rowY + 78
    ctx.box(px, segY, segW, 34, ZK_R_LG, unnPaneBg, unnBorder, 1)
    for (let pi = 0; pi < profiles.length; pi++) {
      const p = profiles[pi]!
      const sw = (segW - 8) / 3
      const sx = px + 4 + pi * sw
      const active = state.profile === p.id
      if (active) {
        ctx.boxShadow(sx, segY + 4, sw, 26, ZK_R_MD, zkHex(22, 48, 82, 0.95), unnCyan, 1, pal.shadowSm)
      }
      ctx.textCenter(
        sx,
        segY + 4,
        sw,
        26,
        ZK_FONT_CAPTION_MED,
        active ? [0.96, 0.99, 1, 1] : unnMuted,
        p.label
      )
      ctx.hit(`profile:${p.id}`, sx, segY + 4, sw, 26, p.label, () => {
        state.profile = p.id
        state.routeReceipt = evaluateZeratulRoutePreview({
          runtime: state.runtime,
          profile: state.profile,
          effortLevel: state.effortLevel,
          promptPreset: state.promptPreset
        })
        state.routeSource = "local"
      })
    }

    const preY = segY + 46
    const preGap = 10
    const preW = (pw - preGap * 2) / 3
    for (let qi = 0; qi < PROMPT_PRESETS.length; qi++) {
      const preset = PROMPT_PRESETS[qi]!
      const qx = px + qi * (preW + preGap)
      const active = state.promptPreset === qi
      ctx.box(
        qx,
        preY,
        preW,
        44,
        ZK_R_LG,
        active ? pal.accentWash : pal.settingsCard,
        active ? unnCyan : unnBorder,
        active ? 1.5 : 1
      )
      ctx.textIn(
        qx + 12,
        preY + 13,
        18,
        ZK_FONT_CAPTION_MED,
        active ? [0.96, 0.99, 1, 1] : unnMuted,
        preset.title
      )
      ctx.hit(`preset:${qi}`, qx, preY, preW, 44, preset.title, () => {
        state.promptPreset = qi
        state.routeReceipt = evaluateZeratulRoutePreview({
          runtime: state.runtime,
          profile: state.profile,
          effortLevel: state.effortLevel,
          promptPreset: state.promptPreset
        })
        state.routeSource = "local"
      })
    }

    const compY = preY + 58
    const compH = 92
    ctx.glass(px, compY, pw, compH, ZK_R_2XL, pal.composerBg, unnBorder, pal.shadowMd)
    const activePrompt = PROMPT_PRESETS[state.promptPreset] ?? PROMPT_PRESETS[0]
    ctx.textIn(px + 18, compY + 16, 22, ZK_FONT_BODY, [0.95, 0.98, 1, 1], activePrompt.prompt)

    const caY = compY + 50
    ctx.pillBadge({ x: px + 16, y: caY + 4, h: 24, label: `z1 · ${state.profile}`, tone: "neutral" })
    const micX = px + pw - 178
    ctx.button({
      id: "composer:mic",
      x: micX,
      y: caY,
      w: 34,
      h: 32,
      label: "",
      iconId: ZK_ICO_MIC,
      variant: state.voiceActive ? "accent" : "secondary",
      active: state.voiceActive,
      onClick: () => {
        state.voiceActive = !state.voiceActive
      }
    })
    ctx.button({
      id: "composer:run",
      x: micX + 42,
      y: caY,
      w: 122,
      h: 32,
      label: state.routeBusy ? "Routing..." : "Run S1 route",
      iconId: ZK_ICO_ARROW_UP,
      variant: "primary",
      onClick: () => actions.runServerRoutePreview()
    })

    const recY = compY + compH + 14
    const recH = 98
    ctx.box(px, recY, pw, recH, ZK_R_XL, unnPaneBg, unnBorder, 1)
    const rec = state.routeReceipt
    ctx.icon(px + 14, recY + 14, 16, ZK_ICO_CHECK_CIRCLE, unnGreen)
    ctx.textIn(px + 36, recY + 13, 18, ZK_FONT_MONO_SM, unnCyan, rec.tier)
    ctx.pillBadge({
      x: px + pw - 134,
      y: recY + 11,
      h: 22,
      label: state.routeSource === "effuse-api" ? "Effuse HTTP 200" : "Local Preview",
      tone: state.routeSource === "effuse-api" ? "success" : "info",
      dot: true
    })
    ctx.textIn(
      px + 16,
      recY + 40,
      18,
      ZK_FONT_BODY_MED,
      [0.95, 0.98, 1, 1],
      `${rec.model}  ·  ${rec.latencyMs} ms  ·  ${rec.gaUsd} GA`
    )
    ctx.textIn(px + 16, recY + 62, 16, ZK_FONT_CAPTION, unnMuted, rec.verdict)
    ctx.textRight(px + pw - 16, recY + 62, 16, ZK_FONT_MONO_XS, unnMuted, rec.cartridges.join(" · "))

    const ftY = rowY + mcH - 36
    const wMint = ctx.button({
      id: "member:mint",
      x: px,
      y: ftY,
      h: 28,
      label: `Mint next pass (${opTag})`,
      variant: "ghost",
      iconId: ZK_ICO_COMMAND,
      onClick: () => {
        state.operatorNumber = ((state.operatorNumber + 37) % 999) + 1
      }
    })
    ctx.button({
      id: "nav:top",
      x: px + wMint + 8,
      y: ftY,
      h: 28,
      label: "Back to top",
      variant: "ghost",
      onClick: () => actions.scrollTo(0)
    })
  }

  // Footer
  const footerDocY = accessDocY + 474
  {
    const fy = sy(footerDocY)
    ctx.box(colX, fy, maxW, 1, 0, unnBorder)
    ctx.textIn(
      colX,
      fy + 16,
      18,
      ZK_FONT_CAPTION,
      unnMuted,
      "Zeratul · UNN Theme · Coalesce + Effuse + Single-Source Coax WGSL · Zeron GPU Kit v0.3.39"
    )
    ctx.textRight(colX + maxW, fy + 16, 18, ZK_FONT_MONO_XS, unnMuted, "OpenAgents · 100% WebGPU")
  }

  // Subtle right-edge scroll thumb
  const totalHeight = Math.max(vh, footerDocY + 60)
  if (totalHeight > vh + 8 && scrollY > 4) {
    ctx.withLayer(3, () => {
      const trackH = vh - 24
      const thumbH = Math.max(36, (vh / totalHeight) * trackH)
      const ratio = scrollY / Math.max(1, totalHeight - vh)
      const thumbY = 12 + ratio * (trackH - thumbH)
      ctx.box(vw - 7, thumbY, 4, thumbH, ZK_R_PILL, zkHex(107, 195, 216, 0.35))
    })
  }

  return totalHeight
}
