/**
 * Clean-room Apache-2.0 procedural 3D meshes & binary `.glb` generator for
 * OpenAgents GameBuilder utility bots, scout rovers, buildable structures,
 * chests, supply crates, and player avatars.
 */

import {
  BoxGeometry,
  encodeGlbFromGeometryData,
  mergeGeometryData,
  type GeometryData,
  type RgbaTuple
} from "@openagentsinc/effect-3d"
import type { PieceKind } from "./schema.ts"

const solidBox = (w: number, h: number, d: number, color: RgbaTuple): GeometryData =>
  BoxGeometry.create(w, h, d, [color, color, color, color, color, color])

const BOT_YELLOW: RgbaTuple = [0.96, 0.78, 0.14, 1.0]
const BOT_INK: RgbaTuple = [0.13, 0.14, 0.17, 1.0]
const BOT_CREAM: RgbaTuple = [0.94, 0.91, 0.82, 1.0]
const BOT_STEEL: RgbaTuple = [0.62, 0.67, 0.74, 1.0]

export const buildUtilityBotGeometry = (label = "GameBuilder_UtilityBot"): GeometryData =>
  mergeGeometryData(label, [
    { geometry: solidBox(1.15, 0.64, 1.48, BOT_YELLOW), offset: [0, 0.72, 0] },
    { geometry: solidBox(0.76, 0.28, 0.82, BOT_CREAM), offset: [0, 1.15, -0.1] },
    { geometry: solidBox(0.7, 0.15, 0.14, BOT_INK), offset: [0, 1.12, 0.32] },
    { geometry: solidBox(0.72, 0.44, 0.36, BOT_INK), offset: [0, 0.74, -0.84] },
    { geometry: solidBox(0.28, 0.56, 0.42, BOT_INK), offset: [-0.66, 0.3, 0.42] },
    { geometry: solidBox(0.28, 0.56, 0.42, BOT_INK), offset: [0.66, 0.3, 0.42] },
    { geometry: solidBox(0.28, 0.56, 0.42, BOT_INK), offset: [-0.66, 0.3, -0.45] },
    { geometry: solidBox(0.28, 0.56, 0.42, BOT_INK), offset: [0.66, 0.3, -0.45] },
    { geometry: solidBox(0.68, 0.52, 0.32, BOT_STEEL), offset: [0, 0.68, 0.88] },
    { geometry: solidBox(0.46, 0.42, 0.36, BOT_STEEL), offset: [0, 0.66, 1.2] },
    { geometry: solidBox(0.24, 0.24, 0.32, BOT_CREAM), offset: [0, 0.66, 1.52] }
  ])

export const buildUtilityBotGlbBytes = (
  generator = "@openagentsinc/worlds-glb-v1"
): Uint8Array => encodeGlbFromGeometryData(buildUtilityBotGeometry(), generator)

export const buildScoutRoverGeometry = (
  tint: RgbaTuple = [0.22, 0.78, 0.94, 1.0]
): GeometryData => {
  const dark: RgbaTuple = [0.14, 0.16, 0.2, 1.0]
  const white: RgbaTuple = [0.92, 0.94, 0.96, 1.0]
  return mergeGeometryData("GameBuilder_ScoutRover", [
    { geometry: solidBox(1.25, 0.42, 1.8, tint), offset: [0, 0.56, 0] },
    { geometry: solidBox(0.82, 0.36, 0.95, white), offset: [0, 0.94, -0.15] },
    { geometry: solidBox(0.2, 0.16, 1.05, dark), offset: [0, 1.08, 0.55] },
    { geometry: solidBox(0.28, 0.42, 0.48, dark), offset: [-0.72, 0.24, 0.56] },
    { geometry: solidBox(0.28, 0.42, 0.48, dark), offset: [0.72, 0.24, 0.56] },
    { geometry: solidBox(0.28, 0.42, 0.48, dark), offset: [-0.72, 0.24, -0.56] },
    { geometry: solidBox(0.28, 0.42, 0.48, dark), offset: [0.72, 0.24, -0.56] }
  ])
}

