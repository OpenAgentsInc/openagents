import {
  ZK_FONT_CAPTION_MED,
  ZK_FONT_DISPLAY,
  ZK_FONT_H2,
  ZK_FONT_HEADING,
  ZK_FONT_MONO_XS,
  ZK_ICO_BOLT,
  ZK_ICO_CHECK,
  ZK_R_PILL,
  type V4,
  type ZeronFrameBuilder,
  zkHex
} from "@openagentsinc/coalesce-zeron-gpu"
import type {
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
): void {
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

// Finalized Void Bento Hero:
//   - Top-left (35%): UNN Obsidian "Go Psionic." Brand & CTA card + live AgentLoader/VoiceWave
//   - Bottom-left (35%): Unified Protoss Psionic Electricity card + Psionic Code Mobile iOS
//   - Right (65% full-height): Same continuous Protoss Psionic Electricity scene + Psionic Code Desktop
export function renderGoPsionicHero(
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
  const leftW = Math.max(350, Math.round(totalW * 0.35))
  const rightX = pad + leftW + pad
  const rightW = totalW - leftW - pad

  const topCardH = Math.max(292, Math.round(heroH * 0.37))
  const botCardY = heroTop + topCardH + pad
  const botCardH = heroH - topCardH - pad

  // One continuous Protoss psionic electricity scene shared across bottom-left & right panels
  const unifiedRect: V4 = [pad, heroTop, totalW, heroH]

  // TOP-LEFT CARD: UNN Obsidian "Go Psionic." Brand Command Tile
  ctx.glass(
    pad,
    heroTop,
    leftW,
    topCardH,
    18,
    zkHex(6, 13, 25, 0.96),
    zkHex(107, 195, 216, 0.24),
    ctx.pal.shadowMd
  )
  const bx = pad + 28
  const by = heroTop + Math.max(26, Math.round((topCardH - 238) * 0.45))
  ctx.image("icon", bx, by, 50, 50, {
    r: 13,
    borderColor: zkHex(96, 220, 255, 0.52),
    borderWidth: 1.2
  })
  ctx.textIn(bx, by + 62, 44, ZK_FONT_DISPLAY, [0.96, 0.99, 1, 1], "Go Psionic.")
  ctx.textIn(bx, by + 110, 26, ZK_FONT_H2, UNN_MUTED, "The sovereign coding agent.")
  drawInstallDocsButtons(ctx, state, actions, bx, by + 150, docsTargetY)

  // Live AgentLoader + VoiceWave telemetry micro-strip along bottom of top-left card
  const stY = heroTop + topCardH - 40
  ctx.agentLoader(bx, stY + 4, 16, false, UNN_CYAN)
  ctx.voiceWave(bx + 26, stY, 84, 24, 0.5, UNN_CYAN)
  ctx.textIn(bx + 120, stY + 4, 16, ZK_FONT_MONO_XS, UNN_GREEN, "2.18ms Metal 4 · Allow all")

  // BOTTOM-LEFT CARD: Unified Protoss Electricity Storm + Titanium Psionic Code Mobile iOS
  ctx.psiElectricity(pad, botCardY, leftW, botCardH, 18, 1.4, 1.15, 0.55, unifiedRect)
  ctx.withClip([pad + 1, botCardY + 1, pad + leftW - 1, botCardY + botCardH - 1], () => {
    const pScH = Math.min(botCardH - 52, 444)
    const pScW = Math.round(pScH * (1206 / 2622))
    const pX = pad + Math.round((leftW - (pScW + 16)) * 0.5)
    const pY = botCardY + Math.round((botCardH - (pScH + 16)) * 0.5)
    ctx.withLayer(2, () => {
      drawPhoneMockup(ctx, pX, pY, pScW, pScH)
    })
  })

  // RIGHT 65% FULL-HEIGHT PANEL: Same Continuous Protoss Electricity Storm + Full Psionic Code Desktop
  ctx.psiElectricity(rightX, heroTop, rightW, heroH, 18, 1.4, 1.15, 0.55, unifiedRect)
  ctx.withClip([rightX + 1, heroTop + 1, rightX + rightW - 1, heroTop + heroH - 1], () => {
    const maxW = rightW - 72
    const maxH = heroH - 104
    let imgW = maxW
    let imgH = Math.round(imgW * (1680 / 2560))
    if (imgH > maxH) {
      imgH = maxH
      imgW = Math.round(imgH * (2560 / 1680))
    }
    const dX = rightX + Math.round((rightW - (imgW + 2)) * 0.5)
    const dY = heroTop + Math.round((heroH - (imgH + 32)) * 0.5)
    ctx.withLayer(1, () => {
      drawDesktopMockup(ctx, dX, dY, imgW, imgH)
    })
  })
}
