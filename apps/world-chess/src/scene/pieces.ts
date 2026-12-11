/**
 * Procedural 3D chess piece & board geometries built with `@openagentsinc/effect-3d`.
 * Every piece merges its sub-parts into a single indexed `GeometryData` buffer (1 draw call).
 */

import {
  BoxGeometry,
  ChamferBoxGeometry,
  OctahedronCapGeometry,
  PlinthGeometry,
  RingGeometry,
  mergeGeometryData,
  type GeometryData,
  type RgbaTuple
} from "@openagentsinc/effect-3d"
import type { PieceColor, PieceKind } from "../chess/engine.ts"

const box = (w: number, h: number, d: number, color: RgbaTuple): GeometryData =>
  BoxGeometry.create(w, h, d, [color, color, color, color, color, color])

const chamfer = (
  w: number,
  h: number,
  d: number,
  bevel: number,
  color: RgbaTuple
): GeometryData =>
  ChamferBoxGeometry.create({
    width: w,
    height: h,
    depth: d,
    chamfer: bevel,
    color
  })

const plinth = (
  bottomRadius: number,
  topRadius: number,
  height: number,
  color: RgbaTuple
): GeometryData =>
  PlinthGeometry.create({
    bottomWidth: bottomRadius * 2,
    bottomDepth: bottomRadius * 2,
    topWidth: topRadius * 2,
    topDepth: topRadius * 2,
    height,
    color
  })

const cap = (radius: number, height: number, color: RgbaTuple): GeometryData =>
  OctahedronCapGeometry.create({
    radius,
    height,
    color
  })

interface ArmyPalette {
  readonly primary: RgbaTuple
  readonly trim: RgbaTuple
  readonly accent: RgbaTuple
  readonly gold: RgbaTuple
  readonly crownGlow: RgbaTuple
}

const WHITE_PALETTE: ArmyPalette = {
  primary: [0.91, 0.93, 0.97, 1.0],
  trim: [0.68, 0.74, 0.84, 1.0],
  accent: [0.24, 0.88, 0.98, 1.0],
  gold: [0.98, 0.8, 0.24, 1.0],
  crownGlow: [0.32, 0.95, 1.0, 1.0]
}

const BLACK_PALETTE: ArmyPalette = {
  primary: [0.16, 0.19, 0.26, 1.0],
  trim: [0.36, 0.42, 0.54, 1.0],
  accent: [0.68, 0.48, 0.98, 1.0],
  gold: [0.98, 0.72, 0.22, 1.0],
  crownGlow: [0.98, 0.78, 0.28, 1.0]
}

const paletteOf = (color: PieceColor): ArmyPalette =>
  color === "white" ? WHITE_PALETTE : BLACK_PALETTE

