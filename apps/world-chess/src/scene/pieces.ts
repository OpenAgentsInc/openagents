/**
 * Detailed Staunton-style procedural 3D chess piece & board geometries built with
 * `@openagentsinc/effect-3d` interleaved vertex buffers (smooth turned-lathe surfaces,
 * circular crenellations, sculpted horse-head Knights, coronets, and the Ascended Monarch).
 *
 * Every piece merges into a single indexed `GeometryData` buffer (1 GPU draw call).
 */

import {
  BoxGeometry,
  ChamferBoxGeometry,
  OctahedronCapGeometry,
  RingGeometry,
  VERTEX_FLOATS,
  mergeGeometryData,
  type GeometryData,
  type RgbaTuple,
  type Vec3Tuple
} from "@openagentsinc/effect-3d"
import type { PieceColor, PieceKind } from "../chess/engine.ts"

// ---- Low-level procedural mesh builders ----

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

const cap = (radius: number, height: number, color: RgbaTuple): GeometryData =>
  OctahedronCapGeometry.create({
    radius,
    height,
    color
  })

interface LathePoint {
  readonly r: number
  readonly y: number
  readonly color?: RgbaTuple | undefined
}

/**
 * Generates a smooth surface-of-revolution (Staunton turned-lathe) mesh with true
 * analytical smooth vertex normals and optional per-ring colors.
 */
const latheGeometry = (
  label: string,
  profile: ReadonlyArray<LathePoint>,
  defaultColor: RgbaTuple,
  segments = 22
): GeometryData => {
  const rings = profile.length
  const cols = segments + 1
  const hasBottomCap = profile[0]!.r > 1e-4
  const hasTopCap = profile[rings - 1]!.r > 1e-4

  // Pre-compute smooth 2D profile normals (nr, ny)
  const profileNormals: Array<[number, number]> = []
  for (let i = 0; i < rings; i++) {
    const prev = profile[Math.max(0, i - 1)]!
    const next = profile[Math.min(rings - 1, i + 1)]!
    const dr = next.r - prev.r
    const dy = next.y - prev.y
    // Outward normal for ascending y is (+dy, -dr)
    const len = Math.hypot(dy, dr)
    if (len < 1e-6) {
      profileNormals.push([1, 0])
    } else {
      profileNormals.push([dy / len, -dr / len])
    }
  }

  const sideVerts = rings * cols
  const sideIndices = (rings - 1) * segments * 6
  const capVerts = (hasBottomCap ? segments + 2 : 0) + (hasTopCap ? segments + 2 : 0)
  const capIndices = (hasBottomCap ? segments * 3 : 0) + (hasTopCap ? segments * 3 : 0)

  const vertices = new Float32Array((sideVerts + capVerts) * VERTEX_FLOATS)
  const indices = new Uint16Array(sideIndices + capIndices)

  const writeV = (
    idx: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    c: RgbaTuple
  ) => {
    const b = idx * VERTEX_FLOATS
    vertices[b + 0] = px
    vertices[b + 1] = py
    vertices[b + 2] = pz
    vertices[b + 3] = nx
    vertices[b + 4] = ny
    vertices[b + 5] = nz
    vertices[b + 6] = c[0]
    vertices[b + 7] = c[1]
    vertices[b + 8] = c[2]
    vertices[b + 9] = c[3]
  }

  let vCursor = 0
  for (let i = 0; i < rings; i++) {
    const pt = profile[i]!
    const [nr, ny] = profileNormals[i]!
    const c = pt.color ?? defaultColor
    for (let s = 0; s <= segments; s++) {
      const theta = (s / segments) * Math.PI * 2
      const cos = Math.cos(theta)
      const sin = Math.sin(theta)
      writeV(vCursor++, pt.r * cos, pt.y, pt.r * sin, nr * cos, ny, nr * sin, c)
    }
  }

  let iCursor = 0
  for (let i = 0; i < rings - 1; i++) {
    const row0 = i * cols
    const row1 = (i + 1) * cols
    for (let s = 0; s < segments; s++) {
      const a = row0 + s
      const b = row0 + s + 1
      const c = row1 + s + 1
      const d = row1 + s
      // Outward CCW winding
      indices[iCursor++] = a
      indices[iCursor++] = d
      indices[iCursor++] = c
      indices[iCursor++] = a
      indices[iCursor++] = c
      indices[iCursor++] = b
    }
  }

  if (hasBottomCap) {
    const pt = profile[0]!
    const col = pt.color ?? defaultColor
    const centerIdx = vCursor
    writeV(vCursor++, 0, pt.y, 0, 0, -1, 0, col)
    const rimStart = vCursor
    for (let s = 0; s <= segments; s++) {
      const theta = (s / segments) * Math.PI * 2
      writeV(vCursor++, pt.r * Math.cos(theta), pt.y, pt.r * Math.sin(theta), 0, -1, 0, col)
    }
    for (let s = 0; s < segments; s++) {
      indices[iCursor++] = centerIdx
      indices[iCursor++] = rimStart + s
      indices[iCursor++] = rimStart + s + 1
    }
  }

  if (hasTopCap) {
    const pt = profile[rings - 1]!
    const col = pt.color ?? defaultColor
    const centerIdx = vCursor
    writeV(vCursor++, 0, pt.y, 0, 0, 1, 0, col)
    const rimStart = vCursor
    for (let s = 0; s <= segments; s++) {
      const theta = (s / segments) * Math.PI * 2
      writeV(vCursor++, pt.r * Math.cos(theta), pt.y, pt.r * Math.sin(theta), 0, 1, 0, col)
    }
    for (let s = 0; s < segments; s++) {
      indices[iCursor++] = centerIdx
      indices[iCursor++] = rimStart + s + 1
      indices[iCursor++] = rimStart + s
    }
  }

  return { label, vertices, indices }
}

