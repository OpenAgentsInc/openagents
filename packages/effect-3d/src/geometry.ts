import type { RgbaTuple, Vec3Tuple } from "./math.ts"

/**
 * Interleaved vertex layout:
 *   - position: vec3<f32> (floats 0..2)
 *   - normal:   vec3<f32> (floats 3..5)
 *   - color:    vec4<f32> (floats 6..9)
 * Total stride = 10 floats (40 bytes), aligned cleanly for WebGPU vertex buffers.
 */
export const VERTEX_FLOATS = 10
export const VERTEX_STRIDE_BYTES = VERTEX_FLOATS * 4

export interface GeometryData {
  readonly label: string
  readonly vertices: Float32Array
  readonly indices: Uint16Array
}

const DEFAULT_DARK_CORE_RGBA: RgbaTuple = [0.008, 0.008, 0.008, 1.0]
const DEFAULT_RING_RGBA: RgbaTuple = [0.94, 0.94, 0.94, 1.0]

const writeVertex = (
  vertices: Float32Array,
  vertexIndex: number,
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  color: RgbaTuple
): void => {
  const base = vertexIndex * VERTEX_FLOATS
  vertices[base + 0] = px
  vertices[base + 1] = py
  vertices[base + 2] = pz
  vertices[base + 3] = nx
  vertices[base + 4] = ny
  vertices[base + 5] = nz
  vertices[base + 6] = color[0]
  vertices[base + 7] = color[1]
  vertices[base + 8] = color[2]
  vertices[base + 9] = color[3]
}

const computeTriNormal = (
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): readonly [number, number, number] => {
  const e1x = bx - ax
  const e1y = by - ay
  const e1z = bz - az
  const e2x = cx - ax
  const e2y = cy - ay
  const e2z = cz - az
  const nx = e1y * e2z - e1z * e2y
  const ny = e1z * e2x - e1x * e2z
  const nz = e1x * e2y - e1y * e2x
  const len = Math.hypot(nx, ny, nz)
  if (len < 1e-8) return [0, 1, 0]
  return [nx / len, ny / len, nz / len]
}

const pushFlatQuad = (
  vertices: Float32Array,
  indices: Uint16Array,
  vStart: number,
  iStart: number,
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  p2: Vec3Tuple,
  p3: Vec3Tuple,
  color: RgbaTuple,
  explicitNormal?: readonly [number, number, number]
): void => {
  const [nx, ny, nz] =
    explicitNormal ?? computeTriNormal(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2])
  writeVertex(vertices, vStart + 0, p0[0], p0[1], p0[2], nx, ny, nz, color)
  writeVertex(vertices, vStart + 1, p1[0], p1[1], p1[2], nx, ny, nz, color)
  writeVertex(vertices, vStart + 2, p2[0], p2[1], p2[2], nx, ny, nz, color)
  writeVertex(vertices, vStart + 3, p3[0], p3[1], p3[2], nx, ny, nz, color)
  indices[iStart + 0] = vStart + 0
  indices[iStart + 1] = vStart + 1
  indices[iStart + 2] = vStart + 2
  indices[iStart + 3] = vStart + 0
  indices[iStart + 4] = vStart + 2
  indices[iStart + 5] = vStart + 3
}

/**
 * Merges multiple `GeometryData` parts (with optional per-part translation offsets) into a
 * single indexed `GeometryData` buffer so multi-part silhouettes render in 1 GPU draw call.
 */
