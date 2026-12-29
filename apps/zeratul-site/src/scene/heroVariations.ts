import {
  ZK_FONT_BODY,
  ZK_FONT_CAPTION,
  ZK_FONT_CAPTION_MED,
  ZK_FONT_DISPLAY,
  ZK_FONT_H1,
  ZK_FONT_H2,
  ZK_FONT_HEADING,
  ZK_FONT_LABEL,
  ZK_FONT_MONO_XS,
  ZK_ICO_BOLT,
  ZK_ICO_CHECK,
  ZK_ICO_GIT_BRANCH,
  ZK_ICO_SHIELD,
  ZK_ICO_SPARKLE,
  ZK_ICO_TERMINAL,
  ZK_R_LG,
  ZK_R_PILL,
  ZK_R_XL,
  type V4,
  type ZeronFrameBuilder,
  zkHex
} from "@openagentsinc/coalesce-zeron-gpu"
import type {
  HeroVariantId,
  ZeratulLandingState,
  ZeratulSceneActions
} from "./ZeratulLandingScene.ts"

const UNN_BG = zkHex(3, 6, 11, 1)
const UNN_CYAN = zkHex(107, 195, 216, 1)
const UNN_ICE = zkHex(184, 234, 250, 1)
const UNN_MUTED = zkHex(130, 156, 184, 1)
const UNN_BORDER = zkHex(107, 195, 216, 0.2)
const UNN_GREEN = zkHex(64, 214, 156, 1)

function drawInstallDocsButtons(
  ctx: ZeronFrameBuilder,
  state: ZeratulLandingState,
  actions: ZeratulSceneActions,
  x: number,
  y: number,
  docsTargetY: number
): number {
  const copied = performance.now() < state.installCopiedUntil
  const installW = 132
  ctx.boxShadow(
    x,
    y,
    installW,
    40,
    ZK_R_PILL,
    copied ? UNN_CYAN : [0.96, 0.98, 1.0, 1],
    [0, 0, 0, 0],
    0,
    ctx.pal.shadowMd
  )
  ctx.icon(x + 17, y + 12, 16, copied ? ZK_ICO_CHECK : ZK_ICO_BOLT, UNN_BG)
  ctx.textIn(x + 39, y, 40, ZK_FONT_HEADING, UNN_BG, copied ? "Copied!" : "Install")
  ctx.hit("hero:install", x, y, installW, 40, "Copy install command", () => {
    actions.copyInstallCmd()
  })

  const docsX = x + installW + 10
  const docsW = 84
  const docsHover = ctx.isHover("hero:docs")
  ctx.box(
    docsX,
    y,
    docsW,
    40,
    ZK_R_PILL,
    docsHover ? zkHex(18, 38, 66, 0.92) : zkHex(10, 22, 42, 0.86),
    UNN_BORDER,
    1
  )
  ctx.textCenter(docsX, y, docsW, 40, ZK_FONT_HEADING, UNN_ICE, "Docs")
  ctx.hit("hero:docs", docsX, y, docsW, 40, "Scroll to runtime & specs", () => {
    actions.scrollTo(docsTargetY)
  })
  return installW + 10 + docsW
}

function drawDesktopMockup(
  ctx: ZeronFrameBuilder,
  x: number,
  y: number,
  imgW: number,
  imgH: number
): void {
  const titleH = 30
  const winW = imgW + 2
  const winH = imgH + titleH + 2

  ctx.boxShadow(
    x,
    y,
    winW,
    winH,
    14,
    zkHex(4, 9, 18, 0.98),
    zkHex(92, 220, 255, 0.34),
    1.2,
    [48, 20, 0.78, 0.08]
  )
  ctx.box(x + 1, y + 1, winW - 2, titleH, 13, zkHex(7, 13, 24, 0.98))
  ctx.box(x + 1, y + titleH, winW - 2, 1, 0, zkHex(92, 220, 255, 0.16))
  ctx.box(x + 14, y + 10, 10, 10, ZK_R_PILL, zkHex(255, 95, 86, 0.95))
  ctx.box(x + 30, y + 10, 10, 10, ZK_R_PILL, zkHex(255, 189, 46, 0.95))
  ctx.box(x + 46, y + 10, 10, 10, ZK_R_PILL, zkHex(39, 201, 63, 0.95))
  ctx.textIn(x + 70, y, titleH, ZK_FONT_CAPTION_MED, [0.88, 0.95, 1, 0.9], "Psionic Code Desktop")

  ctx.image("desktop", x + 1, y + titleH + 1, imgW, imgH, {
    r: 10
  })
}

