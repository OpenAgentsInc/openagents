// The Psionic Code mark: the OpenAgents power symbol adapted with light-blue
// flanking Psi (`Ψ`) prongs beside the vertical bar on the same 64-unit grid.
// Base geometry: `./openagents-mark.ts` (spec: docs/design/MARK.md).

import { DERIVED, MARK } from "./openagents-mark.ts"

/**
 * Exact 64-unit geometry derived from `MARK` so the Psionic Code logo shares
 * OpenAgents' 64×64 square, ring radius (18), stroke weight (5), round caps,
 * and tile radius (14), while flanking the vertical stem with symmetric
 * light-blue Psi prongs (`3.75`-unit equal clearance to both stem and ring).
 */
export const PSIONIC_MARK = Object.freeze({
  box: MARK.box,
  cx: MARK.cx,
  cy: DERIVED.cy,
  ringRadius: MARK.ringRadius,
  stroke: MARK.stroke,
  /** Ring opening height so the outer white arc clears the Psi prongs cleanly. */
  ringGapY: 25.5,
  /** Vertical Psi stem top (matches `MARK.barTop`). */
  barTop: MARK.barTop,
  /** Vertical Psi stem bottom (pierces the Psi bowl cleanly above the ring). */
  barBottom: 39,
  /** Half-span of the light-blue Psi prongs flanking `cx = 32`. */
  prongHalfSpan: 8.5,
  /** Top y of the symmetric light-blue Psi prongs. */
  prongTop: 13,
  /** Bottom y where the vertical prongs curve into the semicircle bowl. */
  prongBendY: 21,
  /** Optical stroke width for the light-blue Psi prongs. */
  prongStroke: 4.5,
  tileRadius: MARK.tileRadius
} as const)

const n = (v: number): string => String(Math.round(v * 1000) / 1000)

export interface PsionicMarkPaths {
  /** OpenAgents outer open ring. */
  readonly ring: string
  /** Central vertical bar piercing the Psi cup. */
  readonly bar: string
  /** Symmetric light-blue Psi prongs flanking the vertical bar. */
  readonly prongs: string
}

/**
 * Stroked form of the Psionic Code mark on the 64-unit square (or scaled to `box`).
 */
export const psionicStrokePaths = (box: number = PSIONIC_MARK.box): PsionicMarkPaths => {
  const k = box / PSIONIC_MARK.box
  const {
    cx,
    cy,
    ringRadius: r,
    ringGapY,
    barTop,
    barBottom,
    prongHalfSpan: ps,
    prongTop,
    prongBendY
  } = PSIONIC_MARK

  const dy = cy - ringGapY
  const gapHalfWidth = Math.sqrt(Math.max(0, r * r - dy * dy))

  return {
    ring: `M${n((cx - gapHalfWidth) * k)} ${n(ringGapY * k)}a${n(r * k)} ${n(r * k)} 0 1 0 ${n(2 * gapHalfWidth * k)} 0`,
    bar: `M${n(cx * k)} ${n(barTop * k)}v${n((barBottom - barTop) * k)}`,
    prongs:
      `M${n((cx - ps) * k)} ${n(prongTop * k)}` +
      `v${n((prongBendY - prongTop) * k)}` +
      `a${n(ps * k)} ${n(ps * k)} 0 0 0 ${n(2 * ps * k)} 0` +
      `v${n(-(prongBendY - prongTop) * k)}`
  }
}