export const mergeGeometryData = (
  label: string,
  parts: ReadonlyArray<{
    readonly geometry: GeometryData
    readonly offset?: Vec3Tuple | undefined
  }>
): GeometryData => {
  let totalVerts = 0
  let totalIndices = 0
  for (let i = 0; i < parts.length; i++) {
    const g = parts[i]!.geometry
    totalVerts += Math.floor(g.vertices.length / VERTEX_FLOATS)
    totalIndices += g.indices.length
  }
  const vertices = new Float32Array(totalVerts * VERTEX_FLOATS)
  const indices = new Uint16Array(totalIndices)
  let vCursor = 0
  let iCursor = 0

  for (let p = 0; p < parts.length; p++) {
    const part = parts[p]!
    const g = part.geometry
    const ox = part.offset?.[0] ?? 0
    const oy = part.offset?.[1] ?? 0
    const oz = part.offset?.[2] ?? 0
    const vCount = Math.floor(g.vertices.length / VERTEX_FLOATS)
    vertices.set(g.vertices, vCursor * VERTEX_FLOATS)
    if (ox !== 0 || oy !== 0 || oz !== 0) {
      for (let v = 0; v < vCount; v++) {
        const base = (vCursor + v) * VERTEX_FLOATS
        vertices[base + 0] = vertices[base + 0]! + ox
        vertices[base + 1] = vertices[base + 1]! + oy
        vertices[base + 2] = vertices[base + 2]! + oz
      }
    }
    for (let idx = 0; idx < g.indices.length; idx++) {
      indices[iCursor + idx] = g.indices[idx]! + vCursor
    }
    vCursor += vCount
    iCursor += g.indices.length
  }

  return { label, vertices, indices }
}

/**
 * Computes the counter-clockwise (when viewed from `+Y`) XZ footprint points for a chamfered box.
 * Returns 8 vertices when `chamfer > 0` or 4 rectangle corners when `chamfer <= 0`.
 */
export const computeChamferFootprintXZ = (
  width: number,
  depth: number,
  chamfer: number
): ReadonlyArray<readonly [x: number, z: number]> => {
  const hx = Math.max(1e-4, width * 0.5)
  const hz = Math.max(1e-4, depth * 0.5)
  const c = Math.max(0, Math.min(chamfer, Math.min(hx, hz) * 0.9))
  if (c <= 1e-6) {
    // CCW when viewed from +Y (+X right, +Z down): (-x,+z) -> (+x,+z) -> (+x,-z) -> (-x,-z)
    return [
      [-hx, hz],
      [hx, hz],
      [hx, -hz],
      [-hx, -hz]
    ]
  }
  return [
    [-hx + c, hz],
    [hx - c, hz],
    [hx, hz - c],
    [hx, -hz + c],
    [hx - c, -hz],
    [-hx + c, -hz],
    [-hx, -hz + c],
    [-hx, hz - c]
  ]
}