function drawPhoneMockup(
  ctx: ZeronFrameBuilder,
  x: number,
  y: number,
  scW: number,
  scH: number
): void {
  const bezel = 8
  const phoneW = scW + bezel * 2
  const phoneH = scH + bezel * 2
  const outerR = Math.min(44, Math.round(phoneW * 0.16))
  const innerR = Math.max(24, outerR - 7)

  ctx.boxShadow(
    x,
    y,
    phoneW,
    phoneH,
    outerR,
    zkHex(6, 10, 18, 1),
    zkHex(168, 224, 248, 0.58),
    1.8,
    [48, 20, 0.82, 0.15]
  )
  ctx.image("mobile", x + bezel, y + bezel, scW, scH, {
    r: innerR,
    borderColor: zkHex(107, 195, 216, 0.18),
    borderWidth: 1
  })
  // Dynamic Island capsule
  const diW = Math.round(scW * 0.31)
  const diH = Math.max(15, Math.round(scW * 0.075))
  ctx.box(
    x + bezel + Math.round((scW - diW) * 0.5),
    y + bezel + 8,
    diW,
    diH,
    ZK_R_PILL,
    [0, 0, 0, 1]
  )
}

// =========================================================================
// VARIATION 1: "KHALA HORIZON" — Editorial Split Top + Panoramic Dual Stage
// =========================================================================
function renderHeroHorizon(
  ctx: ZeronFrameBuilder,
  state: ZeratulLandingState,
  actions: ZeratulSceneActions,
  heroTop: number,
  heroH: number,
  docsTargetY: number
): void {
  const vw = ctx.vw
  const maxW = Math.min(vw - 48, 1280)
  const colX = Math.round((vw - maxW) * 0.5)

  // Top editorial strip (clean obsidian UNN, y = heroTop + 18 .. + 186)
  const topY = heroTop + 36
  ctx.image("icon", colX, topY + 6, 56, 56, {
    r: 14,
    borderColor: zkHex(96, 220, 255, 0.52),
    borderWidth: 1.2
  })
  ctx.textIn(colX + 74, topY, 44, ZK_FONT_DISPLAY, [0.96, 0.99, 1, 1], "Go Psionic.")
  ctx.textIn(colX + 74, topY + 46, 30, ZK_FONT_H1, UNN_MUTED, "The sovereign coding agent.")

  // Right editorial CTA + install command pill + inline live metrics
  const rightEdge = colX + maxW
  const ctaW = 226
  drawInstallDocsButtons(ctx, state, actions, rightEdge - ctaW, topY + 6, docsTargetY)

  // Subtle CLI snippet pill beside CTA when wide enough
  const cmdW = 248
  const cmdX = rightEdge - ctaW - cmdW - 14
  if (cmdX > colX + 430) {
    ctx.box(cmdX, topY + 6, cmdW, 40, ZK_R_PILL, zkHex(8, 17, 32, 0.92), UNN_BORDER, 1)
    ctx.icon(cmdX + 14, topY + 19, 14, ZK_ICO_TERMINAL, UNN_CYAN)
    ctx.textIn(cmdX + 36, topY + 6, 40, ZK_FONT_MONO_XS, UNN_ICE, "npm i -g psionic-code")
    ctx.hit("hero:cmdpill", cmdX, topY + 6, cmdW, 40, "Copy npm command", () => {
      actions.copyInstallCmd()
    })
  }

  ctx.textRight(
    rightEdge,
    topY + 56,
    18,
    ZK_FONT_MONO_XS,
    UNN_MUTED,
    "2.18 ms Metal 4  ·  91.7% Pass@1  ·  3.73x lower GA  ·  Allow all"
  )

  // Panoramic Unified Protoss Psionic Electricity Stage (bottom ~73% of viewport)
  const stageY = heroTop + 148
  const stageH = Math.max(460, heroH - 160)
  const stageRect: V4 = [colX, stageY, maxW, stageH]
  ctx.psiElectricity(colX, stageY, maxW, stageH, 22, 1.4, 1.15, 0.55, stageRect)

  ctx.withClip([colX + 1, stageY + 1, colX + maxW - 1, stageY + stageH - 1], () => {
    // Full uncropped Psionic Code Desktop floating on left-center of panoramic storm
    const dImgH = Math.min(stageH - 88, 524)
    const dImgW = Math.round(dImgH * (2560 / 1680))
    const dX = colX + Math.max(36, Math.round((maxW - dImgW - 160) * 0.5))
    const dY = stageY + Math.round((stageH - (dImgH + 32)) * 0.5)

    ctx.withLayer(1, () => {
      drawDesktopMockup(ctx, dX, dY, dImgW, dImgH)
    })

    // Overlapping Titanium iPhone on right-front with rich depth separation
    const pScH = Math.min(stageH - 72, 500)
    const pScW = Math.round(pScH * (1206 / 2622))
    const pX = Math.min(colX + maxW - (pScW + 16) - 42, dX + dImgW - 76)
    const pY = stageY + Math.round((stageH - (pScH + 16)) * 0.52)

    ctx.withLayer(2, () => {
      drawPhoneMockup(ctx, pX, pY, pScW, pScH)
    })
  })
}