/**
 * Generates a smooth UV sphere centered at (0, 0, 0) via lathe.
 */
const sphereGeometry = (
  label: string,
  radius: number,
  color: RgbaTuple,
  latSteps = 10,
  lonSteps = 18
): GeometryData => {
  const profile: LathePoint[] = []
  for (let i = 0; i <= latSteps; i++) {
    const phi = -Math.PI * 0.5 + (i / latSteps) * Math.PI
    const r = Math.max(0.0005, Math.cos(phi) * radius)
    const y = Math.sin(phi) * radius
    profile.push({ r, y, color })
  }
  return latheGeometry(label, profile, color, lonSteps)
}

/**
 * Generates an extruded, gently beveled 2D silhouette along the X axis (centered at X = 0),
 * ideal for sculpting the Staunton Knight's horse head, neck, snout, and mane!
 */
const extrudedSilhouette = (
  label: string,
  outlineYZ: ReadonlyArray<readonly [number, number]>,
  halfWidthX: number,
  color: RgbaTuple
): GeometryData => {
  const n = outlineYZ.length
  // Centroid for fan triangulation (works cleanly for star-convex horse head / crest profiles)
  let cy = 0
  let cz = 0
  for (const [y, z] of outlineYZ) {
    cy += y
    cz += z
  }
  cy /= n
  cz /= n

  // Front (+X) fan + Back (-X) fan + Perimeter side quads
  const totalVerts = (n + 1) * 2 + n * 4
  const totalIndices = n * 3 * 2 + n * 6
  const vertices = new Float32Array(totalVerts * VERTEX_FLOATS)
  const indices = new Uint16Array(totalIndices)

  const writeV = (
    idx: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number
  ) => {
    const b = idx * VERTEX_FLOATS
    vertices[b + 0] = px
    vertices[b + 1] = py
    vertices[b + 2] = pz
    vertices[b + 3] = nx
    vertices[b + 4] = ny
    vertices[b + 5] = nz
    vertices[b + 6] = color[0]
    vertices[b + 7] = color[1]
    vertices[b + 8] = color[2]
    vertices[b + 9] = color[3]
  }

  let v = 0
  let idx = 0

  // +X side face
  const posCenter = v
  writeV(v++, halfWidthX, cy, cz, 1, 0, 0)
  const posRim = v
  for (let i = 0; i < n; i++) {
    const [y, z] = outlineYZ[i]!
    writeV(v++, halfWidthX, y, z, 1, 0, 0)
  }
  for (let i = 0; i < n; i++) {
    indices[idx++] = posCenter
    indices[idx++] = posRim + i
    indices[idx++] = posRim + ((i + 1) % n)
  }

  // -X side face
  const negCenter = v
  writeV(v++, -halfWidthX, cy, cz, -1, 0, 0)
  const negRim = v
  for (let i = 0; i < n; i++) {
    const [y, z] = outlineYZ[i]!
    writeV(v++, -halfWidthX, y, z, -1, 0, 0)
  }
  for (let i = 0; i < n; i++) {
    indices[idx++] = negCenter
    indices[idx++] = negRim + ((i + 1) % n)
    indices[idx++] = negRim + i
  }

  // Perimeter ribbon
  for (let i = 0; i < n; i++) {
    const [y0, z0] = outlineYZ[i]!
    const [y1, z1] = outlineYZ[(i + 1) % n]!
    const dy = y1 - y0
    const dz = z1 - z0
    const len = Math.hypot(dy, dz) || 1
    // Outward normal in YZ plane
    const ny = dz / len
    const nz = -dy / len
    const base = v
    writeV(v++, halfWidthX, y0, z0, 0, ny, nz)
    writeV(v++, halfWidthX, y1, z1, 0, ny, nz)
    writeV(v++, -halfWidthX, y1, z1, 0, ny, nz)
    writeV(v++, -halfWidthX, y0, z0, 0, ny, nz)
    indices[idx++] = base + 0
    indices[idx++] = base + 1
    indices[idx++] = base + 2
    indices[idx++] = base + 0
    indices[idx++] = base + 2
    indices[idx++] = base + 3
  }

  return { label, vertices, indices }
}

