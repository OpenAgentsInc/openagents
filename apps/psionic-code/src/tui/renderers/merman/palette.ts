/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import { RGBA } from "@opentui/core"
import type { PsionicThemeTokens } from "../../theme.ts"
import { blendColor } from "./core/color/style.ts"

export interface DiagramPaletteInput {
  readonly text: RGBA
  readonly subdued: RGBA
  readonly info: RGBA
  readonly success: RGBA
  readonly warning: RGBA
  readonly background: RGBA
  readonly accent: {
    readonly soft: RGBA
    readonly clear: RGBA
  }
}

export type DiagramPalette = ReturnType<typeof createDiagramPalette>

export function createDiagramPalette(input: DiagramPaletteInput) {
  const secondary = blendColor(input.text, input.subdued, 0.5)
  const muted = blendColor(input.text, input.subdued, 0.7)
  return {
    text: input.text,
    primary: input.text,
    secondary,
    muted,
    warning: input.info,
    background: input.background,
    request: input.success,
    response: input.warning,
    note: input.text,
    noteBackground: blendColor(input.background, input.subdued, 0.25),
    boxText: input.text,
    boxBorder: muted,
    line: input.subdued,
    labelBackground: RGBA.fromValues(input.text.r, input.text.g, input.text.b, 0.08),
    group: input.accent.soft,
    groupText: input.accent.soft,
    marker: secondary,
    noteBorder: input.accent.soft,
    noteText: input.accent.clear,
    noteConnector: input.accent.soft
  }
}

export function resolvePsionicDiagramPalette(theme: PsionicThemeTokens): DiagramPalette {
  const text = RGBA.fromHex(theme.text.primary)
  const subdued = RGBA.fromHex(theme.text.muted)
  const accentClear = RGBA.fromHex(theme.text.accentShimmer)
  const accentSoft = RGBA.fromHex(theme.categorical[3] ?? theme.text.accent)
  return createDiagramPalette({
    text,
    subdued,
    info: RGBA.fromHex(theme.feedback.info),
    success: RGBA.fromHex(theme.feedback.success),
    warning: RGBA.fromHex(theme.feedback.warning),
    background: RGBA.fromHex(theme.surface.ground),
    accent: {
      soft: accentSoft,
      clear: accentClear
    }
  })
}