export const BoxGeometry = {
  create(
    width = 1,
    height = 1,
    depth = 1,
    faceColors?: ReadonlyArray<RgbaTuple>
  ): GeometryData {
    const hx = width * 0.5
    const hy = height * 0.5
    const hz = depth * 0.5

    const defaultPalette: ReadonlyArray<RgbaTuple> = faceColors ?? [
      [0.32, 0.72, 1.0, 1.0], // +Z front (cyan-blue)
      [0.24, 0.52, 0.92, 1.0], // -Z back
      [0.45, 0.86, 0.68, 1.0], // +Y top (mint)
      [0.18, 0.34, 0.58, 1.0], // -Y bottom
      [0.98, 0.58, 0.32, 1.0], // +X right (warm orange)
      [0.86, 0.38, 0.58, 1.0] // -X left (coral)
    ]

    const faces: ReadonlyArray<{
      readonly normal: readonly [number, number, number]
      readonly corners: ReadonlyArray<readonly [number, number, number]>
    }> = [
      // +Z
      {
        normal: [0, 0, 1],
        corners: [
          [-hx, -hy, hz],
          [hx, -hy, hz],
          [hx, hy, hz],
          [-hx, hy, hz]
        ]
      },
      // -Z
      {
        normal: [0, 0, -1],
        corners: [
          [hx, -hy, -hz],
          [-hx, -hy, -hz],
          [-hx, hy, -hz],
          [hx, hy, -hz]
        ]
      },
      // +Y
      {
        normal: [0, 1, 0],
        corners: [
          [-hx, hy, hz],
          [hx, hy, hz],
          [hx, hy, -hz],
          [-hx, hy, -hz]
        ]
      },
      // -Y
      {
        normal: [0, -1, 0],
        corners: [
          [-hx, -hy, -hz],
          [hx, -hy, -hz],
          [hx, -hy, hz],
          [-hx, -hy, hz]
        ]
      },
      // +X
      {
        normal: [1, 0, 0],
        corners: [
          [hx, -hy, hz],
          [hx, -hy, -hz],
          [hx, hy, -hz],
          [hx, hy, hz]
        ]
      },
      // -X
      {
        normal: [-1, 0, 0],
        corners: [
          [-hx, -hy, -hz],
          [-hx, -hy, hz],
          [-hx, hy, hz],
          [-hx, hy, -hz]
        ]
      }
    ]

    const vertices = new Float32Array(24 * VERTEX_FLOATS)
    const indices = new Uint16Array(36)

    for (let f = 0; f < faces.length; f++) {
      const face = faces[f]!
      const color = defaultPalette[f % defaultPalette.length]!
      for (let c = 0; c < 4; c++) {
        const corner = face.corners[c]!
        const base = (f * 4 + c) * VERTEX_FLOATS
        vertices[base + 0] = corner[0]
        vertices[base + 1] = corner[1]
        vertices[base + 2] = corner[2]
        vertices[base + 3] = face.normal[0]
        vertices[base + 4] = face.normal[1]
        vertices[base + 5] = face.normal[2]
        vertices[base + 6] = color[0]
        vertices[base + 7] = color[1]
        vertices[base + 8] = color[2]
        vertices[base + 9] = color[3]
      }
      const v0 = f * 4
      const idxBase = f * 6
      indices[idxBase + 0] = v0 + 0
      indices[idxBase + 1] = v0 + 1
      indices[idxBase + 2] = v0 + 2
      indices[idxBase + 3] = v0 + 0
      indices[idxBase + 4] = v0 + 2
      indices[idxBase + 5] = v0 + 3
    }

    return {
      label: `BoxGeometry(${width}x${height}x${depth})`,
      vertices,
      indices
    }
  }
}

export interface PlinthGeometryOptions {
  readonly bottomWidth?: number | undefined
  readonly bottomDepth?: number | undefined
  readonly topWidth?: number | undefined
  readonly topDepth?: number | undefined
  readonly height?: number | undefined
  readonly color?: RgbaTuple | undefined
  readonly centeredY?: boolean | undefined
}

/**
 * Stepped sloped pyramidal frustum matching the canonical Pylon plinth (`PLINTH = 0.12`,
 * bottom half-extent `0.44`, top half-extent `0.36`, grounded at `y = 0..height`).
 */
export const PlinthGeometry = {
  create(options?: PlinthGeometryOptions): GeometryData {
    const bottomWidth = Math.max(1e-4, options?.bottomWidth ?? 0.88)
    const bottomDepth = Math.max(1e-4, options?.bottomDepth ?? 0.88)
    const topWidth = Math.max(1e-4, options?.topWidth ?? 0.72)
    const topDepth = Math.max(1e-4, options?.topDepth ?? 0.72)
    const height = Math.max(1e-4, options?.height ?? 0.12)
    const color = options?.color ?? DEFAULT_DARK_CORE_RGBA
    const y0 = options?.centeredY ? -height * 0.5 : 0
    const y1 = y0 + height

    const bx = bottomWidth * 0.5
    const bz = bottomDepth * 0.5
    const tx = topWidth * 0.5
    const tz = topDepth * 0.5

    const vertices = new Float32Array(24 * VERTEX_FLOATS)
    const indices = new Uint16Array(36)

    // +Z sloped face
    pushFlatQuad(
      vertices,
      indices,
      0,
      0,
      [-bx, y0, bz],
      [bx, y0, bz],
      [tx, y1, tz],
      [-tx, y1, tz],
      color
    )
    // -Z sloped face
    pushFlatQuad(
      vertices,
      indices,
      4,
      6,
      [bx, y0, -bz],
      [-bx, y0, -bz],
      [-tx, y1, -tz],
      [tx, y1, -tz],
      color
    )
    // +X sloped face
    pushFlatQuad(
      vertices,
      indices,
      8,
      12,
      [bx, y0, bz],
      [bx, y0, -bz],
      [tx, y1, -tz],
      [tx, y1, tz],
      color
    )
    // -X sloped face
    pushFlatQuad(
      vertices,
      indices,
      12,
      18,
      [-bx, y0, -bz],
      [-bx, y0, bz],
      [-tx, y1, tz],
      [-tx, y1, -tz],
      color
    )
    // +Y top face
    pushFlatQuad(
      vertices,
      indices,
      16,
      24,
      [-tx, y1, tz],
      [tx, y1, tz],
      [tx, y1, -tz],
      [-tx, y1, -tz],
      color,
      [0, 1, 0]
    )
    // -Y bottom face
    pushFlatQuad(
      vertices,
      indices,
      20,
      30,
      [-bx, y0, -bz],
      [bx, y0, -bz],
      [bx, y0, bz],
      [-bx, y0, bz],
      color,
      [0, -1, 0]
    )

    return {
      label: `PlinthGeometry(${bottomWidth}x${height}x${bottomDepth})`,
      vertices,
      indices
    }
  }
}