/**
 * Rotates a GeometryData around the Y axis by `angleRad` (for radial crenellations & crown spikes).
 */
const rotateGeometryY = (geo: GeometryData, angleRad: number): GeometryData => {
  const cos = Math.cos(angleRad)
  const sin = Math.sin(angleRad)
  const out = new Float32Array(geo.vertices)
  const count = out.length / VERTEX_FLOATS
  for (let i = 0; i < count; i++) {
    const b = i * VERTEX_FLOATS
    const px = out[b + 0]!
    const pz = out[b + 2]!
    const nx = out[b + 3]!
    const nz = out[b + 5]!
    out[b + 0] = px * cos + pz * sin
    out[b + 2] = -px * sin + pz * cos
    out[b + 3] = nx * cos + nz * sin
    out[b + 5] = -nx * sin + nz * cos
  }
  return { label: geo.label, vertices: out, indices: new Uint16Array(geo.indices) }
}

// ---- Palettes ----

interface ArmyPalette {
  readonly primary: RgbaTuple
  readonly secondary: RgbaTuple
  readonly trim: RgbaTuple
  readonly foot: RgbaTuple
  readonly accent: RgbaTuple
  readonly gold: RgbaTuple
  readonly crownGlow: RgbaTuple
}

const WHITE_PALETTE: ArmyPalette = {
  primary: [0.93, 0.92, 0.89, 1.0], // Warm sculpted ivory
  secondary: [0.85, 0.85, 0.84, 1.0],
  trim: [0.7, 0.74, 0.8, 1.0], // Brushed silver collar
  foot: [0.22, 0.25, 0.3, 1.0], // Weighted felt foot
  accent: [0.24, 0.88, 0.98, 1.0],
  gold: [0.98, 0.8, 0.24, 1.0],
  crownGlow: [0.32, 0.95, 1.0, 1.0]
}

const BLACK_PALETTE: ArmyPalette = {
  primary: [0.18, 0.2, 0.26, 1.0], // Polished obsidian-ebony
  secondary: [0.25, 0.28, 0.36, 1.0],
  trim: [0.44, 0.49, 0.58, 1.0], // Brushed titanium collar
  foot: [0.09, 0.1, 0.14, 1.0],
  accent: [0.68, 0.48, 0.98, 1.0],
  gold: [0.98, 0.72, 0.22, 1.0],
  crownGlow: [0.98, 0.78, 0.28, 1.0]
}

