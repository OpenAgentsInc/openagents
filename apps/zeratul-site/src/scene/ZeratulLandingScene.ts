import {
  ZK_FONT_BODY,
  ZK_FONT_BODY_MED,
  ZK_FONT_BODY_SEMI,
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
  ZK_FONT_PROSE,
  ZK_FONT_TITLE,
  ZK_ICO_ARROW_UP,
  ZK_ICO_BOLT,
  ZK_ICO_CHECK_CIRCLE,
  ZK_ICO_COMMAND,
  ZK_ICO_GIT_BRANCH,
  ZK_ICO_MIC,
  ZK_ICO_SHIELD,
  ZK_ICO_SPARKLE,
  ZK_ICO_TERMINAL,
  ZK_R_2XL,
  ZK_R_LG,
  ZK_R_MD,
  ZK_R_PILL,
  ZK_R_SM,
  ZK_R_XL,
  ZK_THEME_NAMES,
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
  stepIdx: number
  runtime: ZeratulRuntimeId
  effortLevel: number
  profile: ZeratulProfileId
  promptPreset: number
  voiceActive: boolean
  operatorNumber: number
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
  readonly initialTheme: ZeronThemeId
  readonly initialFrosted: boolean
  readonly initialRuntime: ZeratulRuntimeId
}): ZeratulLandingState {
  const runtime = opts.initialRuntime
  const profile: ZeratulProfileId = "balanced"
  const effortLevel = 4
  const promptPreset = 0
  return {
    themeId: opts.initialTheme,
    frosted: opts.initialFrosted,
    stepIdx: 2,
    runtime,
    effortLevel,
    profile,
    promptPreset,
    voiceActive: false,
    operatorNumber: 42,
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
    fps: 60,
    instances: 0,
    glyphs: 0
  }
}

export interface ZeratulSceneActions {
  readonly setTheme: (t: ZeronThemeId) => void
  readonly setFrosted: (f: boolean) => void
  readonly scrollTo: (y: number) => void
  readonly runServerRoutePreview: () => void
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

  // Subtle ambient top aura on dark/psionic themes
  const maxW = Math.min(vw - 48, 1100)
  const colX = Math.round((vw - maxW) * 0.5)

  // Track section anchors for jump navigation
  const navY = 0
  const heroDocY = 76
  const runtimeDocY = 532
  const benchDocY = 1138
  const accessDocY = 1528

  const sy = (docY: number) => docY - scrollY

