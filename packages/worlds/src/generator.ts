/**
 * Deterministic terrain & landmark generator driven purely by `seed` + `generatorVersion`.
 * Zero `Math.random()`, zero `Date.now()` — produces bit-identical worlds across Chrome,
 * Safari, iOS, Vitest, and Cloud Run.
 */

import {
  SeededRng,
  VERTEX_FLOATS,
  deriveSeed,
  fbm2D,
  fnv1a64Hex,
  type GeometryData,
  type RgbaTuple
} from "@openagentsinc/effect-3d"

export interface GeneratedLandmark {
  readonly id: string
  readonly kind: "solar_row" | "boulder" | "crystal" | "crater_rim"
  readonly x: number
  readonly y: number
  readonly z: number
  readonly scale: number
  readonly rotY: number
  readonly color: RgbaTuple
}

export interface GeneratedWorldLayout {
  readonly seed: string
  readonly generatorVersion: number
  readonly terrainDigest: string
  readonly spawnPoint: readonly [number, number, number]
  readonly roverPose: { readonly x: number; readonly y: number; readonly z: number; readonly rotY: number }
  readonly botPose: { readonly x: number; readonly y: number; readonly z: number; readonly rotY: number }
  readonly landmarks: ReadonlyArray<GeneratedLandmark>
}

export const DEFAULT_GENERATOR_VERSION = 1
export const LATEST_GENERATOR_VERSION = 2
export const SUPPORTED_GENERATOR_VERSIONS = [1, 2] as const

export interface TerrainGenerator {
  readonly version: number
  readonly sampleHeight: (seed: string, x: number, z: number) => number
  readonly generateLayout: (seed: string) => GeneratedWorldLayout
}

const quantize3 = (v: number): number => Math.round(v * 1000) / 1000

const computePlateauBlend = (x: number, z: number): number => {
  const distFromCenter = Math.hypot(x, z)
  if (distFromCenter <= 7.5) return 0
  if (distFromCenter >= 16) return 1
  const t = (distFromCenter - 7.5) / 8.5
  return t * t * (3 - 2 * t)
}

/**
 * Frozen v1 terrain heightfield. Never modify this formula — existing worlds
 * with `generatorVersion: 1` depend on bit-identical heights so placed builds
 * never float or sink across engine upgrades.
 */
const sampleTerrainHeightV1 = (seed: string, x: number, z: number): number => {
  const s = deriveSeed(seed, "mars-terrain", 1)
  const plateauBlend = computePlateauBlend(x, z)

  const ridge = fbm2D(s, x * 0.035, z * 0.035, 4, 2.0, 0.5) * 3.4
  const dunes = fbm2D(deriveSeed(s, "dunes"), x * 0.09, z * 0.09, 2, 2.1, 0.45) * 0.65

  const craterRng = new SeededRng(deriveSeed(s, "crater"))
  const cx = craterRng.range(-26, 26)
  const cz = craterRng.range(-26, 26)
  const craterDist = Math.hypot(x - cx, z - cz)
  const craterR = 11.0
  let craterDelta = 0
  if (craterDist < craterR * 1.35) {
    const u = craterDist / craterR
    if (u < 1) {
      craterDelta = -1.6 * (1 - u * u)
    } else {
      const rim = 1 - (u - 1) / 0.35
      craterDelta = 0.7 * rim * rim
    }
  }

  return quantize3((ridge + dunes + craterDelta) * plateauBlend)
}

/**
 * v2 terrain heightfield with terraced mesa strata outside the flat central
 * build plateau. Routed explicitly when `generatorVersion >= 2`.
 */
const sampleTerrainHeightV2 = (seed: string, x: number, z: number, versionSeed = 2): number => {
  const s = deriveSeed(seed, "mars-terrain", versionSeed)
  const plateauBlend = computePlateauBlend(x, z)

  const ridge = fbm2D(s, x * 0.032, z * 0.032, 4, 2.05, 0.52) * 3.8
  const terrace = Math.round(ridge * 2) / 2
  const blendedRidge = ridge * 0.65 + terrace * 0.35
  const dunes = fbm2D(deriveSeed(s, "dunes"), x * 0.085, z * 0.085, 2, 2.1, 0.45) * 0.55

  const craterRng = new SeededRng(deriveSeed(s, "crater"))
  const cx = craterRng.range(-26, 26)
  const cz = craterRng.range(-26, 26)
  const craterDist = Math.hypot(x - cx, z - cz)
  const craterR = 11.5
  let craterDelta = 0
  if (craterDist < craterR * 1.35) {
    const u = craterDist / craterR
    if (u < 1) {
      craterDelta = -1.75 * (1 - u * u)
    } else {
      const rim = 1 - (u - 1) / 0.35
      craterDelta = 0.78 * rim * rim
    }
  }

  return quantize3((blendedRidge + dunes + craterDelta) * plateauBlend)
}