export interface OctahedronCapGeometryOptions {
  readonly radius?: number | undefined
  readonly height?: number | undefined
  /** Equatorial height fraction in `[0.05, 0.95]` (default `0.11 / 0.27` matching `newland.coax`). */
  readonly midFraction?: number | undefined
  /** Number of lateral facets around the equator (default `4` = octahedron, min `3`). */
  readonly sides?: number | undefined
  /** Equatorial Y-axis rotation in radians (default `Math.PI / 4`). */
  readonly rotationY?: number | undefined
  readonly color?: RgbaTuple | undefined
  readonly centeredY?: boolean | undefined
}

/**
 * Faceted bipyramid / octahedral crystal cap matching the unified pylon crystal crown
 * (`radius = 0.13`, `height = 0.27`, equator at `y = 0.11`, rotated `π/4`) and usable for
 * faceted cloud spires and diamond data packets.
 */
export const OctahedronCapGeometry = {
  create(options?: OctahedronCapGeometryOptions): GeometryData {
    const radius = Math.max(1e-4, options?.radius ?? 0.13)
    const height = Math.max(1e-4, options?.height ?? 0.27)
    const midFraction = Math.min(0.95, Math.max(0.05, options?.midFraction ?? 0.11 / 0.27))
    const sides = Math.max(3, Math.min(32, Math.floor(options?.sides ?? 4)))
    const rotationY = options?.rotationY ?? Math.PI * 0.25
    const color = options?.color ?? DEFAULT_DARK_CORE_RGBA
    const yBot = options?.centeredY ? -height * 0.5 : 0
    const yTop = yBot + height
    const yMid = yBot + height * midFraction

    const triCount = sides * 2
    const vertices = new Float32Array(triCount * 3 * VERTEX_FLOATS)
    const indices = new Uint16Array(triCount * 3)
    let vCursor = 0
    let iCursor = 0

    for (let k = 0; k < sides; k++) {
      const a0 = rotationY + (k * Math.PI * 2) / sides
      const a1 = rotationY + ((k + 1) * Math.PI * 2) / sides
      const m0x = radius * Math.cos(a0)
      const m0z = radius * Math.sin(a0)
      const m1x = radius * Math.cos(a1)
      const m1z = radius * Math.sin(a1)

      // Upper facet: (m0, top, m1) -> outward CCW normal
      const [unx, uny, unz] = computeTriNormal(m0x, yMid, m0z, 0, yTop, 0, m1x, yMid, m1z)
      writeVertex(vertices, vCursor + 0, m0x, yMid, m0z, unx, uny, unz, color)
      writeVertex(vertices, vCursor + 1, 0, yTop, 0, unx, uny, unz, color)
      writeVertex(vertices, vCursor + 2, m1x, yMid, m1z, unx, uny, unz, color)
      indices[iCursor + 0] = vCursor + 0
      indices[iCursor + 1] = vCursor + 1
      indices[iCursor + 2] = vCursor + 2
      vCursor += 3
      iCursor += 3

      // Lower facet: (m0, m1, bot) -> outward CCW normal
      const [lnx, lny, lnz] = computeTriNormal(m0x, yMid, m0z, m1x, yMid, m1z, 0, yBot, 0)
      writeVertex(vertices, vCursor + 0, m0x, yMid, m0z, lnx, lny, lnz, color)
      writeVertex(vertices, vCursor + 1, m1x, yMid, m1z, lnx, lny, lnz, color)
      writeVertex(vertices, vCursor + 2, 0, yBot, 0, lnx, lny, lnz, color)
      indices[iCursor + 0] = vCursor + 0
      indices[iCursor + 1] = vCursor + 1
      indices[iCursor + 2] = vCursor + 2
      vCursor += 3
      iCursor += 3
    }

    return {
      label: `OctahedronCapGeometry(r=${radius},h=${height},sides=${sides})`,
      vertices,
      indices
    }
  }
}