  // =========================================================================
  // SECTION 1: HERO BANNER
  // =========================================================================
  {
    const y0 = sy(heroDocY)
    const heroH = 316

    // Outer frosted hero card
    if (pal.frosted) {
      ctx.glass(colX, y0, maxW, heroH, ZK_R_2XL, pal.surfaceBase, pal.border, pal.shadowMd)
    } else {
      ctx.boxShadow(colX, y0, maxW, heroH, ZK_R_2XL, pal.surfaceBase, pal.border, 1, pal.shadowMd)
    }

    // Procedural ASCII/Decode GPU shader field inside hero with crisp elliptical clear zone
    ctx.asciiField(
      colX + 2,
      y0 + 2,
      maxW - 4,
      heroH - 4,
      ZK_R_2XL - 2,
      zkAlpha(pal.accent, pal.isLight ? 0.24 : 0.2),
      maxW * 0.34,
      118
    )

    // Left hero content
    const hx = colX + 34
    const hy = y0 + 28
    ctx.pillBadge({
      x: hx,
      y: hy,
      label: "Psionic Agent · System-One Coding",
      tone: "accent",
      dot: true
    })

    ctx.textIn(hx, hy + 38, 48, ZK_FONT_DISPLAY, pal.textPrimary, "Zeratul. Code at reflex speed.")
    ctx.textIn(
      hx,
      hy + 96,
      24,
      ZK_FONT_PROSE,
      pal.textSecondary,
      "Compiles 1K–4K micro-contexts in 2.18 ms on Metal 4 via Zealot-96M."
    )
    ctx.textIn(
      hx,
      hy + 122,
      24,
      ZK_FONT_PROSE,
      pal.textSecondary,
      "Runs bit-exact edits in Tassadar VM; escalates to Neon & Carbon only when needed."
    )

    // CTA Row
    const ctaY = hy + 168
    const w1 = ctx.button({
      id: "hero:access",
      x: hx,
      y: ctaY,
      h: 38,
      label: "Request early access",
      variant: "primary",
      iconId: ZK_ICO_SPARKLE,
      onClick: () => actions.scrollTo(accessDocY - 72)
    })
    const w2 = ctx.button({
      id: "hero:runtime",
      x: hx + w1 + 12,
      y: ctaY,
      h: 38,
      label: "Configure runtime",
      variant: "secondary",
      iconId: ZK_ICO_BOLT,
      onClick: () => actions.scrollTo(runtimeDocY - 72)
    })

    // Keyboard hints
    const kbdX = hx + w1 + w2 + 32
    if (kbdX + 180 < colX + maxW - 340) {
      const kw1 = ctx.kbdChip(kbdX, ctaY + 9, "T")
      ctx.textIn(kbdX + kw1 + 6, ctaY + 9, 20, ZK_FONT_CAPTION, pal.textTertiary, "Theme")
      const kbdX2 = kbdX + kw1 + 58
      const kw2 = ctx.kbdChip(kbdX2, ctaY + 9, "F")
      ctx.textIn(kbdX2 + kw2 + 6, ctaY + 9, 20, ZK_FONT_CAPTION, pal.textTertiary, "Frosted")
    }

    // Bottom live stack ribbon inside hero
    ctx.box(hx, hy + 228, Math.min(620, maxW - 410), 1, 0, pal.borderSubtle)
    ctx.textIn(
      hx,
      hy + 240,
      18,
      ZK_FONT_MONO_XS,
      pal.textTertiary,
      "Coalesce + Effuse SSR  ·  Coax zeron_ui.wgsl + zeron_glyph.wgsl  ·  Zero React"
    )

    // Right live GPU Telemetry card inside hero
    const cardW = Math.min(336, Math.max(260, maxW * 0.31))
    const cardX = colX + maxW - cardW - 28
    const cardY = y0 + 26
    const cardH = heroH - 52
    ctx.box(cardX, cardY, cardW, cardH, ZK_R_XL, pal.surfaceSunken, pal.border, 1)

    ctx.textIn(cardX + 16, cardY + 14, 16, ZK_FONT_LABEL_SEMI, pal.textTertiary, "LIVE COAX GPU KERNEL")
    ctx.pillBadge({
      x: cardX + cardW - 92,
      y: cardY + 11,
      h: 22,
      label: state.backend === "webgpu" ? "WebGPU" : "Canvas2D",
      tone: state.backend === "webgpu" ? "success" : "warning",
      dot: true
    })

    // Live animated GPU shader trio: AgentLoader 5x3, Subagent 3x3, Spinner
    const shY = cardY + 48
    ctx.box(cardX + 16, shY, cardW - 32, 62, ZK_R_LG, pal.surfaceBase, pal.borderSubtle, 1)
    ctx.agentLoader(cardX + 30, shY + 18, 26, false, pal.accentInk)
    ctx.textIn(cardX + 66, shY + 14, 16, ZK_FONT_CAPTION_MED, pal.textPrimary, "AgentLoader 5x3")
    ctx.textIn(cardX + 66, shY + 32, 14, ZK_FONT_MONO_XS, pal.textTertiary, "ZK_KIND_FX6 · mode 0")
    ctx.spinner(cardX + cardW - 50, shY + 19, 24, 0, pal.accentInk)

    // VoiceWave live GPU visualizer
    const vwY = shY + 72
    ctx.box(cardX + 16, vwY, cardW - 32, 54, ZK_R_LG, pal.surfaceBase, pal.borderSubtle, 1)
    ctx.voiceWave(cardX + 28, vwY + 11, 112, 32, state.voiceActive ? 0.95 : 0.48, pal.accent)
    ctx.textIn(cardX + 150, vwY + 10, 16, ZK_FONT_CAPTION_MED, pal.textPrimary, "VoiceWave SDF")
    ctx.textIn(cardX + 150, vwY + 28, 14, ZK_FONT_MONO_XS, pal.textTertiary, "120Hz · zero-alloc")

    // Live GPU counters
    const statY = vwY + 66
    ctx.textIn(cardX + 16, statY, 16, ZK_FONT_MONO_XS, pal.textSecondary, `slabs: ${state.instances || 180}`)
    ctx.textIn(cardX + 116, statY, 16, ZK_FONT_MONO_XS, pal.textSecondary, `glyphs: ${state.glyphs || 940}`)
    ctx.textRight(cardX + cardW - 16, statY, 16, ZK_FONT_MONO_XS, pal.successInk, `${state.fps} fps`)
  }