export const buildChessPieceGeometry = (
  kind: PieceKind,
  color: PieceColor
): GeometryData => {
  const p = paletteOf(color)
  const label = `chess_${color}_${kind}`

  switch (kind) {
    case "pawn":
      return mergeGeometryData(label, [
        { geometry: plinth(0.32, 0.24, 0.16, p.trim), offset: [0, 0, 0] },
        { geometry: plinth(0.22, 0.13, 0.36, p.primary), offset: [0, 0.16, 0] },
        { geometry: chamfer(0.28, 0.08, 0.28, 0.03, p.trim), offset: [0, 0.53, 0] },
        { geometry: chamfer(0.24, 0.24, 0.24, 0.07, p.primary), offset: [0, 0.68, 0] }
      ])

    case "rook":
      return mergeGeometryData(label, [
        { geometry: plinth(0.38, 0.3, 0.18, p.trim), offset: [0, 0, 0] },
        { geometry: chamfer(0.42, 0.62, 0.42, 0.06, p.primary), offset: [0, 0.49, 0] },
        { geometry: chamfer(0.54, 0.16, 0.54, 0.04, p.trim), offset: [0, 0.86, 0] },
        // 4 battlements
        { geometry: box(0.14, 0.14, 0.14, p.primary), offset: [-0.17, 1.0, -0.17] },
        { geometry: box(0.14, 0.14, 0.14, p.primary), offset: [0.17, 1.0, -0.17] },
        { geometry: box(0.14, 0.14, 0.14, p.primary), offset: [-0.17, 1.0, 0.17] },
        { geometry: box(0.14, 0.14, 0.14, p.primary), offset: [0.17, 1.0, 0.17] }
      ])

    case "knight": {
      const dir = color === "white" ? -1 : 1
      return mergeGeometryData(label, [
        { geometry: plinth(0.38, 0.29, 0.18, p.trim), offset: [0, 0, 0] },
        { geometry: chamfer(0.36, 0.36, 0.42, 0.06, p.primary), offset: [0, 0.36, 0] },
        // Swept neck + head
        { geometry: chamfer(0.3, 0.42, 0.32, 0.05, p.primary), offset: [0, 0.72, dir * -0.04] },
        { geometry: chamfer(0.28, 0.24, 0.46, 0.05, p.primary), offset: [0, 0.96, dir * 0.12] },
        // Mane crest & ears
        { geometry: box(0.1, 0.34, 0.16, p.accent), offset: [0, 0.88, dir * -0.18] },
        { geometry: cap(0.08, 0.14, p.trim), offset: [-0.09, 1.08, dir * -0.04] },
        { geometry: cap(0.08, 0.14, p.trim), offset: [0.09, 1.08, dir * -0.04] }
      ])
    }

    case "bishop":
      return mergeGeometryData(label, [
        { geometry: plinth(0.36, 0.27, 0.18, p.trim), offset: [0, 0, 0] },
        { geometry: plinth(0.25, 0.15, 0.62, p.primary), offset: [0, 0.18, 0] },
        { geometry: chamfer(0.34, 0.09, 0.34, 0.03, p.trim), offset: [0, 0.82, 0] },
        { geometry: cap(0.22, 0.34, p.primary), offset: [0, 0.86, 0] },
        { geometry: chamfer(0.1, 0.1, 0.1, 0.03, p.accent), offset: [0, 1.24, 0] }
      ])

    case "queen":
      return mergeGeometryData(label, [
        { geometry: plinth(0.42, 0.32, 0.2, p.trim), offset: [0, 0, 0] },
        { geometry: plinth(0.3, 0.18, 0.74, p.primary), offset: [0, 0.2, 0] },
        { geometry: chamfer(0.42, 0.11, 0.42, 0.04, p.trim), offset: [0, 0.96, 0] },
        { geometry: plinth(0.2, 0.3, 0.2, p.primary), offset: [0, 1.02, 0] },
        // 4 coronet spikes
        { geometry: cap(0.07, 0.18, p.accent), offset: [0.16, 1.22, 0] },
        { geometry: cap(0.07, 0.18, p.accent), offset: [-0.16, 1.22, 0] },
        { geometry: cap(0.07, 0.18, p.accent), offset: [0, 1.22, 0.16] },
        { geometry: cap(0.07, 0.18, p.accent), offset: [0, 1.22, -0.16] },
        { geometry: cap(0.11, 0.22, p.primary), offset: [0, 1.24, 0] }
      ])

    case "king":
      return mergeGeometryData(label, [
        { geometry: plinth(0.44, 0.34, 0.22, p.trim), offset: [0, 0, 0] },
        { geometry: plinth(0.32, 0.22, 0.78, p.primary), offset: [0, 0.22, 0] },
        { geometry: chamfer(0.46, 0.12, 0.46, 0.04, p.gold), offset: [0, 1.04, 0] },
        { geometry: chamfer(0.32, 0.18, 0.32, 0.04, p.primary), offset: [0, 1.18, 0] },
        // Classic Royal Cross
        { geometry: box(0.1, 0.34, 0.1, p.gold), offset: [0, 1.44, 0] },
        { geometry: box(0.28, 0.09, 0.1, p.gold), offset: [0, 1.48, 0] }
      ])

    case "monarch":
      // Ascended Royal Monarch (Queen + Knight hybrid!)
      return mergeGeometryData(label, [
        // Heavy gilded royal plinth
        { geometry: plinth(0.46, 0.36, 0.24, p.gold), offset: [0, 0, 0] },
        // Fluted sovereign torso
        { geometry: plinth(0.34, 0.22, 0.84, p.primary), offset: [0, 0.24, 0] },
        // Glowing equatorial band
        { geometry: chamfer(0.48, 0.1, 0.48, 0.04, p.crownGlow), offset: [0, 0.68, 0] },
        // Twin Knight-Crest shoulder wings (symbolizing Knight-leap power)
        { geometry: chamfer(0.14, 0.42, 0.28, 0.03, p.gold), offset: [-0.3, 0.96, 0] },
        { geometry: chamfer(0.14, 0.42, 0.28, 0.03, p.gold), offset: [0.3, 0.96, 0] },
        { geometry: cap(0.1, 0.2, p.crownGlow), offset: [-0.3, 1.18, 0] },
        { geometry: cap(0.1, 0.2, p.crownGlow), offset: [0.3, 1.18, 0] },
        // Queen Coronet collar
        { geometry: chamfer(0.48, 0.12, 0.48, 0.04, p.gold), offset: [0, 1.12, 0] },
        // Four-point sovereign crown
        { geometry: cap(0.08, 0.22, p.gold), offset: [0, 1.18, 0.2] },
        { geometry: cap(0.08, 0.22, p.gold), offset: [0, 1.18, -0.2] },
        // Apex diamond crystal
        { geometry: cap(0.16, 0.36, p.crownGlow), offset: [0, 1.28, 0] }
      ])
  }
}