export interface RingGeometryOptions {
  readonly innerRadius?: number | undefined
  readonly outerRadius?: number | undefined
  readonly segments?: number | undefined
  readonly thetaStart?: number | undefined
  readonly thetaLength?: number | undefined
  /** Optional vertical extrusion height (`0` = flat XZ annular ring facing `+Y`). */
  readonly height?: number | undefined
  readonly color?: RgbaTuple | undefined
}

/**
 * Procedural XZ annular ring (flat disc when `height === 0`, or 3D extruded ring prism when
 * `height > 0`) suitable for plinth capacity rings, hovering cloud halos, and floor indicators.
 */
export const RingGeometry = {
  create(options?: RingGeometryOptions): GeometryData {
    const rawInner = Math.max(0.001, options?.innerRadius ?? 0.5)
    const outerRadius = Math.max(rawInner + 0.001, options?.outerRadius ?? 0.62)
    const innerRadius = rawInner
    const segments = Math.max(3, Math.min(128, Math.floor(options?.segments ?? 32)))
    const thetaStart = options?.thetaStart ?? 0
    const thetaLength = Math.max(0.01, Math.min(Math.PI * 2, options?.thetaLength ?? Math.PI * 2))
    const height = Math.max(0, options?.height ?? 0)
    const color = options?.color ?? DEFAULT_RING_RGBA

    const extruded = height > 1e-6
    const quadsPerSeg = extruded ? 4 : 1
    const vertices = new Float32Array(segments * quadsPerSeg * 4 * VERTEX_FLOATS)
    const indices = new Uint16Array(segments * quadsPerSeg * 6)
    let vCursor = 0
    let iCursor = 0

    const yTop = extruded ? height * 0.5 : 0
    const yBot = extruded ? -height * 0.5 : 0

    for (let s = 0; s < segments; s++) {
      const a0 = thetaStart + (s / segments) * thetaLength
      const a1 = thetaStart + ((s + 1) / segments) * thetaLength
      const c0 = Math.cos(a0)
      const s0 = Math.sin(a0)
      const c1 = Math.cos(a1)
      const s1 = Math.sin(a1)

      const i0x = innerRadius * c0
      const i0z = innerRadius * s0
      const i1x = innerRadius * c1
      const i1z = innerRadius * s1
      const o0x = outerRadius * c0
      const o0z = outerRadius * s0
      const o1x = outerRadius * c1
      const o1z = outerRadius * s1

      // Top (+Y) annular quad
      pushFlatQuad(
        vertices,
        indices,
        vCursor,
        iCursor,
        [i0x, yTop, i0z],
        [i1x, yTop, i1z],
        [o1x, yTop, o1z],
        [o0x, yTop, o0z],
        color,
        [0, 1, 0]
      )
      vCursor += 4
      iCursor += 6

      if (extruded) {
        // Bottom (-Y) annular quad
        pushFlatQuad(
          vertices,
          indices,
          vCursor,
          iCursor,
          [i0x, yBot, i0z],
          [o0x, yBot, o0z],
          [o1x, yBot, o1z],
          [i1x, yBot, i1z],
          color,
          [0, -1, 0]
        )
        vCursor += 4
        iCursor += 6

        // Outer wall (facing outward radially)
        pushFlatQuad(
          vertices,
          indices,
          vCursor,
          iCursor,
          [o0x, yBot, o0z],
          [o0x, yTop, o0z],
          [o1x, yTop, o1z],
          [o1x, yBot, o1z],
          color
        )
        vCursor += 4
        iCursor += 6

        // Inner wall (facing inward toward center)
        pushFlatQuad(
          vertices,
          indices,
          vCursor,
          iCursor,
          [i0x, yBot, i0z],
          [i1x, yBot, i1z],
          [i1x, yTop, i1z],
          [i0x, yTop, i0z],
          color
        )
        vCursor += 4
        iCursor += 6
      }
    }

    return {
      label: `RingGeometry(${innerRadius}-${outerRadius},seg=${segments})`,
      vertices,
      indices
    }
  }
}