  // 4 Hero Metric Stat Cards with live ZK_KIND_RING progress gauges
  {
    const yStat = sy(heroDocY + 332)
    const gap = 14
    const cardW = (maxW - gap * 3) / 4
    const stats: ReadonlyArray<{
      readonly val: string
      readonly label: string
      readonly sub: string
      readonly progress: number
      readonly color: V4
    }> = [
      {
        val: "2.18 ms",
        label: "Zealot-96M Metal 4",
        sub: "4,418 probes/s packed",
        progress: 0.94,
        color: pal.accentInk
      },
      {
        val: "91.7%",
        label: "DayToDay-24 Pass@1",
        sub: "22/24 clean-room verified",
        progress: 0.917,
        color: pal.successInk
      },
      {
        val: "3.73x",
        label: "Lower GA API Cost",
        sub: "$4.22 vs $15.73 bare Neon",
        progress: 0.86,
        color: pal.infoInk
      },
      {
        val: "640/640",
        label: "Tassadar Bit-Exact",
        sub: "< 1 ms forkable cowfs",
        progress: 1.0,
        color: pal.warningInk
      }
    ]

    for (let i = 0; i < stats.length; i++) {
      const s = stats[i]!
      const sx = colX + i * (cardW + gap)
      if (pal.frosted) {
        ctx.glass(sx, yStat, cardW, 92, ZK_R_XL, pal.settingsCard, pal.border, pal.shadowSm)
      } else {
        ctx.box(sx, yStat, cardW, 92, ZK_R_XL, pal.settingsCard, pal.border, 1)
      }
      ctx.ring(sx + 16, yStat + 24, 42, s.progress, 3.2, s.color, pal.secondaryBg)
      ctx.textIn(sx + 72, yStat + 16, 24, ZK_FONT_H1, pal.textPrimary, s.val)
      ctx.textIn(sx + 72, yStat + 44, 16, ZK_FONT_CAPTION_MED, pal.textSecondary, s.label)
      ctx.textIn(sx + 72, yStat + 62, 14, ZK_FONT_LABEL, pal.textTertiary, s.sub)
    }
  }