// =========================================================================
// VARIATION 2: "PYLON COMMAND" — Centered Monument Crown + Rising Stage
// =========================================================================
function renderHeroPylon(
  ctx: ZeronFrameBuilder,
  state: ZeratulLandingState,
  actions: ZeratulSceneActions,
  heroTop: number,
  heroH: number,
  docsTargetY: number
): void {
  const vw = ctx.vw
  const pad = 12
  const stageW = vw - pad * 2
  const stageH = heroH - pad
  const stageRect: V4 = [pad, heroTop, stageW, stageH]

  // Full-bleed Protoss Psionic Electricity monument
  ctx.psiElectricity(pad, heroTop, stageW, stageH, 22, 2.6, 1.08, 0.52, stageRect)

  ctx.withClip([pad + 1, heroTop + 1, pad + stageW - 1, heroTop + stageH - 1], () => {
    // Deep dark translucent obsidian crown veil behind centered headline for razor contrast
    const veilW = Math.min(stageW - 64, 620)
    const veilX = pad + Math.round((stageW - veilW) * 0.5)
    const vTop = heroTop + 50
    ctx.glass(
      veilX,
      vTop,
      veilW,
      208,
      20,
      zkHex(4, 9, 20, 0.78),
      zkHex(107, 195, 216, 0.24),
      [36, 12, 0.65, 0.1]
    )

    // Centered Icon + Headline + Tagline + CTA
    const cx = pad + Math.round(stageW * 0.5)
    ctx.image("icon", cx - 25, vTop + 14, 50, 50, {
      r: 13,
      borderColor: zkHex(107, 224, 255, 0.55),
      borderWidth: 1.2
    })
    ctx.textCenter(veilX, vTop + 68, veilW, 46, ZK_FONT_DISPLAY, [0.96, 0.99, 1, 1], "Go Psionic.")
    ctx.textCenter(
      veilX,
      vTop + 114,
      veilW,
      24,
      ZK_FONT_H2,
      UNN_MUTED,
      "The sovereign coding agent."
    )
    drawInstallDocsButtons(ctx, state, actions, cx - 113, vTop + 150, docsTargetY)

    // Giant Centered Flagship Desktop rising from bottom horizon
    const deskY = vTop + 230
    const availH = Math.max(420, stageH - 256)
    const dImgW = Math.min(stageW - 200, 900)
    const dImgH = Math.round(dImgW * (1680 / 2560))
    const dX = pad + Math.round((stageW - (dImgW + 2)) * 0.5) - 36

    ctx.withLayer(1, () => {
      drawDesktopMockup(ctx, dX, deskY, dImgW, Math.max(dImgH, availH))
    })

    // Titanium iPhone rising cleanly in the bottom-right foreground
    const pScH = Math.min(stageH - 290, 480)
    const pScW = Math.round(pScH * (1206 / 2622))
    const pX = Math.min(pad + stageW - (pScW + 16) - 48, dX + dImgW - 92)
    const pY = heroTop + stageH - (pScH + 16) + 28
    ctx.withLayer(2, () => {
      drawPhoneMockup(ctx, pX, pY, pScW, pScH)
    })
  })
}