export interface ChamferBoxGeometryOptions {
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly depth?: number | undefined
  /** 45-degree corner chamfer inset in world units (defaults to `min(width, depth) * 0.14`). */
  readonly chamfer?: number | undefined
  readonly color?: RgbaTuple | undefined
}

/**
 * Dark-core architectural box with 45-degree vertical corner chamfers (octagonal cross-section)
 * matching the Grid / Expanse monolith silhouette. Falls back cleanly to a 6-face box when
 * `chamfer <= 0`.
 */
export const ChamferBoxGeometry = {
  create(options?: ChamferBoxGeometryOptions): GeometryData {
    const width = Math.max(1e-4, options?.width ?? 1)
    const height = Math.max(1e-4, options?.height ?? 1)
    const depth = Math.max(1e-4, options?.depth ?? 1)
    const chamfer = options?.chamfer ?? Math.min(width, depth) * 0.14
    const color = options?.color ?? DEFAULT_DARK_CORE_RGBA

    const footprint = computeChamferFootprintXZ(width, depth, chamfer)
    const n = footprint.length
    const hy = height * 0.5

    // Top cap (n verts, (n-2)*3 indices) + bottom cap (n verts, (n-2)*3 indices) + n side quads (4n verts, 6n indices)
    const capTriCount = n - 2
    const totalVerts = n * 2 + n * 4
    const totalIndices = capTriCount * 3 * 2 + n * 6

    const vertices = new Float32Array(totalVerts * VERTEX_FLOATS)
    const indices = new Uint16Array(totalIndices)
    let vCursor = 0
    let iCursor = 0

    // Top cap (+Y)
    const topStart = vCursor
    for (let i = 0; i < n; i++) {
      const [px, pz] = footprint[i]!
      writeVertex(vertices, vCursor++, px, hy, pz, 0, 1, 0, color)
    }
    for (let i = 1; i < n - 1; i++) {
      indices[iCursor++] = topStart
      indices[iCursor++] = topStart + i
      indices[iCursor++] = topStart + i + 1
    }

    // Bottom cap (-Y)
    const botStart = vCursor
    for (let i = 0; i < n; i++) {
      const [px, pz] = footprint[i]!
      writeVertex(vertices, vCursor++, px, -hy, pz, 0, -1, 0, color)
    }
    for (let i = 1; i < n - 1; i++) {
      indices[iCursor++] = botStart
      indices[iCursor++] = botStart + i + 1
      indices[iCursor++] = botStart + i
    }

    // Lateral walls (exact outward normals on axis and 45-degree bevel faces)
    for (let i = 0; i < n; i++) {
      const [x0, z0] = footprint[i]!
      const [x1, z1] = footprint[(i + 1) % n]!
      pushFlatQuad(
        vertices,
        indices,
        vCursor,
        iCursor,
        [x0, -hy, z0],
        [x1, -hy, z1],
        [x1, hy, z1],
        [x0, hy, z0],
        color
      )
      vCursor += 4
      iCursor += 6
    }

    return {
      label: `ChamferBoxGeometry(${width}x${height}x${depth},c=${chamfer.toFixed(3)})`,
      vertices,
      indices
    }
  }
}