const paletteOf = (color: PieceColor): ArmyPalette =>
  color === "white" ? WHITE_PALETTE : BLACK_PALETTE

// ---- Sculpted Horse Head helper (used by Knight & Monarch shoulder crests) ----

const buildHorseHeadParts = (
  p: ArmyPalette,
  facingSign: number,
  scale = 1.0
): Array<{ readonly geometry: GeometryData; readonly offset?: Vec3Tuple }> => {
  // Authentic curved Staunton horse silhouette in (y, z) plane, facing `facingSign * +Z`
  const f = (z: number) => z * facingSign * scale
  const y = (v: number) => v * scale

  // Main muscular neck & sculpted head profile (CCW in YZ)
  const headOutline: Array<readonly [number, number]> = [
    [y(0.0), f(-0.18)],
    [y(0.0), f(0.18)],
    [y(0.2), f(0.2)], // chest curve
    [y(0.42), f(0.12)], // throat
    [y(0.48), f(0.22)], // jaw
    [y(0.42), f(0.32)], // chin
    [y(0.49), f(0.37)], // lower muzzle
    [y(0.6), f(0.35)], // nose bridge
    [y(0.72), f(0.18)], // forehead
    [y(0.84), f(0.04)], // crown / poll
    [y(0.74), f(-0.14)], // upper mane
    [y(0.5), f(-0.22)], // mid mane arch
    [y(0.24), f(-0.23)] // lower neck
  ]

  // Slightly narrower cheek/snout layer for 3D sculpted depth
  const cheekOutline: Array<readonly [number, number]> = [
    [y(0.06), f(-0.14)],
    [y(0.06), f(0.14)],
    [y(0.44), f(0.14)],
    [y(0.5), f(0.31)],
    [y(0.59), f(0.29)],
    [y(0.72), f(0.12)],
    [y(0.78), f(0.0)],
    [y(0.48), f(-0.17)]
  ]

  // Sculpted mane crest along the back of the neck
  const maneOutline: Array<readonly [number, number]> = [
    [y(0.1), f(-0.19)],
    [y(0.14), f(-0.27)],
    [y(0.36), f(-0.29)],
    [y(0.58), f(-0.27)],
    [y(0.76), f(-0.19)],
    [y(0.83), f(-0.07)],
    [y(0.72), f(-0.08)],
    [y(0.46), f(-0.16)]
  ]

  // Pointed horse ears
  const earOutline: Array<readonly [number, number]> = [
    [y(0.76), f(-0.02)],
    [y(0.76), f(0.08)],
    [y(0.94), f(0.02)],
    [y(0.9), f(-0.05)]
  ]

  return [
    { geometry: extrudedSilhouette("knight_core", headOutline, 0.11 * scale, p.primary) },
    { geometry: extrudedSilhouette("knight_cheek", cheekOutline, 0.145 * scale, p.secondary) },
    { geometry: extrudedSilhouette("knight_mane", maneOutline, 0.05 * scale, p.trim) },
    {
      geometry: extrudedSilhouette("knight_ear_l", earOutline, 0.026 * scale, p.primary),
      offset: [-0.075 * scale, 0, 0]
    },
    {
      geometry: extrudedSilhouette("knight_ear_r", earOutline, 0.026 * scale, p.primary),
      offset: [0.075 * scale, 0, 0]
    }
  ]
}

// ---- Staunton Chess Piece Builders ----