// =========================================================================
// VARIATION 3: "VOID BENTO" — Left Wide Storm Desktop + Right 2-Row Stack
// =========================================================================
function renderHeroBento(
  ctx: ZeronFrameBuilder,
  state: ZeratulLandingState,
  actions: ZeratulSceneActions,
  heroTop: number,
  heroH: number,
  docsTargetY: number
): void {
  const vw = ctx.vw
  const pad = 10
  const totalW = vw - pad * 2
  const leftW = Math.round(totalW * 0.64)
  const rightX = pad + leftW + pad
  const rightW = totalW - leftW - pad

  const topCardH = Math.round(heroH * 0.37)
  const botCardY = heroTop + topCardH + pad
  const botCardH = heroH - topCardH - pad

  // Unified Protoss Psionic Electricity scene spanning left panel + bottom-right panel!
  const unifiedRect: V4 = [pad, heroTop, totalW, heroH]

  // LEFT 64%: Wide Protoss Electricity Showcase with full crisp Psionic Code Desktop
  ctx.psiElectricity(pad, heroTop, leftW, heroH, 18, 1.4, 1.15, 0.55, unifiedRect)
  ctx.withClip([pad + 1, heroTop + 1, pad + leftW - 1, heroTop + heroH - 1], () => {
    const maxW = leftW - 72
    const maxH = heroH - 110
    let imgW = maxW
    let imgH = Math.round(imgW * (1680 / 2560))
    if (imgH > maxH) {
      imgH = maxH
      imgW = Math.round(imgH * (2560 / 1680))
    }
    const dX = pad + Math.round((leftW - (imgW + 2)) * 0.5)
    const dY = heroTop + Math.round((heroH - (imgH + 32)) * 0.5)
    ctx.withLayer(1, () => {
      drawDesktopMockup(ctx, dX, dY, imgW, imgH)
    })
  })

  // TOP-RIGHT CARD: Clean UNN Obsidian Brand Command Tile
  ctx.glass(
    rightX,
    heroTop,
    rightW,
    topCardH,
    18,
    zkHex(6, 13, 25, 0.96),
    zkHex(107, 195, 216, 0.24),
    ctx.pal.shadowMd
  )
  const bx = rightX + 28
  const by = heroTop + Math.max(26, Math.round((topCardH - 236) * 0.5))
  ctx.image("icon", bx, by, 50, 50, {
    r: 13,
    borderColor: zkHex(96, 220, 255, 0.52),
    borderWidth: 1.2
  })
  ctx.textIn(bx, by + 62, 44, ZK_FONT_DISPLAY, [0.96, 0.99, 1, 1], "Go Psionic.")
  ctx.textIn(bx, by + 110, 26, ZK_FONT_H2, UNN_MUTED, "The sovereign coding agent.")
  drawInstallDocsButtons(ctx, state, actions, bx, by + 152, docsTargetY)

  // Subtle live AgentLoader + VoiceWave strip at bottom of brand card
  const stY = heroTop + topCardH - 42
  ctx.agentLoader(bx, stY + 4, 16, false, UNN_CYAN)
  ctx.voiceWave(bx + 26, stY, 84, 24, 0.5, UNN_CYAN)
  ctx.textIn(bx + 120, stY + 4, 16, ZK_FONT_MONO_XS, UNN_GREEN, "2.18ms Metal 4 · Allow all")

  // BOTTOM-RIGHT CARD: Same unified Protoss Electricity Storm + Titanium iPhone!
  ctx.psiElectricity(rightX, botCardY, rightW, botCardH, 18, 1.4, 1.15, 0.55, unifiedRect)
  ctx.withClip([rightX + 1, botCardY + 1, rightX + rightW - 1, botCardY + botCardH - 1], () => {
    const pScH = Math.min(botCardH - 54, 438)
    const pScW = Math.round(pScH * (1206 / 2622))
    const pX = rightX + Math.round((rightW - (pScW + 16)) * 0.5)
    const pY = botCardY + Math.round((botCardH - (pScH + 16)) * 0.5)
    ctx.withLayer(2, () => {
      drawPhoneMockup(ctx, pX, pY, pScW, pScH)
    })
  })
}