const generateWorldLayoutWithSampler = (
  seed: string,
  generatorVersion: number,
  sampleHeight: (seed: string, x: number, z: number) => number
): GeneratedWorldLayout => {
  const rng = new SeededRng(deriveSeed(seed, "mars-landmarks", generatorVersion))
  const landmarks: Array<GeneratedLandmark> = []

  for (let i = 0; i < 24; i++) {
    const angle = rng.range(0, Math.PI * 2)
    const radius = rng.range(11, 34)
    const x = quantize3(Math.cos(angle) * radius)
    const z = quantize3(Math.sin(angle) * radius)
    const y = sampleHeight(seed, x, z)
    const shade = rng.range(0.45, 0.72)
    landmarks.push({
      id: `rock-${i}`,
      kind: "boulder",
      x,
      y,
      z,
      scale: quantize3(rng.range(0.65, 2.1)),
      rotY: quantize3(rng.range(0, Math.PI * 2)),
      color: [shade * 0.92, shade * 0.42, shade * 0.28, 1.0]
    })
  }

  for (let i = 0; i < 10; i++) {
    const angle = rng.range(0, Math.PI * 2)
    const radius = rng.range(12, 28)
    const x = quantize3(Math.cos(angle) * radius)
    const z = quantize3(Math.sin(angle) * radius)
    const y = sampleHeight(seed, x, z)
    landmarks.push({
      id: `crystal-${i}`,
      kind: "crystal",
      x,
      y,
      z,
      scale: quantize3(rng.range(0.55, 1.25)),
      rotY: quantize3(rng.range(0, Math.PI * 2)),
      color: [0.22, 0.88, 0.92, 1.0]
    })
  }

  const solarAnchorX = rng.range(-10, -7)
  for (let row = 0; row < 3; row++) {
    const x = quantize3(solarAnchorX)
    const z = quantize3(-8 + row * 3.2)
    const y = sampleHeight(seed, x, z)
    landmarks.push({
      id: `gen-solar-${row}`,
      kind: "solar_row",
      x,
      y,
      z,
      scale: 1,
      rotY: 0.25,
      color: [0.14, 0.36, 0.72, 1.0]
    })
  }

  const roverX = quantize3(rng.range(4.2, 6.2))
  const roverZ = quantize3(rng.range(-3.5, -1.5))
  const botX = quantize3(rng.range(-5.5, -3.5))
  const botZ = quantize3(rng.range(-2.5, 0.5))

  return {
    seed,
    generatorVersion,
    terrainDigest: computeTerrainDigest(seed, generatorVersion),
    spawnPoint: [0, sampleHeight(seed, 0, 0), 3.2],
    roverPose: {
      x: roverX,
      y: sampleHeight(seed, roverX, roverZ),
      z: roverZ,
      rotY: quantize3(rng.range(-0.6, 0.6))
    },
    botPose: {
      x: botX,
      y: sampleHeight(seed, botX, botZ),
      z: botZ,
      rotY: quantize3(rng.range(-0.5, 0.8))
    },
    landmarks
  }
}

const TERRAIN_GENERATOR_V1: TerrainGenerator = {
  version: 1,
  sampleHeight: sampleTerrainHeightV1,
  generateLayout: (seed) => generateWorldLayoutWithSampler(seed, 1, sampleTerrainHeightV1)
}

const TERRAIN_GENERATOR_V2: TerrainGenerator = {
  version: 2,
  sampleHeight: (seed, x, z) => sampleTerrainHeightV2(seed, x, z, 2),
  generateLayout: (seed) =>
    generateWorldLayoutWithSampler(seed, 2, (s, x, z) => sampleTerrainHeightV2(s, x, z, 2))
}

/**
 * Resolves the deterministic terrain generator pinned to `generatorVersion`.
 * Explicit routing guarantees v1 terrain never shifts when v2+ is introduced.
 */
export const getTerrainGenerator = (
  generatorVersion = DEFAULT_GENERATOR_VERSION
): TerrainGenerator => {
  if (!Number.isFinite(generatorVersion) || generatorVersion <= 1) {
    return TERRAIN_GENERATOR_V1
  }
  const version = Math.trunc(generatorVersion)
  if (version === 1) return TERRAIN_GENERATOR_V1
  if (version === 2) return TERRAIN_GENERATOR_V2
  return {
    version,
    sampleHeight: (seed, x, z) => sampleTerrainHeightV2(seed, x, z, version),
    generateLayout: (seed) =>
      generateWorldLayoutWithSampler(seed, version, (s, x, z) =>
        sampleTerrainHeightV2(s, x, z, version)
      )
  }
}