export const buildMonarchHaloGeometry = (color: PieceColor): GeometryData =>
  RingGeometry.create({
    innerRadius: 0.38,
    outerRadius: 0.47,
    segments: 24,
    color: color === "white" ? [0.98, 0.82, 0.24, 1.0] : [0.98, 0.68, 0.22, 1.0]
  })

export const buildBoardPedestalGeometry = (): GeometryData =>
  mergeGeometryData("chess_board_pedestal", [
    // Deep obsidian base
    {
      geometry: chamfer(8.96, 0.38, 8.96, 0.12, [0.06, 0.07, 0.1, 1.0]),
      offset: [0, -0.22, 0]
    },
    // Subtle metallic trim rails around outer edge
    {
      geometry: box(8.32, 0.05, 0.08, [0.96, 0.78, 0.24, 1.0]),
      offset: [0, 0.01, -4.12] // Rank 8 Ascension Rail (White's goal!)
    },
    {
      geometry: box(8.32, 0.05, 0.08, [0.96, 0.78, 0.24, 1.0]),
      offset: [0, 0.01, 4.12] // Rank 1 Ascension Rail (Black's goal!)
    },
    {
      geometry: box(0.08, 0.05, 8.32, [0.22, 0.26, 0.34, 1.0]),
      offset: [-4.12, 0.01, 0]
    },
    {
      geometry: box(0.08, 0.05, 8.32, [0.22, 0.26, 0.34, 1.0]),
      offset: [4.12, 0.01, 0]
    }
  ])

export const buildSquareTileGeometry = (isLight: boolean): GeometryData => {
  const color: RgbaTuple = isLight
    ? [0.33, 0.37, 0.46, 1.0]
    : [0.1, 0.12, 0.17, 1.0]
  return chamfer(0.95, 0.08, 0.95, 0.02, color)
}

export const buildHighlightPadGeometry = (color: RgbaTuple): GeometryData =>
  box(0.88, 0.025, 0.88, color)