// =========================================================================
// VARIATION 4: "BLADE SPLIT" — 45/55 Editorial + Ring Metrics vs Dual-Device Storm
// =========================================================================
function renderHeroSplit(
  ctx: ZeronFrameBuilder,
  state: ZeratulLandingState,
  actions: ZeratulSceneActions,
  heroTop: number,
  heroH: number,
  docsTargetY: number
): void {
  const vw = ctx.vw
  const pad = 10
  const leftW = Math.max(410, Math.round(vw * 0.43))
  const rightX = leftW + pad
  const rightW = vw - rightX - pad

  // LEFT 43%: Top-anchored brand + 3 Ring metric cards + bottom rising Desktop peek
  ctx.box(0, heroTop - pad, leftW, heroH + pad * 2, 0, UNN_BG)
  const lx = 40
  const lw = leftW - 72
  const ty = heroTop + 44

  ctx.image("icon", lx, ty, 54, 54, {
    r: 14,
    borderColor: zkHex(96, 220, 255, 0.52),
    borderWidth: 1.2
  })
  ctx.textIn(lx, ty + 72, 44, ZK_FONT_DISPLAY, [0.96, 0.99, 1, 1], "Go Psionic.")
  ctx.textIn(lx, ty + 116, 44, ZK_FONT_DISPLAY, UNN_MUTED, "The sovereign")
  ctx.textIn(lx, ty + 160, 44, ZK_FONT_DISPLAY, UNN_MUTED, "coding agent.")

  drawInstallDocsButtons(ctx, state, actions, lx, ty + 224, docsTargetY)

  // 3 sleek UNN Ring Metric Cards
  const statY = ty + 296
  const gap = 10
  const cardW = (lw - gap * 2) / 3
  const metrics = [
    { val: "2.18 ms", sub: "Metal 4", p: 0.94, col: UNN_CYAN },
    { val: "91.7%", sub: "Pass@1", p: 0.92, col: UNN_GREEN },
    { val: "3.73x", sub: "GA cost", p: 0.86, col: UNN_ICE }
  ] as const
  for (let i = 0; i < metrics.length; i++) {
    const m = metrics[i]!
    const mx = lx + i * (cardW + gap)
    ctx.box(mx, statY, cardW, 74, ZK_R_XL, zkHex(8, 17, 32, 0.9), UNN_BORDER, 1)
    ctx.ring(mx + 12, statY + 20, 34, m.p, 2.8, m.col, zkHex(255, 255, 255, 0.08))
    ctx.textIn(mx + 54, statY + 16, 20, ZK_FONT_H2, [0.95, 0.98, 1, 1], m.val)
    ctx.textIn(mx + 54, statY + 40, 14, ZK_FONT_LABEL, UNN_MUTED, m.sub)
  }

  // Platform icon row + concise sovereign tagline near bottom-left
  const footY = heroTop + heroH - 96
  ctx.box(lx, footY, lw, 1, 0, UNN_BORDER)
  ctx.textIn(
    lx,
    footY + 16,
    18,
    ZK_FONT_BODY,
    UNN_MUTED,
    "Pure-GPU Coax C11 + Metal 4 on macOS, Linux, Windows, iOS & WebGPU."
  )
  const platIcons = [ZK_ICO_TERMINAL, ZK_ICO_BOLT, ZK_ICO_GIT_BRANCH, ZK_ICO_SHIELD, ZK_ICO_SPARKLE]
  for (let i = 0; i < platIcons.length; i++) {
    ctx.icon(lx + i * 32, footY + 48, 17, platIcons[i]!, zkHex(130, 156, 184, 0.65))
  }

  // RIGHT 57%: Tall Full-Height Protoss Psionic Electricity Monument with Layered Desktop + iPhone
  const rightRect: V4 = [rightX, heroTop, rightW, heroH]
  ctx.psiElectricity(rightX, heroTop, rightW, heroH, 22, 3.3, 1.18, 0.55, rightRect)
  ctx.withClip([rightX + 1, heroTop + 1, rightX + rightW - 1, heroTop + heroH - 1], () => {
    const dImgW = Math.min(rightW - 64, 720)
    const dImgH = Math.round(dImgW * (1680 / 2560))
    const dX = rightX + 34
    const dY = heroTop + 62
    ctx.withLayer(1, () => {
      drawDesktopMockup(ctx, dX, dY, dImgW, dImgH)
    })

    // Titanium iPhone anchored prominently bottom-right foreground
    const pScH = Math.min(heroH - 220, 500)
    const pScW = Math.round(pScH * (1206 / 2622))
    const pX = rightX + rightW - (pScW + 16) - 34
    const pY = heroTop + heroH - (pScH + 16) - 34
    ctx.withLayer(2, () => {
      drawPhoneMockup(ctx, pX, pY, pScW, pScH)
    })

    // Frosted status chip tucked bottom-left inside storm panel
    ctx.withLayer(2, () => {
      const chipY = heroTop + heroH - 68
      ctx.glass(
        rightX + 34,
        chipY,
        244,
        36,
        ZK_R_PILL,
        zkHex(8, 18, 36, 0.82),
        zkHex(107, 224, 255, 0.34),
        ctx.pal.shadowSm
      )
      ctx.box(rightX + 48, chipY + 14, 8, 8, ZK_R_PILL, UNN_GREEN)
      ctx.textIn(
        rightX + 64,
        chipY,
        36,
        ZK_FONT_CAPTION_MED,
        UNN_ICE,
        "On-Device Zeratul · Allow all"
      )
    })
  })
}