/**
 * Deterministic terrain heightfield (in metres) for any `(seed, x, z)`.
 */
export const sampleTerrainHeight = (
  seed: string,
  x: number,
  z: number,
  generatorVersion = DEFAULT_GENERATOR_VERSION
): number => getTerrainGenerator(generatorVersion).sampleHeight(seed, x, z)

/**
 * Computes a compact 8-char hex fingerprint of the generated terrain so any two
 * devices entering the same seed verify bit-identical generation immediately.
 */
export const computeTerrainDigest = (
  seed: string,
  generatorVersion = DEFAULT_GENERATOR_VERSION
): string => {
  const samples: Array<number> = []
  for (let gx = -20; gx <= 20; gx += 5) {
    for (let gz = -20; gz <= 20; gz += 5) {
      samples.push(sampleTerrainHeight(seed, gx, gz, generatorVersion))
    }
  }
  return fnv1a64Hex(`${seed}:v${generatorVersion}:${samples.join(",")}`).slice(0, 8).toUpperCase()
}

export const generateWorldLayout = (
  seed: string,
  generatorVersion = DEFAULT_GENERATOR_VERSION
): GeneratedWorldLayout => getTerrainGenerator(generatorVersion).generateLayout(seed)

export const buildTerrainGeometry = (
  seed: string,
  halfExtent = 32,
  step = 2,
  nightMode = false,
  generatorVersion = DEFAULT_GENERATOR_VERSION
): GeometryData => {
  const cols = Math.floor((halfExtent * 2) / step)
  const vertsPerRow = cols + 1
  const vertexCount = vertsPerRow * vertsPerRow
  const vertices = new Float32Array(vertexCount * VERTEX_FLOATS)
  const indices = new Uint16Array(cols * cols * 6)

  const heights = new Float32Array(vertexCount)
  for (let iz = 0; iz <= cols; iz++) {
    const z = -halfExtent + iz * step
    for (let ix = 0; ix <= cols; ix++) {
      const x = -halfExtent + ix * step
      heights[iz * vertsPerRow + ix] = sampleTerrainHeight(seed, x, z, generatorVersion)
    }
  }

  const lightMul = nightMode ? 0.42 : 1.0

  for (let iz = 0; iz <= cols; iz++) {
    const z = -halfExtent + iz * step
    for (let ix = 0; ix <= cols; ix++) {
      const x = -halfExtent + ix * step
      const idx = iz * vertsPerRow + ix
      const h = heights[idx]!

      const hL = heights[iz * vertsPerRow + Math.max(0, ix - 1)]!
      const hR = heights[iz * vertsPerRow + Math.min(cols, ix + 1)]!
      const hD = heights[Math.max(0, iz - 1) * vertsPerRow + ix]!
      const hU = heights[Math.min(cols, iz + 1) * vertsPerRow + ix]!

      let nx = (hL - hR) / (2 * step)
      let ny = 1
      let nz = (hD - hU) / (2 * step)
      const len = Math.hypot(nx, ny, nz) || 1
      nx /= len
      ny /= len
      nz /= len

      const rDist = Math.hypot(x, z)
      const isPad = rDist < 6.8
      const elev = Math.max(-1, Math.min(1, h / 3.0))
      const checker = ((ix + iz) & 1) === 0 ? 1.0 : 0.94

      let r = (0.72 + elev * 0.14) * checker * lightMul
      let g = (0.33 + elev * 0.08) * checker * lightMul
      let b = (0.21 + elev * 0.04) * checker * lightMul

      if (isPad) {
        r = 0.34 * checker * lightMul
        g = 0.25 * checker * lightMul
        b = 0.24 * checker * lightMul
      }

      const base = idx * VERTEX_FLOATS
      vertices[base + 0] = x
      vertices[base + 1] = h
      vertices[base + 2] = z
      vertices[base + 3] = nx
      vertices[base + 4] = ny
      vertices[base + 5] = nz
      vertices[base + 6] = r
      vertices[base + 7] = g
      vertices[base + 8] = b
      vertices[base + 9] = 1.0
    }
  }

  let cursor = 0
  for (let iz = 0; iz < cols; iz++) {
    for (let ix = 0; ix < cols; ix++) {
      const v00 = iz * vertsPerRow + ix
      const v10 = v00 + 1
      const v01 = v00 + vertsPerRow
      const v11 = v01 + 1
      indices[cursor++] = v00
      indices[cursor++] = v01
      indices[cursor++] = v10
      indices[cursor++] = v10
      indices[cursor++] = v01
      indices[cursor++] = v11
    }
  }

  return {
    label: `terrain-${seed}`,
    vertices,
    indices
  }
}
