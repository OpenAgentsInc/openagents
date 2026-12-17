/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import { RGBA } from "@opentui/core"
import {
  createColorRampTheme,
  DIAGRAM_FADE_STEPS,
  numberedStyleKeys,
  rgba,
  type DiagramRgb,
} from "../core/color/style.ts"
import type { FadeStyle, LifelineRampStyle, SequenceCellStyle } from "./types.ts"

export interface SequenceStyleColors {
  participant?: RGBA | undefined
  lifeline?: RGBA | undefined
  group?: RGBA | undefined
  request?: RGBA | undefined
  response?: RGBA | undefined
  fragment?: RGBA | undefined
  fragmentLabelBg?: RGBA | undefined
  note?: RGBA | undefined
  noteBg?: RGBA | undefined
}

export type ResolvedSequenceStyleColors = Record<
  keyof SequenceStyleColors | FadeStyle | LifelineRampStyle,
  RGBA
>

export const SEQUENCE_FADE_STEPS = DIAGRAM_FADE_STEPS
const LIFELINE_RAMP_STYLES = [
  "lifelineRamp1",
  "lifelineRamp2",
  "lifelineRamp3",
] as const satisfies readonly LifelineRampStyle[]

const DEFAULT_THEME_RGB = {
  participant: [228, 239, 232],
  lifeline: [111, 138, 126],
  group: [76, 99, 89],
  request: [134, 225, 200],
  response: [230, 177, 126],
  fragment: [154, 184, 169],
  fragmentLabelBg: [28, 43, 36],
  noteFg: [215, 229, 221],
  noteBg: [36, 56, 47],
} as const satisfies Record<string, DiagramRgb>

export function resolveSequenceStyleColors(
  colors: SequenceStyleColors = {},
): ResolvedSequenceStyleColors {
  const participant = colors.participant ?? rgba(DEFAULT_THEME_RGB.participant)
  const lifeline = colors.lifeline ?? rgba(DEFAULT_THEME_RGB.lifeline)
  const request = colors.request ?? rgba(DEFAULT_THEME_RGB.request)
  const response = colors.response ?? rgba(DEFAULT_THEME_RGB.response)
  return {
    participant,
    lifeline,
    group: colors.group ?? rgba(DEFAULT_THEME_RGB.group),
    request,
    response,
    fragment: colors.fragment ?? rgba(DEFAULT_THEME_RGB.fragment),
    fragmentLabelBg: colors.fragmentLabelBg ?? rgba(DEFAULT_THEME_RGB.fragmentLabelBg),
    note: colors.note ?? rgba(DEFAULT_THEME_RGB.noteFg),
    noteBg: colors.noteBg ?? rgba(DEFAULT_THEME_RGB.noteBg),
    ...createColorRampTheme(numberedStyleKeys("requestFade", SEQUENCE_FADE_STEPS), lifeline, request),
    ...createColorRampTheme(numberedStyleKeys("responseFade", SEQUENCE_FADE_STEPS), lifeline, response),
    ...createColorRampTheme(LIFELINE_RAMP_STYLES, participant, lifeline),
  }
}

export function sequenceStyleColor(
  style: SequenceCellStyle | undefined,
  colors: ResolvedSequenceStyleColors,
): RGBA | undefined {
  if (style === "noteBadge") return colors.note
  if (style === "fragmentLabel") return colors.fragment
  return style ? colors[style] : undefined
}

export function sequenceStyleBackgroundColor(
  style: SequenceCellStyle | undefined,
  colors: Pick<ResolvedSequenceStyleColors, "noteBg" | "fragmentLabelBg">,
): RGBA | undefined {
  if (style === "note" || style === "noteBadge") return colors.noteBg
  if (style === "fragmentLabel") return colors.fragmentLabelBg
  return undefined
}