export function renderGoPsionicHeroVariant(
  ctx: ZeronFrameBuilder,
  state: ZeratulLandingState,
  actions: ZeratulSceneActions,
  heroTop: number,
  heroH: number,
  docsTargetY: number
): void {
  if (state.heroVariant === "pylon") {
    renderHeroPylon(ctx, state, actions, heroTop, heroH, docsTargetY)
  } else if (state.heroVariant === "bento") {
    renderHeroBento(ctx, state, actions, heroTop, heroH, docsTargetY)
  } else if (state.heroVariant === "split") {
    renderHeroSplit(ctx, state, actions, heroTop, heroH, docsTargetY)
  } else {
    renderHeroHorizon(ctx, state, actions, heroTop, heroH, docsTargetY)
  }

  // Subtle floating interactive variation switcher pill (top-center or bottom-right in Layer 3)
  ctx.withLayer(3, () => {
    const items: ReadonlyArray<{ readonly id: HeroVariantId; readonly label: string }> = [
      { id: "horizon", label: "01 Horizon" },
      { id: "pylon", label: "02 Pylon" },
      { id: "bento", label: "03 Bento" },
      { id: "split", label: "04 Split" }
    ]
    const pillH = 32
    const btnW = 82
    const gap = 4
    const totalW = items.length * btnW + (items.length - 1) * gap + 12
    const px = Math.round((ctx.vw - totalW) * 0.5)
    const py = 12

    ctx.glass(
      px,
      py,
      totalW,
      pillH,
      ZK_R_PILL,
      zkHex(6, 14, 28, 0.84),
      zkHex(107, 195, 216, 0.28),
      ctx.pal.shadowSm
    )
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!
      const bx = px + 6 + i * (btnW + gap)
      const by = py + 4
      const active = state.heroVariant === it.id
      if (active) {
        ctx.box(bx, by, btnW, 24, ZK_R_PILL, zkHex(107, 195, 216, 0.24), UNN_CYAN, 1)
      }
      ctx.textCenter(
        bx,
        by,
        btnW,
        24,
        ZK_FONT_CAPTION_MED,
        active ? [0.96, 0.99, 1, 1] : UNN_MUTED,
        it.label
      )
      ctx.hit(`variant:${it.id}`, bx, by, btnW, 24, `Switch hero to ${it.label}`, () => {
        state.heroVariant = it.id
      })
    }
  })
}