export interface GridQuadGeometryOptions {
  /** Half-extent along both X and Z axes (default `264`, matching `metaverse/worlds/grid.coax`). */
  readonly extent?: number | undefined
  readonly yOffset?: number | undefined
  /** Optional uniform grid subdivision per axis (`1..64`, default `1` = 2 triangles). */
  readonly segments?: number | undefined
  readonly color?: RgbaTuple | undefined
}

/**
 * Procedural XZ floor quad spanning `[-extent, +extent]` at `y = yOffset`, facing `+Y`.
 */
export const GridQuadGeometry = {
  create(options?: GridQuadGeometryOptions): GeometryData {
    const extent = Math.max(0.5, options?.extent ?? 264)
    const yOffset = options?.yOffset ?? 0
    const segments = Math.max(1, Math.min(64, Math.floor(options?.segments ?? 1)))
    const color = options?.color ?? [0, 0, 0, 1]

    const cols = segments + 1
    const vertices = new Float32Array(cols * cols * VERTEX_FLOATS)
    const indices = new Uint16Array(segments * segments * 6)
    const step = (extent * 2) / segments

    for (let iz = 0; iz <= segments; iz++) {
      const z = -extent + iz * step
      for (let ix = 0; ix <= segments; ix++) {
        const x = -extent + ix * step
        writeVertex(vertices, iz * cols + ix, x, yOffset, z, 0, 1, 0, color)
      }
    }

    let iCursor = 0
    for (let iz = 0; iz < segments; iz++) {
      for (let ix = 0; ix < segments; ix++) {
        // Cell corners: (x0, z1) -> (x1, z1) -> (x1, z0) -> (x0, z0) => CCW +Y normal
        const bl = (iz + 1) * cols + ix
        const br = (iz + 1) * cols + (ix + 1)
        const tr = iz * cols + (ix + 1)
        const tl = iz * cols + ix
        indices[iCursor++] = bl
        indices[iCursor++] = br
        indices[iCursor++] = tr
        indices[iCursor++] = bl
        indices[iCursor++] = tr
        indices[iCursor++] = tl
      }
    }

    return {
      label: `GridQuadGeometry(extent=${extent},seg=${segments})`,
      vertices,
      indices
    }
  }
}

/**
 * Canonical WebGPU WGSL directional-lit shader shared across Browser WebGPU and Native `wgpu`.
 */
export const DEFAULT_LIT_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  lightDirAndAmbient: vec4<f32>,
  lightColor: vec4<f32>,
}

struct ObjectUniforms {
  model: mat4x4<f32>,
  tint: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> objects: array<ObjectUniforms>;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec4<f32>,
}

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) color: vec4<f32>,
}

@vertex
fn vs_main(in: VertexInput, @builtin(instance_index) instanceIdx: u32) -> VertexOutput {
  let obj = objects[instanceIdx];
  let worldPos = obj.model * vec4<f32>(in.position, 1.0);
  var out: VertexOutput;
  out.clipPos = frame.viewProj * worldPos;
  out.worldNormal = normalize((obj.model * vec4<f32>(in.normal, 0.0)).xyz);
  out.color = in.color * obj.tint;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let n = normalize(in.worldNormal);
  let l = normalize(frame.lightDirAndAmbient.xyz);
  let ambient = frame.lightDirAndAmbient.w;
  let ndotl = max(dot(n, l), 0.0);
  let lit = in.color.rgb * (vec3<f32>(ambient) + frame.lightColor.rgb * ndotl);
  return vec4<f32>(clamp(lit, vec3<f32>(0.0), vec3<f32>(1.0)), in.color.a);
}
`