export const buildChessPieceGeometry = (
  kind: PieceKind,
  color: PieceColor
): GeometryData => {
  const p = paletteOf(color)
  const label = `chess_${color}_${kind}`

  switch (kind) {
    case "pawn": {
      const profile: LathePoint[] = [
        { r: 0.3, y: 0.0, color: p.foot },
        { r: 0.31, y: 0.04, color: p.primary },
        { r: 0.29, y: 0.09, color: p.primary },
        { r: 0.23, y: 0.14, color: p.trim },
        { r: 0.25, y: 0.17, color: p.trim },
        { r: 0.19, y: 0.21, color: p.primary },
        { r: 0.15, y: 0.34, color: p.primary },
        { r: 0.115, y: 0.5, color: p.primary },
        { r: 0.185, y: 0.54, color: p.trim }, // classic Staunton collar
        { r: 0.17, y: 0.57, color: p.trim },
        { r: 0.11, y: 0.6, color: p.primary }
      ]
      return mergeGeometryData(label, [
        { geometry: latheGeometry("pawn_body", profile, p.primary, 20) },
        { geometry: sphereGeometry("pawn_head", 0.165, p.primary, 10, 18), offset: [0, 0.74, 0] }
      ])
    }

    case "rook": {
      const profile: LathePoint[] = [
        { r: 0.35, y: 0.0, color: p.foot },
        { r: 0.36, y: 0.05, color: p.primary },
        { r: 0.33, y: 0.12, color: p.primary },
        { r: 0.26, y: 0.18, color: p.trim },
        { r: 0.28, y: 0.22, color: p.trim },
        { r: 0.23, y: 0.27, color: p.primary },
        { r: 0.21, y: 0.52, color: p.primary },
        { r: 0.19, y: 0.74, color: p.primary },
        { r: 0.25, y: 0.8, color: p.trim }, // turret corbel
        { r: 0.27, y: 0.86, color: p.primary },
        { r: 0.27, y: 0.94, color: p.primary },
        { r: 0.18, y: 0.94, color: p.secondary }
      ]
      const parts: Array<{ readonly geometry: GeometryData; readonly offset?: Vec3Tuple }> = [
        { geometry: latheGeometry("rook_tower", profile, p.primary, 22) }
      ]
      // 6 circularly-arranged battlements (authentic round Staunton rook turret!)
      const merlonCount = 6
      for (let i = 0; i < merlonCount; i++) {
        const angle = (i / merlonCount) * Math.PI * 2
        const merlon = rotateGeometryY(
          chamfer(0.12, 0.16, 0.09, 0.015, p.primary),
          -angle
        )
        parts.push({
          geometry: merlon,
          offset: [Math.sin(angle) * 0.215, 1.01, Math.cos(angle) * 0.215]
        })
      }
      return mergeGeometryData(label, parts)
    }

    case "knight": {
      const facing = color === "white" ? -1 : 1
      const baseProfile: LathePoint[] = [
        { r: 0.35, y: 0.0, color: p.foot },
        { r: 0.36, y: 0.05, color: p.primary },
        { r: 0.33, y: 0.12, color: p.primary },
        { r: 0.26, y: 0.19, color: p.trim },
        { r: 0.28, y: 0.23, color: p.trim },
        { r: 0.23, y: 0.29, color: p.primary },
        { r: 0.2, y: 0.35, color: p.primary }
      ]
      const headParts = buildHorseHeadParts(p, facing, 0.95).map((part) => {
        const angle = color === "white" ? 0.62 : -0.62
        const ox = part.offset?.[0] ?? 0
        const oy = (part.offset?.[1] ?? 0) + 0.32
        const oz = part.offset?.[2] ?? 0
        const cos = Math.cos(angle)
        const sin = Math.sin(angle)
        return {
          geometry: rotateGeometryY(part.geometry, angle),
          offset: [ox * cos + oz * sin, oy, -ox * sin + oz * cos] as Vec3Tuple
        }
      })
      return mergeGeometryData(label, [
        { geometry: latheGeometry("knight_base", baseProfile, p.primary, 22) },
        ...headParts
      ])
    }

    case "bishop": {
      const profile: LathePoint[] = [
        { r: 0.34, y: 0.0, color: p.foot },
        { r: 0.35, y: 0.05, color: p.primary },
        { r: 0.32, y: 0.12, color: p.primary },
        { r: 0.24, y: 0.18, color: p.trim },
        { r: 0.26, y: 0.22, color: p.trim },
        { r: 0.2, y: 0.28, color: p.primary },
        { r: 0.15, y: 0.52, color: p.primary },
        { r: 0.12, y: 0.72, color: p.primary },
        { r: 0.22, y: 0.76, color: p.trim }, // bishop collar
        { r: 0.21, y: 0.8, color: p.trim },
        { r: 0.14, y: 0.84, color: p.primary },
        // Teardrop miter head
        { r: 0.195, y: 0.95, color: p.primary },
        { r: 0.2, y: 1.04, color: p.primary },
        { r: 0.16, y: 1.14, color: p.primary },
        { r: 0.09, y: 1.22, color: p.primary },
        { r: 0.03, y: 1.26, color: p.primary }
      ]
      return mergeGeometryData(label, [
        { geometry: latheGeometry("bishop_body", profile, p.primary, 22) },
        // Accent miter cleft collar band
        {
          geometry: chamfer(0.32, 0.045, 0.06, 0.01, p.accent),
          offset: [0, 1.06, 0.09]
        },
        // Delicate top finial orb
        { geometry: sphereGeometry("bishop_finial", 0.065, p.trim, 8, 14), offset: [0, 1.31, 0] }
      ])
    }

    case "queen": {
      const profile: LathePoint[] = [
        { r: 0.39, y: 0.0, color: p.foot },
        { r: 0.4, y: 0.05, color: p.primary },
        { r: 0.36, y: 0.13, color: p.primary },
        { r: 0.27, y: 0.2, color: p.trim },
        { r: 0.3, y: 0.24, color: p.trim },
        { r: 0.23, y: 0.31, color: p.primary },
        { r: 0.165, y: 0.58, color: p.primary },
        { r: 0.14, y: 0.84, color: p.primary },
        { r: 0.26, y: 0.9, color: p.trim }, // ornate collar
        { r: 0.25, y: 0.95, color: p.trim },
        { r: 0.18, y: 1.0, color: p.primary },
        { r: 0.26, y: 1.16, color: p.primary }, // flared coronet cup
        { r: 0.28, y: 1.24, color: p.trim },
        { r: 0.2, y: 1.24, color: p.secondary },
        { r: 0.16, y: 1.32, color: p.primary }, // domed crown cushion
        { r: 0.06, y: 1.37, color: p.primary }
      ]
      const parts: Array<{ readonly geometry: GeometryData; readonly offset?: Vec3Tuple }> = [
        { geometry: latheGeometry("queen_body", profile, p.primary, 24) },
        { geometry: sphereGeometry("queen_orb", 0.085, p.accent, 8, 16), offset: [0, 1.44, 0] }
      ]
      // 8-point circular Staunton Queen coronet with pearl tips
      const spikeCount = 8
      for (let i = 0; i < spikeCount; i++) {
        const angle = (i / spikeCount) * Math.PI * 2
        const sx = Math.sin(angle) * 0.245
        const sz = Math.cos(angle) * 0.245
        parts.push({
          geometry: cap(0.05, 0.13, p.trim),
          offset: [sx, 1.24, sz]
        })
        parts.push({
          geometry: sphereGeometry(`queen_pearl_${i}`, 0.032, p.accent, 6, 10),
          offset: [sx, 1.38, sz]
        })
      }
      return mergeGeometryData(label, parts)
    }

    case "king": {
      const profile: LathePoint[] = [
        { r: 0.41, y: 0.0, color: p.foot },
        { r: 0.42, y: 0.05, color: p.primary },
        { r: 0.38, y: 0.14, color: p.primary },
        { r: 0.29, y: 0.21, color: p.gold },
        { r: 0.32, y: 0.26, color: p.gold },
        { r: 0.25, y: 0.33, color: p.primary },
        { r: 0.18, y: 0.62, color: p.primary },
        { r: 0.155, y: 0.92, color: p.primary },
        { r: 0.29, y: 0.98, color: p.gold }, // imperial double collar
        { r: 0.28, y: 1.04, color: p.gold },
        { r: 0.2, y: 1.09, color: p.primary },
        { r: 0.28, y: 1.28, color: p.primary }, // flared imperial crown bell
        { r: 0.29, y: 1.34, color: p.gold },
        { r: 0.22, y: 1.4, color: p.primary }, // domed cap
        { r: 0.1, y: 1.44, color: p.primary }
      ]
      return mergeGeometryData(label, [
        { geometry: latheGeometry("king_body", profile, p.primary, 24) },
        // Ornate Staunton Imperial Cross
        { geometry: chamfer(0.09, 0.32, 0.09, 0.02, p.gold), offset: [0, 1.56, 0] },
        { geometry: chamfer(0.28, 0.09, 0.09, 0.02, p.gold), offset: [0, 1.6, 0] },
        { geometry: sphereGeometry("king_cross_center", 0.06, p.gold, 6, 12), offset: [0, 1.6, 0] }
      ])
    }

    case "monarch": {
      // Ascended Royal Monarch — Imperial Staunton Queen body + twin sculpted Knight crests + radiant crown!
      const profile: LathePoint[] = [
        { r: 0.43, y: 0.0, color: p.foot },
        { r: 0.44, y: 0.06, color: p.gold },
        { r: 0.4, y: 0.15, color: p.primary },
        { r: 0.32, y: 0.22, color: p.gold },
        { r: 0.35, y: 0.27, color: p.crownGlow }, // glowing ascension band
        { r: 0.27, y: 0.34, color: p.primary },
        { r: 0.2, y: 0.64, color: p.primary },
        { r: 0.175, y: 0.94, color: p.primary },
        { r: 0.31, y: 1.0, color: p.gold },
        { r: 0.3, y: 1.06, color: p.gold },
        { r: 0.22, y: 1.12, color: p.primary },
        { r: 0.31, y: 1.32, color: p.gold }, // grand sovereign coronet
        { r: 0.32, y: 1.38, color: p.gold },
        { r: 0.22, y: 1.43, color: p.primary },
        { r: 0.1, y: 1.48, color: p.gold }
      ]

      const parts: Array<{ readonly geometry: GeometryData; readonly offset?: Vec3Tuple }> = [
        { geometry: latheGeometry("monarch_body", profile, p.primary, 24) },
        // Radiant diamond sovereign finial
        { geometry: cap(0.14, 0.32, p.crownGlow), offset: [0, 1.46, 0] }
      ]

      // 8-point gilded Queen coronet with glowing tips
      const spikeCount = 8
      for (let i = 0; i < spikeCount; i++) {
        const angle = (i / spikeCount) * Math.PI * 2
        const sx = Math.sin(angle) * 0.28
        const sz = Math.cos(angle) * 0.28
        parts.push({
          geometry: cap(0.055, 0.16, p.gold),
          offset: [sx, 1.36, sz]
        })
        parts.push({
          geometry: sphereGeometry(`monarch_gem_${i}`, 0.036, p.crownGlow, 6, 10),
          offset: [sx, 1.53, sz]
        })
      }

      // Twin sculpted Knight-crest wing pauldrons on left & right flanks (signifying Queen + Knight fusion!)
      const crestOutline: Array<readonly [number, number]> = [
        [0.0, -0.06],
        [0.0, 0.12],
        [0.18, 0.2],
        [0.34, 0.16],
        [0.44, 0.04],
        [0.36, -0.1],
        [0.14, -0.14]
      ]
      const leftCrest = rotateGeometryY(
        extrudedSilhouette("monarch_crest_l", crestOutline, 0.045, p.gold),
        -Math.PI * 0.5
      )
      const rightCrest = rotateGeometryY(
        extrudedSilhouette("monarch_crest_r", crestOutline, 0.045, p.gold),
        Math.PI * 0.5
      )
      parts.push({ geometry: leftCrest, offset: [-0.21, 0.72, 0] })
      parts.push({ geometry: rightCrest, offset: [0.21, 0.72, 0] })

      return mergeGeometryData(label, parts)
    }
  }
}

export const buildMonarchHaloGeometry = (color: PieceColor): GeometryData =>
  RingGeometry.create({
    innerRadius: 0.4,
    outerRadius: 0.49,
    segments: 28,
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
      offset: [0, 0.01, -4.12] // Rank 8 Ascension Rail (White's goal)
    },
    {
      geometry: box(8.32, 0.05, 0.08, [0.96, 0.78, 0.24, 1.0]),
      offset: [0, 0.01, 4.12] // Rank 1 Ascension Rail (Black's goal)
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