export const buildPieceGeometry = (kind: PieceKind, accentOverride?: RgbaTuple): GeometryData => {
  const steel: RgbaTuple = [0.45, 0.5, 0.56, 1.0]
  const dark: RgbaTuple = [0.16, 0.18, 0.22, 1.0]
  const cyan: RgbaTuple = accentOverride ?? [0.22, 0.86, 0.92, 1.0]

  switch (kind) {
    case "hab_wall":
      return mergeGeometryData("piece_hab_wall", [
        { geometry: solidBox(2.0, 2.2, 0.65, [0.86, 0.84, 0.78, 1.0]), offset: [0, 1.1, 0] },
        { geometry: solidBox(2.04, 0.22, 0.72, [0.88, 0.44, 0.16, 1.0]), offset: [0, 1.95, 0] },
        { geometry: solidBox(1.2, 0.52, 0.7, [0.18, 0.34, 0.48, 1.0]), offset: [0, 1.25, 0] }
      ])
    case "solar_panel":
      return mergeGeometryData("piece_solar_panel", [
        { geometry: solidBox(0.28, 0.95, 0.28, steel), offset: [0, 0.48, 0] },
        { geometry: solidBox(2.25, 0.14, 1.65, [0.1, 0.28, 0.68, 1.0]), offset: [0, 1.02, 0] },
        { geometry: solidBox(2.3, 0.08, 0.12, cyan), offset: [0, 1.08, 0] }
      ])
    case "chest":
      return mergeGeometryData("piece_chest", [
        { geometry: solidBox(1.08, 0.78, 0.86, [0.76, 0.49, 0.18, 1.0]), offset: [0, 0.39, 0] },
        { geometry: solidBox(1.12, 0.18, 0.9, [0.94, 0.76, 0.26, 1.0]), offset: [0, 0.76, 0] },
        { geometry: solidBox(0.22, 0.24, 0.12, cyan), offset: [0, 0.62, 0.44] }
      ])
    case "beacon":
      return mergeGeometryData("piece_beacon", [
        { geometry: solidBox(0.84, 0.4, 0.84, steel), offset: [0, 0.2, 0] },
        { geometry: solidBox(0.28, 2.7, 0.28, dark), offset: [0, 1.65, 0] },
        { geometry: solidBox(0.56, 0.56, 0.56, cyan), offset: [0, 3.2, 0] }
      ])
    case "bridge":
      return mergeGeometryData("piece_bridge", [
        { geometry: solidBox(2.8, 0.32, 2.8, steel), offset: [0, 0.16, 0] },
        { geometry: solidBox(2.8, 0.12, 0.16, [0.94, 0.72, 0.16, 1.0]), offset: [0, 0.36, 1.32] },
        { geometry: solidBox(2.8, 0.12, 0.16, [0.94, 0.72, 0.16, 1.0]), offset: [0, 0.36, -1.32] }
      ])
    case "rover_pad":
      return mergeGeometryData("piece_rover_pad", [
        { geometry: solidBox(4.2, 0.22, 4.2, dark), offset: [0, 0.11, 0] },
        { geometry: solidBox(3.6, 0.08, 0.2, [0.95, 0.75, 0.16, 1.0]), offset: [0, 0.24, 1.7] },
        { geometry: solidBox(3.6, 0.08, 0.2, [0.95, 0.75, 0.16, 1.0]), offset: [0, 0.24, -1.7] }
      ])
    case "supply_crate":
      return mergeGeometryData("piece_supply_crate", [
        { geometry: solidBox(1.25, 1.25, 1.25, [0.16, 0.82, 0.94, 1.0]), offset: [0, 0.625, 0] },
        { geometry: solidBox(1.32, 0.22, 1.32, [0.98, 0.85, 0.22, 1.0]), offset: [0, 0.625, 0] },
        { geometry: solidBox(0.28, 1.4, 0.28, [0.98, 0.98, 1.0, 1.0]), offset: [0, 0.7, 0] }
      ])
    case "battery_pedestal":
      return mergeGeometryData("piece_battery_pedestal", [
        { geometry: solidBox(0.84, 0.55, 0.84, steel), offset: [0, 0.28, 0] },
        { geometry: solidBox(0.46, 0.72, 0.46, [0.24, 0.94, 0.46, 1.0]), offset: [0, 0.92, 0] }
      ])
  }
}

export const buildPlayerAvatarGeometry = (bodyColor: RgbaTuple): GeometryData => {
  const visor: RgbaTuple = [0.22, 0.92, 0.98, 1.0]
  const dark: RgbaTuple = [0.16, 0.18, 0.22, 1.0]
  return mergeGeometryData("player_avatar", [
    { geometry: solidBox(0.24, 0.62, 0.26, dark), offset: [-0.18, 0.31, 0] },
    { geometry: solidBox(0.24, 0.62, 0.26, dark), offset: [0.18, 0.31, 0] },
    { geometry: solidBox(0.7, 0.72, 0.46, bodyColor), offset: [0, 0.98, 0] },
    { geometry: solidBox(0.54, 0.46, 0.48, [0.94, 0.94, 0.96, 1.0]), offset: [0, 1.56, 0] },
    { geometry: solidBox(0.42, 0.18, 0.08, visor), offset: [0, 1.58, -0.25] }
  ])
}