  // =========================================================================
  // SECTION 2: ONBOARDING & SETTINGS — "CHOOSE YOUR RUNTIME" (1:1 FROM SCREENSHOT!)
  // =========================================================================
  {
    const y0 = sy(runtimeDocY)
    ctx.sectionLabel(
      colX,
      y0,
      "ONBOARDING & SETTINGS — HERO, STEPS (DOT=6, LONG=20), 2PX ACCENT OPTION CARDS & PROVIDER METERS"
    )

    const winY = y0 + 24
    const winH = 548
    if (pal.frosted) {
      ctx.glass(colX, winY, maxW, winH, ZK_R_2XL, pal.surfaceBase, pal.border, pal.shadowLg)
    } else {
      ctx.boxShadow(colX, winY, maxW, winH, ZK_R_2XL, pal.surfaceBase, pal.border, 1, pal.shadowLg)
    }

    // Window Chrome Bar (42px)
    ctx.box(colX, winY + 42, maxW, 1, 0, pal.borderSubtle)
    // Traffic light dots
    ctx.box(colX + 16, winY + 16, 10, 10, ZK_R_PILL, zkHex(255, 95, 86, 0.9))
    ctx.box(colX + 34, winY + 16, 10, 10, ZK_R_PILL, zkHex(255, 189, 46, 0.9))
    ctx.box(colX + 52, winY + 16, 10, 10, ZK_R_PILL, zkHex(39, 201, 63, 0.9))
    ctx.textIn(colX + 78, winY, 42, ZK_FONT_BODY_MED, pal.textPrimary, "Onboarding & Settings")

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

    // Left Column (640px exact measure matching Zeron Gallery!)
    const lx = colX + 28
    const lw = Math.min(640, maxW - 416)
    let cy = winY + 62

    // Steps indicator (DOT=6, LONG=20, gap=6)
    let stepX = lx
    for (let si = 0; si < 5; si++) {
      const act = si === state.stepIdx
      const reached = si <= state.stepIdx
      const sw = act ? 20 : 6
      ctx.box(
        stepX,
        cy + 4,
        sw,
        6,
        ZK_R_PILL,
        reached ? pal.textPrimary : pal.borderStrong
      )
      ctx.hit(`step:${si}`, stepX - 3, cy, sw + 6, 16, `Step ${si + 1}`, () => {
        state.stepIdx = si
      })
      stepX += sw + 6
    }
    cy += 24

    // StepHeader Hero
    const stepMeta = STEP_META[state.stepIdx] ?? STEP_META[2]
    ctx.textIn(lx, cy, 16, ZK_FONT_LABEL_SEMI, pal.accentInk, stepMeta.eyebrow)
    ctx.textIn(lx, cy + 18, 34, ZK_FONT_TITLE, pal.textPrimary, stepMeta.title)
    ctx.textIn(
      lx,
      cy + 54,
      20,
      ZK_FONT_BODY,
      pal.textSecondary,
      "Switch between local Metal weights and OpenAgents Cloud at any time."
    )
    cy += 88

    // 2x2 Interactive OptionCards (2px accent ring when chosen)
    const ocGap = 14
    const ocW = (lw - ocGap) * 0.5
    const ocH = 78
    for (let oi = 0; oi < RUNTIME_OPTIONS.length; oi++) {
      const opt = RUNTIME_OPTIONS[oi]!
      const col = oi % 2
      const row = Math.floor(oi / 2)
      const ox = lx + col * (ocW + ocGap)
      const oy = cy + row * (ocH + 12)
      ctx.optionCard({
        id: `runtime:${opt.id}`,
        x: ox,
        y: oy,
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

    // Settings Group (measure 640, row 52, r=12) + ProviderCard usage meters
    ctx.textIn(
      lx,
      cy,
      16,
      ZK_FONT_LABEL,
      pal.textTertiary,
      "SETTINGS GROUP (MEASURE 640, ROW 52) & PROVIDER CARD USAGE METERS"
    )
    cy += 22
    const sgH = 170
    ctx.box(lx, cy, lw, sgH, ZK_R_XL, pal.settingsCard, pal.settingsEdge, 1)

    // Row 1: Frosted glass surfaces Switch
    ctx.box(lx + 16, cy + 14, 28, 28, ZK_R_LG, pal.secondaryBg)
    ctx.icon(lx + 22, cy + 20, 16, ZK_ICO_SPARKLE, pal.textSecondary)
    ctx.textIn(lx + 56, cy + 10, 18, ZK_FONT_BODY_MED, pal.textPrimary, "Frosted glass surfaces")
    ctx.textIn(
      lx + 56,
      cy + 29,
      16,
      ZK_FONT_CAPTION,
      pal.textTertiary,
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

    ctx.box(lx + 16, cy + 56, lw - 32, 1, 0, pal.borderSubtle)

    // Row 2: ProviderCard + 5h & 7d usage meters
    ctx.box(lx + 16, cy + 70, 32, 32, ZK_R_PILL, pal.secondaryBg)
    ctx.icon(lx + 24, cy + 78, 16, ZK_ICO_BOLT, pal.accentInk)
    ctx.textIn(lx + 60, cy + 68, 18, ZK_FONT_BODY_MED, pal.textPrimary, "OpenAgents API · Pro")
    ctx.textIn(lx + 60, cy + 87, 16, ZK_FONT_CAPTION, pal.textTertiary, "Resets in 3h 18m")

    const meterW = Math.min(200, lw * 0.34)
    const meterX = lx + lw - meterW - 18
    ctx.usageMeterRow({
      x: meterX,
      y: cy + 68,
      w: meterW,
      label: "5h",
      pct: activeRt.meter5h,
      color: pal.accent
    })
    ctx.usageMeterRow({
      x: meterX,
      y: cy + 88,
      w: meterW,
      label: "7d",
      pct: activeRt.meter7d,
      color: pal.warningInk
    })

    ctx.box(lx + 16, cy + 116, lw - 32, 1, 0, pal.borderSubtle)

    // Row 3: Default permission mode -> Allow all
    ctx.textIn(lx + 16, cy + 124, 18, ZK_FONT_BODY_MED, pal.textPrimary, "Default permission mode")
    ctx.textIn(
      lx + 16,
      cy + 143,
      16,
      ZK_FONT_CAPTION,
      pal.textTertiary,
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

    // Right Column inside Window: Live `z1` System-One Trace & Stackable ZCT1 Cartridges
    const rx = lx + lw + 22
    const rw = colX + maxW - rx - 24
    const ry = winY + 62

    // Sunken Terminal Card
    const termH = 264
    ctx.box(rx, ry, rw, termH, ZK_R_XL, pal.surfaceSunken, pal.border, 1)
    ctx.icon(rx + 14, ry + 14, 15, ZK_ICO_TERMINAL, pal.accentInk)
    ctx.textIn(rx + 36, ry + 12, 18, ZK_FONT_MONO_SM, pal.textPrimary, "z1 · System-One Trace")
    ctx.agentLoader(rx + rw - 38, ry + 14, 18, true, pal.successInk)
    ctx.box(rx + 12, ry + 40, rw - 24, 1, 0, pal.borderSubtle)

    const traceLines: ReadonlyArray<{ readonly tag: string; readonly body: string; readonly col: V4 }> = [
      { tag: "R1", body: "S1 select   2.1ms  zealot-96m", col: pal.accentInk },
      { tag: "R2", body: "S1 probe    1.8ms  ZCT1 flag-sec", col: pal.synFunction },
      { tag: "R3", body: "vm exec     0.4ms  /dev/tassadar", col: pal.synType },
      { tag: "R4", body: "S1 apply    9.3ms  dragoon-300m", col: pal.synKeyword },
      { tag: "R5", body: "S1 verify  14.6ms  ALLOW_STOP", col: pal.successInk },
      { tag: "->", body: `${activeRt.traceModel} · ${activeRt.traceCost}`, col: pal.textPrimary }
    ]
    for (let ti = 0; ti < traceLines.length; ti++) {
      const line = traceLines[ti]!
      const ly = ry + 54 + ti * 30
      if (ti === 4) {
        ctx.box(rx + 10, ly - 3, rw - 20, 24, ZK_R_SM, pal.successWash)
      }
      ctx.textIn(rx + 16, ly, 18, ZK_FONT_MONO_XS, pal.textTertiary, line.tag)
      ctx.textIn(rx + 46, ly, 18, ZK_FONT_MONO_XS, line.col, line.body)
    }

    // Orthogonal ZCT1 Cartridges Stack (interactive toggles)
    const zctY = ry + termH + 16
    const zctH = winH - (zctY - winY) - 20
    ctx.box(rx, zctY, rw, zctH, ZK_R_XL, pal.settingsCard, pal.settingsEdge, 1)
    ctx.textIn(
      rx + 16,
      zctY + 12,
      16,
      ZK_FONT_LABEL_SEMI,
      pal.textTertiary,
      "ORTHOGONAL ZCT1 CARTRIDGES (89–90 DEG)"
    )
    const activeCount = CARTRIDGE_NAMES.filter((c) => state.cartridges[c]).length
    ctx.textRight(
      rx + rw - 16,
      zctY + 12,
      16,
      ZK_FONT_MONO_XS,
      pal.accentInk,
      `${activeCount}/${CARTRIDGE_NAMES.length} loaded`
    )

    for (let ci = 0; ci < CARTRIDGE_NAMES.length; ci++) {
      const name = CARTRIDGE_NAMES[ci]!
      const cCol = ci % 2
      const cRow = Math.floor(ci / 2)
      const cx = rx + 16 + cCol * ((rw - 32) * 0.5)
      const cyRow = zctY + 42 + cRow * 32
      ctx.checkboxRow({
        id: `cartridge:${name}`,
        x: cx,
        y: cyRow,
        checked: Boolean(state.cartridges[name]),
        label: name.replace("oa.zealot.", ""),
        onToggle: () => {
          state.cartridges[name] = !state.cartridges[name]
        }
      })
    }
    ctx.textIn(
      rx + 16,
      zctY + zctH - 28,
      16,
      ZK_FONT_CAPTION,
      pal.textTertiary,
      "Zero interference · Null(U) rank-16 superposition"
    )
  }

  // =========================================================================
  // SECTION 3: EFFORT SHADER FIELD & PUBLISHED GA BENCHMARK CHART
  // =========================================================================
  {
    const y0 = sy(benchDocY)
    ctx.sectionLabel(
      colX,
      y0,
      "SYSTEM-ONE / SYSTEM-TWO EFFORT SHADER (ZK_KIND_EFFORT) & PUBLISHED GA COST CHART (ZK_KIND_FX7)"
    )
    const cardY = y0 + 24
    const cardH = 336
    const leftW = Math.round(maxW * 0.45)
    const rightW = maxW - leftW - 18
    const rightX = colX + leftW + 18

    // Left Card: Effort Slider Shader Field
    if (pal.frosted) {
      ctx.glass(colX, cardY, leftW, cardH, ZK_R_2XL, pal.surfaceBase, pal.border, pal.shadowMd)
    } else {
      ctx.box(colX, cardY, leftW, cardH, ZK_R_2XL, pal.surfaceBase, pal.border, 1)
    }

    const efX = colX + 24
    const efW = leftW - 48
    const efColor = zkEffortColor(state.effortLevel, pal.isLight)
    const efDens = zkEffortDensity(state.effortLevel)

    ctx.textIn(efX, cardY + 20, 24, ZK_FONT_H2, pal.textPrimary, "Adaptive Reasoning Effort")
    ctx.textIn(
      efX,
      cardY + 46,
      18,
      ZK_FONT_CAPTION,
      pal.textSecondary,
      "Live Coax procedural density shader — click any level to steer escalation."
    )

    // Real ZK_KIND_EFFORT GPU shader canvas + crisp scrim pill for razor-sharp readability
    ctx.effortField(efX, cardY + 78, efW, 118, ZK_R_XL, state.effortLevel)
    const scrimBg = pal.isLight ? zkHex(255, 255, 255, 0.88) : zkHex(12, 12, 15, 0.82)
    ctx.box(efX + 12, cardY + 90, 290, 62, ZK_R_LG, scrimBg, pal.borderSubtle, 1)
    ctx.textIn(
      efX + 24,
      cardY + 96,
      24,
      ZK_FONT_H1,
      pal.textPrimary,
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

    // 7 clickable effort buttons
    const btnGap = 6
    const btnW = (efW - btnGap * 6) / 7
    for (let li = 0; li < EFFORT_LABELS.length; li++) {
      const bx = efX + li * (btnW + btnGap)
      const by = cardY + 212
      const active = state.effortLevel === li
      const col = zkEffortColor(li, pal.isLight)
      ctx.box(
        bx,
        by,
        btnW,
        34,
        ZK_R_MD,
        active ? zkAlpha(col, 0.24) : pal.secondaryBg,
        active ? col : pal.border,
        active ? 1.5 : 1
      )
      ctx.textCenter(
        bx,
        by,
        btnW,
        34,
        ZK_FONT_CAPTION_MED,
        active ? pal.textPrimary : pal.textSecondary,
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

    // Bottom effort specs strip
    ctx.box(efX, cardY + 266, efW, 48, ZK_R_LG, pal.surfaceSunken, pal.borderSubtle, 1)
    ctx.textIn(efX + 14, cardY + 274, 16, ZK_FONT_MONO_XS, pal.textTertiary, "ROUTER CARTRIDGE")
    ctx.textIn(
      efX + 14,
      cardY + 292,
      16,
      ZK_FONT_MONO_SM,
      pal.textPrimary,
      "oa.zealot.route-agy.v2  (conformal abstention)"
    )

    // Right Card: Published GA Cost & Pass@1 Chart (ZK_KIND_FX7 mode 4 AA line segments)
    if (pal.frosted) {
      ctx.glass(rightX, cardY, rightW, cardH, ZK_R_2XL, pal.surfaceBase, pal.border, pal.shadowMd)
    } else {
      ctx.box(rightX, cardY, rightW, cardH, ZK_R_2XL, pal.surfaceBase, pal.border, 1)
    }

    const cx = rightX + 24
    const cw = rightW - 48
    ctx.textIn(cx, cardY + 20, 24, ZK_FONT_H2, pal.textPrimary, "DayToDay-24 Clean-Room GA Spend")
    ctx.textIn(
      cx,
      cardY + 46,
      18,
      ZK_FONT_CAPTION,
      pal.textSecondary,
      "Cumulative published Google GA On-Demand USD across 24 real engineering tasks."
    )

    // Legend pills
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

    // Chart plot area
    const plotX = cx + 44
    const plotY = cardY + 114
    const plotW = cw - 54
    const plotH = 166
    ctx.box(plotX, plotY, plotW, plotH, ZK_R_LG, pal.surfaceSunken, pal.borderSubtle, 1)

    // Horizontal gridlines ($0, $5, $10, $15)
    const ticks = ["$16", "$12", "$8", "$4", "$0"]
    for (let ti = 0; ti < ticks.length; ti++) {
      const gy = plotY + (ti / (ticks.length - 1)) * plotH
      ctx.box(plotX, gy, plotW, 1, 0, pal.borderSubtle)
      ctx.textRight(plotX - 8, gy - 8, 16, ZK_FONT_MONO_XS, pal.textTertiary, ticks[ti]!)
    }

    // Cumulative USD curves (9 milestones across tasks 1..24)
    const neonUsd = [0.42, 1.85, 3.6, 5.9, 8.2, 10.4, 12.1, 13.9, 15.73]
    const zeratulUsd = [0.0, 0.31, 0.78, 1.29, 1.82, 2.38, 2.95, 3.58, 4.22]
    const maxUsd = 16.0

    const ptAt = (arr: ReadonlyArray<number>, i: number): readonly [number, number] => {
      const px = plotX + 10 + (i / (arr.length - 1)) * (plotW - 20)
      const py = plotY + plotH - 6 - (arr[i]! / maxUsd) * (plotH - 14)
      return [px, py]
    }

    for (let i = 0; i < neonUsd.length - 1; i++) {
      const [x0, yA] = ptAt(neonUsd, i)
      const [x1, yB] = ptAt(neonUsd, i + 1)
      ctx.chartSeg(x0, yA, x1, yB, 2.4, pal.warningInk)
    }
    for (let i = 0; i < zeratulUsd.length - 1; i++) {
      const [x0, yA] = ptAt(zeratulUsd, i)
      const [x1, yB] = ptAt(zeratulUsd, i + 1)
      ctx.chartSeg(x0, yA, x1, yB, 2.8, pal.accentInk)
    }
    // End dots
    const [nx, ny] = ptAt(neonUsd, neonUsd.length - 1)
    ctx.box(nx - 4, ny - 4, 8, 8, ZK_R_PILL, pal.warningInk)
    const [zx, zy] = ptAt(zeratulUsd, zeratulUsd.length - 1)
    ctx.box(zx - 4.5, zy - 4.5, 9, 9, ZK_R_PILL, pal.accentInk)

    // Footnote
    ctx.textIn(
      cx,
      cardY + 296,
      18,
      ZK_FONT_MONO_XS,
      pal.textTertiary,
      "Published GA: Neon $3/$0.15/$15 · Carbon $4/$0.20/$20 per 1M"
    )
  }

  // =========================================================================
  // SECTION 4: MEMBER CARD (5:7 HOLOGRAPHIC TWILIGHT SKY) + LIVE COMPOSER
  // =========================================================================
  {
    const y0 = sy(accessDocY)
    ctx.sectionLabel(
      colX,
      y0,
      "FOUNDING OPERATOR MEMBER CARD (ZK_KIND_FX7 HOLO SKY) & LIVE COALESCING COMPOSER"
    )
    const rowY = y0 + 24

    // Left: Exact 300x420 5:7 Zeron MemberCard
    const mcW = 300
    const mcH = 420
    ctx.memberSky(colX, rowY, mcW, mcH, ZK_R_2XL, state.operatorNumber * 0.13)

    // Top badges on twilight sky (light ink)
    ctx.textIn(colX + 20, rowY + 18, 16, ZK_FONT_LABEL_SEMI, [1, 1, 1, 0.85], "OPENAGENTS · ZERATUL")
    ctx.box(colX + mcW - 30, rowY + 21, 8, 8, ZK_R_PILL, zkHex(64, 206, 151, 1))
    ctx.agentLoader(colX + 20, rowY + 52, 24, false, [1, 1, 1, 0.92])
    ctx.textIn(colX + 54, rowY + 50, 26, ZK_FONT_H2, [1, 1, 1, 0.96], "System-One")

    // Bottom warm paper region (`#f1efe8`) -> crisp dark ink (`#1b1b1d`)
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
      `Effort: ${EFFORT_LABELS[state.effortLevel]}  ·  Allow all`
    )
    ctx.box(colX + 20, rowY + 384, mcW - 40, 1, 0, zkHex(0, 0, 0, 0.12))
    ctx.textIn(colX + 20, rowY + 392, 16, ZK_FONT_MONO_XS, darkMuted, "Coax GPU · Metal 4 / WebGPU")

    ctx.hit("member:cycle", colX, rowY, mcW, mcH, "Cycle operator pass seed", () => {
      state.operatorNumber = ((state.operatorNumber + 37) % 999) + 1
    })

    // Right: Interactive Coalesce/Effuse Composer & Live Route Simulator
    const cx = colX + mcW + 24
    const cw = maxW - mcW - 24
    if (pal.frosted) {
      ctx.glass(cx, rowY, cw, mcH, ZK_R_2XL, pal.surfaceBase, pal.border, pal.shadowMd)
    } else {
      ctx.box(cx, rowY, cw, mcH, ZK_R_2XL, pal.surfaceBase, pal.border, 1)
    }

    const px = cx + 26
    const pw = cw - 52
    ctx.textIn(
      px,
      rowY + 20,
      16,
      ZK_FONT_LABEL_SEMI,
      pal.accentInk,
      "LIVE EFFUSE + COALESCE ENDPOINT · POST /api/zeratul/route-preview"
    )
    ctx.textIn(px, rowY + 40, 30, ZK_FONT_H1, pal.textPrimary, "Preview 4-way hybrid routing")

    // ReAnchor Profile Segmented Control
    const profiles: ReadonlyArray<{ readonly id: ZeratulProfileId; readonly label: string }> = [
      { id: "frugal", label: "Frugal" },
      { id: "balanced", label: "Balanced" },
      { id: "max-speed", label: "Max-Speed" }
    ]
    const segW = 294
    const segY = rowY + 78
    ctx.box(px, segY, segW, 34, ZK_R_LG, pal.surfaceSunken, pal.borderSubtle, 1)
    for (let pi = 0; pi < profiles.length; pi++) {
      const p = profiles[pi]!
      const sw = (segW - 8) / 3
      const sx = px + 4 + pi * sw
      const active = state.profile === p.id
      if (active) {
        ctx.boxShadow(sx, segY + 4, sw, 26, ZK_R_MD, pal.segmentedThumb, pal.border, 1, pal.shadowSm)
      }
      ctx.textCenter(
        sx,
        segY + 4,
        sw,
        26,
        ZK_FONT_CAPTION_MED,
        active ? pal.textPrimary : pal.textSecondary,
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

    // Prompt Preset Pills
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
        active ? pal.accent : pal.border,
        active ? 1.5 : 1
      )
      ctx.textIn(
        qx + 12,
        preY + 13,
        18,
        ZK_FONT_CAPTION_MED,
        active ? pal.textPrimary : pal.textSecondary,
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

    // Frosted Composer Island
    const compY = preY + 58
    const compH = 92
    ctx.glass(px, compY, pw, compH, ZK_R_2XL, pal.composerBg, pal.composerEdge, pal.shadowMd)
    const activePrompt = PROMPT_PRESETS[state.promptPreset] ?? PROMPT_PRESETS[0]
    ctx.textIn(px + 18, compY + 16, 22, ZK_FONT_BODY, pal.textPrimary, activePrompt.prompt)

    // Composer bottom action strip
    const caY = compY + 50
    ctx.pillBadge({
      x: px + 16,
      y: caY + 4,
      h: 24,
      label: `z1 · ${state.profile}`,
      tone: "neutral"
    })

    // Mic toggle + live VoiceWave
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

    // Live Route Receipt Card
    const recY = compY + compH + 14
    const recH = 98
    ctx.box(px, recY, pw, recH, ZK_R_XL, pal.surfaceSunken, pal.border, 1)
    const rec = state.routeReceipt
    ctx.icon(px + 14, recY + 14, 16, ZK_ICO_CHECK_CIRCLE, pal.successInk)
    ctx.textIn(px + 36, recY + 13, 18, ZK_FONT_MONO_SM, pal.accentInk, rec.tier)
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
      pal.textPrimary,
      `${rec.model}  ·  ${rec.latencyMs} ms  ·  ${rec.gaUsd} GA`
    )
    ctx.textIn(px + 16, recY + 62, 16, ZK_FONT_CAPTION, pal.textSecondary, rec.verdict)
    ctx.textRight(
      px + pw - 16,
      recY + 62,
      16,
      ZK_FONT_MONO_XS,
      pal.textTertiary,
      rec.cartridges.join(" · ")
    )

    // Bottom quick buttons inside card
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
    ctx.box(colX, fy, maxW, 1, 0, pal.borderSubtle)
    ctx.textIn(
      colX,
      fy + 16,
      18,
      ZK_FONT_CAPTION,
      pal.textTertiary,
      "Zeratul Teaser  ·  Coalesce + Effuse + Single-Source Coax WGSL  ·  Zeron GPU Kit v0.3.39"
    )
    ctx.textRight(
      colX + maxW,
      fy + 16,
      18,
      ZK_FONT_MONO_XS,
      pal.textTertiary,
      "OpenAgents  ·  100% WebGPU / Coax"
    )
  }

  // =========================================================================
  // STICKY FROSTED TOP CHROME BAR (LAYER 3 — ALWAYS ON TOP!)
  // =========================================================================
  ctx.withLayer(3, () => {
    const barH = 56
    const barFill: V4 = [pal.window[0], pal.window[1], pal.window[2], pal.frosted ? 0.96 : 1]
    ctx.glass(0, navY, vw, barH, 0, barFill, pal.borderSubtle, pal.shadowSm)
    ctx.box(0, barH - 1, vw, 1, 0, pal.borderSubtle)

    // Left brand mark
    ctx.agentLoader(colX, 18, 20, false, pal.accentInk)
    ctx.textIn(colX + 28, 12, 32, ZK_FONT_H2, pal.textPrimary, "Zeratul")
    ctx.pillBadge({
      x: colX + 102,
      y: 16,
      h: 24,
      label: "Zeron GPU v0.3.39",
      tone: "neutral"
    })

    // Center jump navigation (only when wide enough)
    if (maxW >= 900) {
      let nx = colX + 258
      const navItems = [
        { id: "nav:overview", label: "Overview", y: 0 },
        { id: "nav:runtime", label: "Runtime", y: runtimeDocY - 72 },
        { id: "nav:bench", label: "Benchmarks", y: benchDocY - 72 },
        { id: "nav:access", label: "Access", y: accessDocY - 72 }
      ]
      for (const item of navItems) {
        const bw = ctx.button({
          id: item.id,
          x: nx,
          y: 13,
          h: 30,
          label: item.label,
          variant: "ghost",
          onClick: () => actions.scrollTo(item.y)
        })
        nx += bw + 4
      }
    }

    // Right Theme & Frosted Bar (1:1 match to top-right bar of the user's screenshot!)
    const themes: ReadonlyArray<ZeronThemeId> = [0, 1, 2, 3]
    const frostedBtnW = 74
    const frostedX = colX + maxW - frostedBtnW
    ctx.button({
      id: "topbar:frosted",
      x: frostedX,
      y: 13,
      w: frostedBtnW,
      h: 30,
      label: "Frosted",
      variant: "secondary",
      active: state.frosted,
      onClick: () => actions.setFrosted(!state.frosted)
    })

    // Theme pills right to left
    let tx = frostedX - 10
    for (let i = themes.length - 1; i >= 0; i--) {
      const tid = themes[i]!
      const label = ZK_THEME_NAMES[tid]
      const w = Math.ceil(ctx.measureText(ZK_FONT_CAPTION_MED, label) + 20)
      tx -= w
      ctx.button({
        id: `topbar:theme:${tid}`,
        x: tx,
        y: 13,
        w,
        h: 30,
        label,
        variant: "ghost",
        active: state.themeId === tid,
        onClick: () => actions.setTheme(tid)
      })
      tx -= 4
    }
  })

  // Scrollbar track hint on right edge
  const totalHeight = Math.max(vh, footerDocY + 60)
  if (totalHeight > vh + 8) {
    ctx.withLayer(3, () => {
      const trackTop = 64
      const trackH = vh - 76
      const thumbH = Math.max(36, (vh / totalHeight) * trackH)
      const ratio = scrollY / Math.max(1, totalHeight - vh)
      const thumbY = trackTop + ratio * (trackH - thumbH)
      ctx.box(vw - 8, thumbY, 4, thumbH, ZK_R_PILL, pal.borderStrong)
    })
  }

  return totalHeight
}
