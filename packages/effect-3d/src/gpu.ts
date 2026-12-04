import { Context, Effect, Layer, Scope } from "effect"
import type {
  CustomPassContext,
  CustomPassStage,
  EntityId,
  GridPlaneState,
  SceneSnapshot
} from "./ecs.ts"
import {
  GpuUnavailableError,
  OutOfVramError,
  PickingError,
  PipelineCompileError,
  ShaderCompileError
} from "./errors.ts"
import {
  DEFAULT_LIT_WGSL,
  VERTEX_FLOATS,
  VERTEX_STRIDE_BYTES,
  type GeometryData
} from "./geometry.ts"
import { mat4Create } from "./math.ts"
import {
  getDefaultMsdfAtlas,
  sampleMsdfAtlasCoverage,
  type MsdfFontAtlas
} from "./msdf-text.ts"
import {
  BLOOM_BLUR_WGSL,
  BLOOM_EXTRACT_WGSL,
  DEFAULT_RENDER_GRAPH_CONFIG,
  GRID_PLANE_WGSL,
  HUD_QUAD_BYTES,
  HUD_QUAD_FLOATS,
  HUD_QUAD_WGSL,
  INSTANCED_MESH_WGSL,
  INSTANCE_FLAG_HIDDEN,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  INSTANCE_STRIDE_BYTES,
  INSTANCE_STRIDE_FLOATS,
  MAX_HUD_QUADS,
  PICK_ID_WGSL,
  TONEMAP_COMPOSITE_WGSL,
  bloomMix,
  bloomShare,
  computeBloomMipChain,
  decodeHudQuadKind,
  evaluateHudQuadCoverage,
  isBloomActive,
  liftBlack,
  luminanceRgb,
  resolveRenderGraphConfig,
  tonemapExponential,
  type BloomMipSpec,
  type RenderGraphConfig,
  type RenderGraphConfigPatch
} from "./render-graph.ts"
import {
  MAX_STROKE_SEGMENTS,
  STROKE_SEGMENT_BYTES,
  STROKE_SEGMENT_FLOATS,
  STROKE_WGSL,
  clipSegmentToNearPlane,
  decodeStrokeMode,
  evaluateStrokeSdf,
  packStrokeSegment,
  type StrokeSegmentInput
} from "./stroke.ts"

export type GpuBackendKind = "webgpu" | "canvas2d" | "software" | "native-wgpu"

export interface GeometryHandle {
  readonly id: number
  readonly label: string
  readonly vertexCount: number
  readonly indexCount: number
  readonly bytes: number
}

export interface ShaderHandle {
  readonly id: number
  readonly label: string
  readonly wgsl: string
}

export interface InstanceBufferHandle {
  readonly id: number
  readonly label: string
  readonly capacity: number
  readonly strideFloats: number
  readonly bytes: number
  readonly writeRange: (data: Float32Array, offsetFloats?: number) => void
}

export interface StrokeBufferHandle {
  readonly id: number
  readonly label: string
  readonly maxSegments: number
  readonly bytes: number
  readonly count: () => number
  readonly writeSegments: (
    segments: Float32Array | ReadonlyArray<StrokeSegmentInput>,
    offsetSegments?: number
  ) => number
}

export interface FrameTimings {
  readonly frame: number
  readonly cpuEncodeMs: number
  readonly gpuPassMs: number
  readonly drawCalls: number
  readonly triangles: number
  readonly strokeSegments: number
  readonly instanceCount: number
  readonly hudQuads: number
  readonly bloomActive: boolean
  readonly vramAllocatedBytes: number
  readonly vramBudgetBytes: number
}

export interface PickResult {
  readonly entityId: EntityId | null
  readonly xPx: number
  readonly yPx: number
  readonly backend: GpuBackendKind
  readonly method: "gpu-r32uint" | "cpu-projection"
}

export interface RenderedFrame {
  readonly backend: GpuBackendKind
  readonly frame: number
  readonly width: number
  readonly height: number
  readonly drawCalls: number
  readonly triangles: number
  readonly strokeSegments?: number | undefined
  readonly instanceCount?: number | undefined
  readonly hudQuads?: number | undefined
  readonly pixels?: Uint8ClampedArray | undefined
}

export interface GpuBackendConfig {
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly vramBudgetBytes?: number | undefined
  readonly renderGraph?: RenderGraphConfigPatch | undefined
  readonly glyphAtlas?: MsdfFontAtlas | undefined
}

export interface GpuBackendService {
  readonly kind: GpuBackendKind
  readonly width: number
  readonly height: number
  readonly vramBudgetBytes: number
  readonly vramAllocatedBytes: () => number
  readonly liveResourceCount: () => number
  readonly uploadGeometry: (
    data: GeometryData
  ) => Effect.Effect<GeometryHandle, OutOfVramError, Scope.Scope>
  readonly compileShader: (
    label: string,
    wgsl: string
  ) => Effect.Effect<ShaderHandle, ShaderCompileError | PipelineCompileError, Scope.Scope>
  readonly createInstanceBuffer: (
    label: string,
    capacity: number,
    strideFloats?: number
  ) => Effect.Effect<InstanceBufferHandle, OutOfVramError, Scope.Scope>
  readonly createStrokeBuffer: (
    label: string,
    maxSegments: number
  ) => Effect.Effect<StrokeBufferHandle, OutOfVramError, Scope.Scope>
  readonly setRenderGraphConfig: (
    config: RenderGraphConfigPatch
  ) => Effect.Effect<RenderGraphConfig, OutOfVramError>
  readonly resize?: (
    width: number,
    height: number
  ) => Effect.Effect<void, OutOfVramError>
  readonly getRenderGraphConfig: () => RenderGraphConfig
  readonly getFrameTimings: () => FrameTimings
  readonly pickEntityAt: (xPx: number, yPx: number) => Effect.Effect<PickResult, PickingError>
  readonly renderFrame: (
    snapshot: SceneSnapshot
  ) => Effect.Effect<RenderedFrame, GpuUnavailableError>
  readonly readbackRgba: () => Effect.Effect<Uint8ClampedArray, GpuUnavailableError>
}

export class GpuBackend extends Context.Service<GpuBackend, GpuBackendService>()(
  "@openagentsinc/effect-3d/GpuBackend"
) {}

import {
  GPU_BUFFER_USAGE,
  GPU_MAP_MODE,
  GPU_TEXTURE_USAGE,
  type BrowserCanvasLike,
  type WebGpuBindGroupLike,
  type WebGpuBufferLike,
  type WebGpuCanvasContextLike,
  type WebGpuCompilationMessageLike,
  type WebGpuNavigatorLike,
  type WebGpuRenderPipelineLike,
  type WebGpuSamplerLike,
  type WebGpuShaderModuleLike,
  type WebGpuTextureLike,
  type WebGpuTextureViewLike
} from "./gpu-types.ts"
export type * from "./gpu-types.ts"

const align4 = (n: number): number => Math.max(4, Math.ceil(n / 4) * 4)

const nowMs = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()

const createEmptyTimings = (vramBudgetBytes: number, bloomActive: boolean): FrameTimings => ({
  frame: 0,
  cpuEncodeMs: 0,
  gpuPassMs: 0,
  drawCalls: 0,
  triangles: 0,
  strokeSegments: 0,
  instanceCount: 0,
  hudQuads: 0,
  bloomActive,
  vramAllocatedBytes: 0,
  vramBudgetBytes
})

// ---- Shared WGSL Validation ----

export const validateWgslSource = (
  label: string,
  wgsl: string
): ReadonlyArray<string> => {
  const diagnostics: Array<string> = []
  const trimmed = wgsl.trim()
  if (trimmed.length === 0) {
    diagnostics.push(`${label}: WGSL shader source is empty`)
    return diagnostics
  }
  if (!/@vertex\b/.test(trimmed)) {
    diagnostics.push(`${label}: missing @vertex entry point`)
  }
  if (!/@fragment\b/.test(trimmed)) {
    diagnostics.push(`${label}: missing @fragment entry point`)
  }
  let depth = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === "{") depth++
    else if (ch === "}") {
      depth--
      if (depth < 0) {
        diagnostics.push(`${label}: unmatched closing brace '}'`)
        break
      }
    }
  }
  if (depth > 0) {
    diagnostics.push(`${label}: unclosed brace '{' (depth=${depth})`)
  }
  return diagnostics
}

// ---- Shared 3D Perspective Z-Buffered Software + SDF Stroke + HUD Rasterizer ----

interface StoredGeometry {
  readonly handle: GeometryHandle
  readonly data: GeometryData
}

interface StoredCpuInstanceBuffer {
  readonly handle: InstanceBufferHandle
  readonly data: Float32Array
}

interface StoredCpuStrokeBuffer {
  readonly handle: StrokeBufferHandle
  readonly data: Float32Array
  count: number
}

const clampByte = (v: number): number => {
  if (v <= 0) return 0
  if (v >= 1) return 255
  return Math.round(v * 255)
}

const dispatchCustomPasses = (
  snapshot: SceneSnapshot,
  stage: CustomPassStage,
  backend: GpuBackendKind,
  width: number,
  height: number,
  passEncoder?: unknown,
  device?: unknown
): void => {
  if (snapshot.customPasses.length === 0) return
  const ctx: CustomPassContext = {
    stage,
    backend,
    width,
    height,
    snapshot,
    passEncoder,
    device
  }
  for (let i = 0; i < snapshot.customPasses.length; i++) {
    const reg = snapshot.customPasses[i]!
    if (reg.stage === stage) {
      reg.callback(ctx)
    }
  }
}

const drawSoftwareStrokeSegment = (
  width: number,
  height: number,
  dpr: number,
  hdrBuf: Float32Array,
  depthBuf: Float32Array,
  viewProj: Float32Array,
  modelMat: Float32Array | null,
  segData: Float32Array,
  segOffset: number,
  isHudPass: boolean
): void => {
  const is2d = segData[segOffset + 18]! > 0.5
  if (isHudPass !== is2d) return

  let ax = segData[segOffset + 0]!
  let ay = segData[segOffset + 1]!
  let az = segData[segOffset + 2]!
  const corePx = segData[segOffset + 3]!
  let bx = segData[segOffset + 4]!
  let by = segData[segOffset + 5]!
  let bz = segData[segOffset + 6]!
  const glowPx = segData[segOffset + 7]!
  const cr = segData[segOffset + 8]!
  const cg = segData[segOffset + 9]!
  const cb = segData[segOffset + 10]!
  const ca = segData[segOffset + 11]!
  const lightA0 = segData[segOffset + 12]!
  const lightB0 = segData[segOffset + 13]!
  const mode = decodeStrokeMode(segData[segOffset + 14]!)
  const pulsePhase = segData[segOffset + 15]!
  const dashPeriodPx = segData[segOffset + 16]! * dpr
  const featherR = Math.max(0, segData[segOffset + 17]!) * dpr

  if (ca <= 0.0005) return

  let scrAx = 0
  let scrAy = 0
  let scrBx = 0
  let scrBy = 0
  let zA = 0
  let zB = 0
  let ta = 0
  let tb = 1

  if (is2d) {
    scrAx = ax * dpr
    scrAy = ay * dpr
    scrBx = bx * dpr
    scrBy = by * dpr
  } else {
    if (modelMat !== null) {
      const m = modelMat
      const wax = m[0]! * ax + m[4]! * ay + m[8]! * az + m[12]!
      const way = m[1]! * ax + m[5]! * ay + m[9]! * az + m[13]!
      const waz = m[2]! * ax + m[6]! * ay + m[10]! * az + m[14]!
      const wbx = m[0]! * bx + m[4]! * by + m[8]! * bz + m[12]!
      const wby = m[1]! * bx + m[5]! * by + m[9]! * bz + m[13]!
      const wbz = m[2]! * bx + m[6]! * by + m[10]! * bz + m[14]!
      ax = wax
      ay = way
      az = waz
      bx = wbx
      by = wby
      bz = wbz
    }
    const clipped = clipSegmentToNearPlane(ax, ay, az, bx, by, bz, viewProj)
    if (!clipped.visible) return
    const invAw = 1 / clipped.aw
    const invBw = 1 / clipped.bw
    scrAx = (clipped.ax * invAw * 0.5 + 0.5) * (width - 1)
    scrAy = (0.5 - clipped.ay * invAw * 0.5) * (height - 1)
    scrBx = (clipped.bx * invBw * 0.5 + 0.5) * (width - 1)
    scrBy = (0.5 - clipped.by * invBw * 0.5) * (height - 1)
    zA = Math.min(1, Math.max(0, clipped.az * invAw))
    zB = Math.min(1, Math.max(0, clipped.bz * invBw))
    ta = clipped.ta
    tb = clipped.tb
  }

  const coreR = Math.max(0.25, corePx * dpr)
  const glowR = Math.max(1.0, glowPx * dpr)
  const pad = coreR + glowR + 1.5

  const minX = Math.max(0, Math.floor(Math.min(scrAx, scrBx) - pad))
  const maxX = Math.min(width - 1, Math.ceil(Math.max(scrAx, scrBx) + pad))
  const minY = Math.max(0, Math.floor(Math.min(scrAy, scrBy) - pad))
  const maxY = Math.min(height - 1, Math.ceil(Math.max(scrAy, scrBy) + pad))
  if (maxX < minX || maxY < minY) return

  const dx = scrBx - scrAx
  const dy = scrBy - scrAy
  const segLen = Math.hypot(dx, dy)
  const dirX = segLen > 1e-4 ? dx / segLen : 1
  const dirY = segLen > 1e-4 ? dy / segLen : 0
  const perpX = -dirY
  const perpY = dirX

  const lightA = lightA0 + (lightB0 - lightA0) * ta
  const lightB = lightA0 + (lightB0 - lightA0) * tb

  for (let py = minY; py <= maxY; py++) {
    const ry = py + 0.5 - scrAy
    for (let px = minX; px <= maxX; px++) {
      const rx = px + 0.5 - scrAx
      const along = rx * dirX + ry * dirY
      const across = rx * perpX + ry * perpY

      const sample = evaluateStrokeSdf(
        along,
        across,
        segLen,
        coreR,
        glowR,
        lightA,
        lightB,
        mode,
        pulsePhase,
        dashPeriodPx,
        featherR,
        ta,
        tb
      )
      if (sample.intensity <= 0.0005) continue

      const idx = py * width + px
      if (!is2d) {
        const segT = segLen > 1e-4 ? Math.min(1, Math.max(0, along / segLen)) : 0.5
        const z = Math.max(0, zA + (zB - zA) * segT - 0.00015)
        if (z > depthBuf[idx]!) continue
      }

      const o = idx * 4
      if (isHudPass) {
        const alpha = Math.min(1, Math.max(0, sample.intensity * ca))
        const invA = 1 - alpha
        hdrBuf[o + 0] = cr * alpha + hdrBuf[o + 0]! * invA
        hdrBuf[o + 1] = cg * alpha + hdrBuf[o + 1]! * invA
        hdrBuf[o + 2] = cb * alpha + hdrBuf[o + 2]! * invA
        hdrBuf[o + 3] = 1
      } else {
        const add = sample.intensity * ca
        hdrBuf[o + 0] = hdrBuf[o + 0]! + cr * add
        hdrBuf[o + 1] = hdrBuf[o + 1]! + cg * add
        hdrBuf[o + 2] = hdrBuf[o + 2]! + cb * add
      }
    }
  }
}

const drawSoftwareGridPlane = (
  width: number,
  height: number,
  dpr: number,
  hdrBuf: Float32Array,
  depthBuf: Float32Array,
  snapshot: SceneSnapshot,
  grid: GridPlaneState
): void => {
  const spacing = Math.max(0.25, grid.minorSpacing)
  const majorEvery = Math.max(1, grid.majorEvery)
  const fogEnd = Math.min(grid.extent, grid.fogEnd)
  const camX = Math.round(snapshot.cameraEye[0] / spacing) * spacing
  const camZ = Math.round(snapshot.cameraEye[2] / spacing) * spacing
  const halfLines = Math.min(20, Math.ceil(fogEnd / spacing))
  const minX = Math.max(-grid.extent, camX - halfLines * spacing)
  const maxX = Math.min(grid.extent, camX + halfLines * spacing)
  const minZ = Math.max(-grid.extent, camZ - halfLines * spacing)
  const maxZ = Math.min(grid.extent, camZ + halfLines * spacing)
  const scratch = new Float32Array(STROKE_SEGMENT_FLOATS)

  const emitGridLine = (
    ax: number,
    az: number,
    bx: number,
    bz: number,
    isMajor: boolean
  ): void => {
    const midX = (ax + bx) * 0.5
    const midZ = (az + bz) * 0.5
    const dist = Math.hypot(midX - snapshot.cameraEye[0], midZ - snapshot.cameraEye[2])
    const t = Math.min(1, Math.max(0, (dist - grid.fogStart) / Math.max(1, fogEnd - grid.fogStart)))
    const fog = 1 - t * t * (3 - 2 * t)
    if (fog <= 0.01) return
    const light = (isMajor ? grid.majorLight : grid.minorLight) * fog
    packStrokeSegment(scratch, 0, {
      ax,
      ay: grid.yOffset,
      az,
      bx,
      by: grid.yOffset,
      bz,
      corePx: isMajor ? 0.65 : 0.45,
      glowPx: isMajor ? 2.2 : 1.4,
      lightA: light,
      lightB: light,
      rgba: grid.color,
      mode: "solid",
      space: "world3d"
    })
    drawSoftwareStrokeSegment(
      width,
      height,
      dpr,
      hdrBuf,
      depthBuf,
      snapshot.viewProjMatrix,
      null,
      scratch,
      0,
      false
    )
  }

  for (let i = -halfLines; i <= halfLines; i++) {
    const x = camX + i * spacing
    if (x >= -grid.extent && x <= grid.extent) {
      const idx = Math.round(x / spacing)
      emitGridLine(x, minZ, x, maxZ, ((idx % majorEvery) + majorEvery) % majorEvery === 0)
    }
    const z = camZ + i * spacing
    if (z >= -grid.extent && z <= grid.extent) {
      const idx = Math.round(z / spacing)
      emitGridLine(minX, z, maxX, z, ((idx % majorEvery) + majorEvery) % majorEvery === 0)
    }
  }
}

const drawSoftwareHudQuads = (
  width: number,
  height: number,
  dpr: number,
  rgba: Uint8ClampedArray,
  quadData: Float32Array,
  quadCount: number,
  customAtlas?: MsdfFontAtlas
): void => {
  let glyphAtlas: MsdfFontAtlas | null = customAtlas ?? null
  for (let i = 0; i < quadCount; i++) {
    const o = i * HUD_QUAD_FLOATS
    const qx = quadData[o + 0]! * dpr
    const qy = quadData[o + 1]! * dpr
    const qw = quadData[o + 2]! * dpr
    const qh = quadData[o + 3]! * dpr
    const r = quadData[o + 4]!
    const g = quadData[o + 5]!
    const b = quadData[o + 6]!
    const a = quadData[o + 7]!
    const u0 = quadData[o + 8]!
    const v0 = quadData[o + 9]!
    const u1 = quadData[o + 10]!
    const v1 = quadData[o + 11]!
    const kind = decodeHudQuadKind(quadData[o + 12]!)
    const cutOrRad = quadData[o + 13]! * dpr
    const msdfPxRange = quadData[o + 14]!

    if (a <= 0.001 || qw <= 0 || qh <= 0) continue

    const minX = Math.max(0, Math.floor(qx))
    const maxX = Math.min(width - 1, Math.ceil(qx + qw))
    const minY = Math.max(0, Math.floor(qy))
    const maxY = Math.min(height - 1, Math.ceil(qy + qh))

    if (kind === "glyph") {
      if (!glyphAtlas) glyphAtlas = getDefaultMsdfAtlas()
      const duTex = Math.max(Math.abs(u1 - u0) * glyphAtlas.width, 1e-4)
      const dvTex = Math.max(Math.abs(v1 - v0) * glyphAtlas.height, 1e-4)
      const screenPxRange =
        msdfPxRange > 0.5 ? Math.max(msdfPxRange * 0.5 * (qw / duTex + qh / dvTex), 1.0) : 0
      const invW = 1 / qw
      const invH = 1 / qh
      const uSpan = u1 - u0
      const vSpan = v1 - v0

      for (let py = minY; py <= maxY; py++) {
        const ty = (py + 0.5 - qy) * invH
        if (ty < 0 || ty > 1) continue
        const v = v0 + vSpan * ty
        const rowBase = py * width
        for (let px = minX; px <= maxX; px++) {
          const tx = (px + 0.5 - qx) * invW
          if (tx < 0 || tx > 1) continue
          const u = u0 + uSpan * tx
          const cov = sampleMsdfAtlasCoverage(glyphAtlas, u, v, screenPxRange)
          const alpha = cov * a
          if (alpha <= 0.001) continue
          const invA = 1 - alpha
          const dst = (rowBase + px) * 4
          rgba[dst + 0] = clampByte(r * alpha + (rgba[dst + 0]! / 255) * invA)
          rgba[dst + 1] = clampByte(g * alpha + (rgba[dst + 1]! / 255) * invA)
          rgba[dst + 2] = clampByte(b * alpha + (rgba[dst + 2]! / 255) * invA)
          rgba[dst + 3] = 255
        }
      }
      continue
    }

    for (let py = minY; py <= maxY; py++) {
      const ly = py + 0.5 - qy
      for (let px = minX; px <= maxX; px++) {
        const lx = px + 0.5 - qx
        const cov = evaluateHudQuadCoverage(lx, ly, qw, qh, kind, cutOrRad)
        const alpha = cov * a
        if (alpha <= 0.001) continue
        const invA = 1 - alpha
        const dst = (py * width + px) * 4
        rgba[dst + 0] = clampByte(r * alpha + (rgba[dst + 0]! / 255) * invA)
        rgba[dst + 1] = clampByte(g * alpha + (rgba[dst + 1]! / 255) * invA)
        rgba[dst + 2] = clampByte(b * alpha + (rgba[dst + 2]! / 255) * invA)
        rgba[dst + 3] = 255
      }
    }
  }
}

interface SoftwareRasterStats {
  readonly drawCalls: number
  readonly triangles: number
  readonly strokeSegments: number
  readonly instanceCount: number
  readonly hudQuads: number
}

const rasterizeMeshTrianglesSoftware = (
  width: number,
  height: number,
  hdrBuf: Float32Array,
  depthBuf: Float32Array,
  pickBuf: Uint32Array,
  vp: Float32Array,
  lx: number,
  ly: number,
  lz: number,
  ambient: number,
  lcr: number,
  lcg: number,
  lcb: number,
  verts: Float32Array,
  indices: Uint16Array,
  m: Float32Array,
  mo: number,
  tr: number,
  tg: number,
  tb: number,
  intensity: number,
  stateFlags: number,
  encodedPickId: number,
  hdrClamp: boolean,
  sx: Float32Array,
  sy: Float32Array,
  sz: Float32Array,
  colR: Float32Array,
  colG: Float32Array,
  colB: Float32Array
): number => {
  if ((stateFlags & INSTANCE_FLAG_HIDDEN) !== 0) return 0

  const m00 = m[mo + 0]!, m01 = m[mo + 1]!, m02 = m[mo + 2]!
  const m10 = m[mo + 4]!, m11 = m[mo + 5]!, m12 = m[mo + 6]!
  const m20 = m[mo + 8]!, m21 = m[mo + 9]!, m22 = m[mo + 10]!
  const m30 = m[mo + 12]!, m31 = m[mo + 13]!, m32 = m[mo + 14]!
  const isUnlit = (stateFlags & INSTANCE_FLAG_UNLIT) !== 0
  const isHighlight = (stateFlags & INSTANCE_FLAG_HIGHLIGHT) !== 0

  let triangles = 0

  for (let i = 0; i < indices.length; i += 3) {
    let clipped = false
    for (let k = 0; k < 3; k++) {
      const vi = indices[i + k]! * VERTEX_FLOATS
      const px = verts[vi + 0]!
      const py = verts[vi + 1]!
      const pz = verts[vi + 2]!
      const nx = verts[vi + 3]!
      const ny = verts[vi + 4]!
      const nz = verts[vi + 5]!

      const wx = m00 * px + m10 * py + m20 * pz + m30
      const wy = m01 * px + m11 * py + m21 * pz + m31
      const wz = m02 * px + m12 * py + m22 * pz + m32

      const cx = vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!
      const cy = vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!
      const cz = vp[2]! * wx + vp[6]! * wy + vp[10]! * wz + vp[14]!
      const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!
      if (cw <= 1e-4) {
        clipped = true
        break
      }
      const invW = 1 / cw
      sx[k] = (cx * invW * 0.5 + 0.5) * (width - 1)
      sy[k] = (0.5 - cy * invW * 0.5) * (height - 1)
      sz[k] = cz * invW

      let r = 0
      let g = 0
      let b = 0
      if (isUnlit) {
        r = verts[vi + 6]! * tr * intensity
        g = verts[vi + 7]! * tg * intensity
        b = verts[vi + 8]! * tb * intensity
      } else {
        const wnx = m00 * nx + m10 * ny + m20 * nz
        const wny = m01 * nx + m11 * ny + m21 * nz
        const wnz = m02 * nx + m12 * ny + m22 * nz
        const nLen = Math.hypot(wnx, wny, wnz) || 1
        const ndotl = Math.max(0, (wnx * lx + wny * ly + wnz * lz) / nLen)
        r = verts[vi + 6]! * tr * (ambient + lcr * ndotl) * intensity
        g = verts[vi + 7]! * tg * (ambient + lcg * ndotl) * intensity
        b = verts[vi + 8]! * tb * (ambient + lcb * ndotl) * intensity
      }
      if (isHighlight) {
        r += 0.075
        g += 0.3
        b += 0.3
      }
      colR[k] = hdrClamp ? Math.min(1, Math.max(0, r)) : Math.max(0, r)
      colG[k] = hdrClamp ? Math.min(1, Math.max(0, g)) : Math.max(0, g)
      colB[k] = hdrClamp ? Math.min(1, Math.max(0, b)) : Math.max(0, b)
    }
    if (clipped) continue

    const x0 = sx[0]!, y0 = sy[0]!, z0 = sz[0]!
    const x1 = sx[1]!, y1 = sy[1]!, z1 = sz[1]!
    const x2 = sx[2]!, y2 = sy[2]!, z2 = sz[2]!

    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if (area >= 0) continue
    triangles += 1
    const invArea = 1 / area

    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)))
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)))
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)))
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)))

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5
        const w0 = ((x1 - cx) * (y2 - cy) - (y1 - cy) * (x2 - cx)) * invArea
        if (w0 < 0) continue
        const w1 = ((x2 - cx) * (y0 - cy) - (y2 - cy) * (x0 - cx)) * invArea
        if (w1 < 0) continue
        const w2 = 1 - w0 - w1
        if (w2 < 0) continue

        const z = w0 * z0 + w1 * z1 + w2 * z2
        if (z < 0 || z > 1) continue

        const idx = py * width + px
        if (z < depthBuf[idx]!) {
          depthBuf[idx] = z
          pickBuf[idx] = encodedPickId
          const o = idx * 4
          hdrBuf[o + 0] = w0 * colR[0]! + w1 * colR[1]! + w2 * colR[2]!
          hdrBuf[o + 1] = w0 * colG[0]! + w1 * colG[1]! + w2 * colG[2]!
          hdrBuf[o + 2] = w0 * colB[0]! + w1 * colB[1]! + w2 * colB[2]!
          hdrBuf[o + 3] = 1
        }
      }
    }
  }
  return triangles
}

const rasterizeSceneSoftware = (
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  hdrBuf: Float32Array,
  depthBuf: Float32Array,
  pickBuf: Uint32Array,
  geometries: ReadonlyMap<number, StoredGeometry>,
  instanceBuffers: ReadonlyMap<number, StoredCpuInstanceBuffer>,
  strokeBuffers: ReadonlyMap<number, StoredCpuStrokeBuffer>,
  snapshot: SceneSnapshot,
  rgConfig: RenderGraphConfig,
  backend: GpuBackendKind,
  glyphAtlas?: MsdfFontAtlas
): SoftwareRasterStats => {
  const [cr, cg, cb, ca] = snapshot.clearColor
  const pixelCount = width * height
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4
    hdrBuf[o + 0] = cr
    hdrBuf[o + 1] = cg
    hdrBuf[o + 2] = cb
    hdrBuf[o + 3] = ca
    depthBuf[i] = 1.0
    pickBuf[i] = 0
  }

  const vp = snapshot.viewProjMatrix
  const lx = snapshot.lightDirection[0]
  const ly = snapshot.lightDirection[1]
  const lz = snapshot.lightDirection[2]
  const ambient = snapshot.ambientIntensity
  const lcr = snapshot.lightColor[0]
  const lcg = snapshot.lightColor[1]
  const lcb = snapshot.lightColor[2]
  const dpr = rgConfig.dpr
  const clampOpaque = !rgConfig.hdrEnabled

  let drawCalls = 0
  let triangles = 0
  let strokeSegments = 0
  let instanceCount = 0
  let hudQuads = 0

  // Pass 1a: Optional GridPlane
  if (snapshot.gridPlane && snapshot.gridPlane.enabled) {
    drawSoftwareGridPlane(width, height, dpr, hdrBuf, depthBuf, snapshot, snapshot.gridPlane)
    drawCalls += 1
    triangles += 2
  }

  const sx = new Float32Array(3)
  const sy = new Float32Array(3)
  const sz = new Float32Array(3)
  const colR = new Float32Array(3)
  const colG = new Float32Array(3)
  const colB = new Float32Array(3)

  // Pass 1b: Standard DrawPackets
  for (let p = 0; p < snapshot.drawPackets.length; p++) {
    const packet = snapshot.drawPackets[p]!
    const stored = geometries.get(packet.geometryHandleId)
    if (!stored) continue
    drawCalls += 1
    triangles += rasterizeMeshTrianglesSoftware(
      width,
      height,
      hdrBuf,
      depthBuf,
      pickBuf,
      vp,
      lx,
      ly,
      lz,
      ambient,
      lcr,
      lcg,
      lcb,
      stored.data.vertices,
      stored.data.indices,
      snapshot.worldMatrices,
      packet.matrixOffset,
      snapshot.tints[packet.tintOffset + 0]!,
      snapshot.tints[packet.tintOffset + 1]!,
      snapshot.tints[packet.tintOffset + 2]!,
      1.0,
      0,
      packet.entityId + 1,
      clampOpaque,
      sx,
      sy,
      sz,
      colR,
      colG,
      colB
    )
  }

  // Pass 1c: InstancedBatches
  for (let b = 0; b < snapshot.instancedBatches.length; b++) {
    const batch = snapshot.instancedBatches[b]!
    if (!batch.isVisible() || batch.count() <= 0) continue
    const stored = geometries.get(batch.geometryHandleId)
    if (!stored) continue
    const gpuBacked =
      batch.gpuBufferHandleId !== undefined
        ? instanceBuffers.get(batch.gpuBufferHandleId)
        : undefined
    if (gpuBacked) {
      const dirty = batch.consumeDirty()
      if (dirty && dirty.floatCount > 0) {
        gpuBacked.handle.writeRange(
          batch.data.subarray(dirty.offsetFloats, dirty.offsetFloats + dirty.floatCount),
          dirty.offsetFloats
        )
      }
    }
    const src = gpuBacked ? gpuBacked.data : batch.data
    const stride = gpuBacked ? gpuBacked.handle.strideFloats : batch.strideFloats
    const count = batch.count()
    drawCalls += 1
    instanceCount += count

    for (let i = 0; i < count; i++) {
      const o = i * stride
      const tr = src[o + 16]!
      const tg = src[o + 17]!
      const tb = src[o + 18]!
      const intensity = src[o + 20]!
      const flags = Math.round(src[o + 21]!)
      const entId = Math.round(src[o + 22]!)
      triangles += rasterizeMeshTrianglesSoftware(
        width,
        height,
        hdrBuf,
        depthBuf,
        pickBuf,
        vp,
        lx,
        ly,
        lz,
        ambient,
        lcr,
        lcg,
        lcb,
        stored.data.vertices,
        stored.data.indices,
        src,
        o,
        tr,
        tg,
        tb,
        intensity,
        flags,
        entId >= 0 ? entId + 1 : 0,
        clampOpaque,
        sx,
        sy,
        sz,
        colR,
        colG,
        colB
      )
    }
  }

  dispatchCustomPasses(snapshot, "opaque", backend, width, height)

  // Pass 2: 3D Analytical SDF Glowing Strokes (additive)
  let drew3dStroke = false
  for (let b = 0; b < snapshot.strokeBatches.length; b++) {
    const batch = snapshot.strokeBatches[b]!
    if (!batch.isVisible() || batch.space !== "world3d") continue
    const gpuBuf =
      batch.gpuBufferHandleId !== undefined
        ? strokeBuffers.get(batch.gpuBufferHandleId)
        : undefined
    const data = gpuBuf ? gpuBuf.data : batch.data
    const segCount = gpuBuf ? gpuBuf.count : batch.count()
    if (segCount <= 0) continue

    let modelMat: Float32Array | null = null
    if (batch.entityId !== undefined) {
      modelMat = snapshot.worldMatrices.subarray(batch.entityId * 16, batch.entityId * 16 + 16)
    } else if (batch.modelMatrix !== undefined) {
      modelMat = batch.modelMatrix
    }

    drew3dStroke = true
    strokeSegments += segCount
    for (let s = 0; s < segCount; s++) {
      drawSoftwareStrokeSegment(
        width,
        height,
        dpr,
        hdrBuf,
        depthBuf,
        vp,
        modelMat,
        data,
        s * STROKE_SEGMENT_FLOATS,
        false
      )
    }
  }
  if (drew3dStroke) {
    drawCalls += 1
  }

  dispatchCustomPasses(snapshot, "stroke", backend, width, height)

  // Pass 3 + 4: Optional CPU HDR Bloom + Exponential Tonemap + Black Lift
  if (rgConfig.hdrEnabled) {
    const bloomOn = isBloomActive(rgConfig)
    const bloomMixAmt = bloomOn ? rgConfig.bloom.mix : 0
    let bloomBuf: Float32Array | null = null
    if (bloomOn && bloomMixAmt > 0) {
      bloomBuf = new Float32Array(pixelCount * 3)
      // Extract bright pixels with exact quadratic-knee bloomShare
      const tmp = new Float32Array(pixelCount * 3)
      for (let i = 0; i < pixelCount; i++) {
        const o = i * 4
        const r = hdrBuf[o + 0]!
        const g = hdrBuf[o + 1]!
        const b = hdrBuf[o + 2]!
        const share = bloomShare(luminanceRgb(r, g, b), rgConfig.bloom.threshold, rgConfig.bloom.knee)
        const bo = i * 3
        tmp[bo + 0] = r * share
        tmp[bo + 1] = g * share
        tmp[bo + 2] = b * share
      }
      // Compact 3x3 separable tent blur approximation matching Kawase glow halo
      for (let y = 0; y < height; y++) {
        const y0 = Math.max(0, y - 1)
        const y2 = Math.min(height - 1, y + 1)
        for (let x = 0; x < width; x++) {
          const x0 = Math.max(0, x - 1)
          const x2 = Math.min(width - 1, x + 1)
          const dst = (y * width + x) * 3
          const iC = (y * width + x) * 3
          const iL = (y * width + x0) * 3
          const iR = (y * width + x2) * 3
          const iU = (y0 * width + x) * 3
          const iD = (y2 * width + x) * 3
          for (let c = 0; c < 3; c++) {
            bloomBuf[dst + c] =
              tmp[iC + c]! * 0.4 +
              (tmp[iL + c]! + tmp[iR + c]! + tmp[iU + c]! + tmp[iD + c]!) * 0.15
          }
        }
      }
    }

    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4
      const bo = i * 3
      const br = bloomBuf ? bloomBuf[bo + 0]! : 0
      const bg = bloomBuf ? bloomBuf[bo + 1]! : 0
      const bb = bloomBuf ? bloomBuf[bo + 2]! : 0
      const mr = liftBlack(
        tonemapExponential(bloomMix(hdrBuf[o + 0]!, br, bloomMixAmt), rgConfig.exposure),
        rgConfig.blackLift
      )
      const mg = liftBlack(
        tonemapExponential(bloomMix(hdrBuf[o + 1]!, bg, bloomMixAmt), rgConfig.exposure),
        rgConfig.blackLift
      )
      const mb = liftBlack(
        tonemapExponential(bloomMix(hdrBuf[o + 2]!, bb, bloomMixAmt), rgConfig.exposure),
        rgConfig.blackLift
      )
      rgba[o + 0] = clampByte(mr)
      rgba[o + 1] = clampByte(mg)
      rgba[o + 2] = clampByte(mb)
      rgba[o + 3] = clampByte(hdrBuf[o + 3]!)
    }
  } else {
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4
      rgba[o + 0] = clampByte(hdrBuf[o + 0]!)
      rgba[o + 1] = clampByte(hdrBuf[o + 1]!)
      rgba[o + 2] = clampByte(hdrBuf[o + 2]!)
      rgba[o + 3] = clampByte(hdrBuf[o + 3]!)
    }
  }

  // Pass 5: Straight-Alpha HUD Overlay Pass (HudDrawLists + screen2d StrokeBatches)
  let drewHudQuads = false
  let drewHudStrokes = false
  // Copy post-tonemap RGBA into hdrBuf as [0,1] floats only if HUD strokes are present
  const hasHudStrokes =
    snapshot.hudDrawLists.some((l) => l.isVisible() && l.strokeCount() > 0) ||
    snapshot.strokeBatches.some((b) => b.isVisible() && b.space === "screen2d" && b.count() > 0)

  for (let l = 0; l < snapshot.hudDrawLists.length; l++) {
    const list = snapshot.hudDrawLists[l]!
    if (!list.isVisible()) continue
    const qc = list.quadCount()
    if (qc > 0) {
      drawSoftwareHudQuads(width, height, dpr, rgba, list.quadData, qc, glyphAtlas)
      hudQuads += qc
      drewHudQuads = true
    }
  }

  if (hasHudStrokes) {
    for (let i = 0; i < pixelCount * 4; i++) {
      hdrBuf[i] = rgba[i]! / 255
    }
    for (let l = 0; l < snapshot.hudDrawLists.length; l++) {
      const list = snapshot.hudDrawLists[l]!
      if (!list.isVisible()) continue
      const sc = list.strokeCount()
      if (sc <= 0) continue
      drewHudStrokes = true
      strokeSegments += sc
      for (let s = 0; s < sc; s++) {
        drawSoftwareStrokeSegment(
          width,
          height,
          dpr,
          hdrBuf,
          depthBuf,
          vp,
          null,
          list.strokeWriter.data,
          s * STROKE_SEGMENT_FLOATS,
          true
        )
      }
    }
    for (let b = 0; b < snapshot.strokeBatches.length; b++) {
      const batch = snapshot.strokeBatches[b]!
      if (!batch.isVisible() || batch.space !== "screen2d") continue
      const gpuBuf =
        batch.gpuBufferHandleId !== undefined
          ? strokeBuffers.get(batch.gpuBufferHandleId)
          : undefined
      const data = gpuBuf ? gpuBuf.data : batch.data
      const sc = gpuBuf ? gpuBuf.count : batch.count()
      if (sc <= 0) continue
      drewHudStrokes = true
      strokeSegments += sc
      for (let s = 0; s < sc; s++) {
        drawSoftwareStrokeSegment(
          width,
          height,
          dpr,
          hdrBuf,
          depthBuf,
          vp,
          null,
          data,
          s * STROKE_SEGMENT_FLOATS,
          true
        )
      }
    }
    for (let i = 0; i < pixelCount * 4; i++) {
      rgba[i] = clampByte(hdrBuf[i]!)
    }
  }

  if (drewHudQuads) drawCalls += 1
  if (drewHudStrokes) drawCalls += 1

  dispatchCustomPasses(snapshot, "hud", backend, width, height)

  return { drawCalls, triangles, strokeSegments, instanceCount, hudQuads }
}

/**
 * Exact CPU projected-triangle hit test at pixel `(xPx, yPx)` for fallback picking.
 */
const cpuPickEntityAtPixel = (
  width: number,
  height: number,
  xPx: number,
  yPx: number,
  snapshot: SceneSnapshot | null,
  geometries: ReadonlyMap<number, { readonly data: GeometryData }>,
  instanceBuffers?: ReadonlyMap<number, { readonly data: Float32Array; readonly strideFloats: number }>
): EntityId | null => {
  if (!snapshot) return null
  if (xPx < 0 || yPx < 0 || xPx >= width || yPx >= height) return null

  const vp = snapshot.viewProjMatrix
  const cxTarget = xPx + 0.5
  const cyTarget = yPx + 0.5
  let bestZ = 1.0
  let bestId: EntityId | null = null

  const testMesh = (
    verts: Float32Array,
    indices: Uint16Array,
    m: Float32Array,
    mo: number,
    entityId: EntityId
  ): void => {
    const m00 = m[mo + 0]!, m01 = m[mo + 1]!, m02 = m[mo + 2]!
    const m10 = m[mo + 4]!, m11 = m[mo + 5]!, m12 = m[mo + 6]!
    const m20 = m[mo + 8]!, m21 = m[mo + 9]!, m22 = m[mo + 10]!
    const m30 = m[mo + 12]!, m31 = m[mo + 13]!, m32 = m[mo + 14]!

    const sx = [0, 0, 0]
    const sy = [0, 0, 0]
    const sz = [0, 0, 0]

    for (let i = 0; i < indices.length; i += 3) {
      let clipped = false
      for (let k = 0; k < 3; k++) {
        const vi = indices[i + k]! * VERTEX_FLOATS
        const px = verts[vi + 0]!
        const py = verts[vi + 1]!
        const pz = verts[vi + 2]!
        const wx = m00 * px + m10 * py + m20 * pz + m30
        const wy = m01 * px + m11 * py + m21 * pz + m31
        const wz = m02 * px + m12 * py + m22 * pz + m32
        const cx = vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!
        const cy = vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!
        const cz = vp[2]! * wx + vp[6]! * wy + vp[10]! * wz + vp[14]!
        const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!
        if (cw <= 1e-4) {
          clipped = true
          break
        }
        const invW = 1 / cw
        sx[k] = (cx * invW * 0.5 + 0.5) * (width - 1)
        sy[k] = (0.5 - cy * invW * 0.5) * (height - 1)
        sz[k] = cz * invW
      }
      if (clipped) continue
      const area = (sx[1]! - sx[0]!) * (sy[2]! - sy[0]!) - (sy[1]! - sy[0]!) * (sx[2]! - sx[0]!)
      if (area >= 0) continue
      const invArea = 1 / area
      const w0 =
        ((sx[1]! - cxTarget) * (sy[2]! - cyTarget) - (sy[1]! - cyTarget) * (sx[2]! - cxTarget)) *
        invArea
      if (w0 < 0) continue
      const w1 =
        ((sx[2]! - cxTarget) * (sy[0]! - cyTarget) - (sy[2]! - cyTarget) * (sx[0]! - cxTarget)) *
        invArea
      if (w1 < 0) continue
      const w2 = 1 - w0 - w1
      if (w2 < 0) continue
      const z = w0 * sz[0]! + w1 * sz[1]! + w2 * sz[2]!
      if (z >= 0 && z < bestZ) {
        bestZ = z
        bestId = entityId
      }
    }
  }

  for (let p = 0; p < snapshot.drawPackets.length; p++) {
    const pkt = snapshot.drawPackets[p]!
    const stored = geometries.get(pkt.geometryHandleId)
    if (!stored) continue
    testMesh(stored.data.vertices, stored.data.indices, snapshot.worldMatrices, pkt.matrixOffset, pkt.entityId)
  }

  for (let b = 0; b < snapshot.instancedBatches.length; b++) {
    const batch = snapshot.instancedBatches[b]!
    if (!batch.isVisible() || batch.count() <= 0) continue
    const stored = geometries.get(batch.geometryHandleId)
    if (!stored) continue
    const gpuBuf =
      batch.gpuBufferHandleId !== undefined && instanceBuffers
        ? instanceBuffers.get(batch.gpuBufferHandleId)
        : undefined
    const src = gpuBuf ? gpuBuf.data : batch.data
    const stride = gpuBuf ? gpuBuf.strideFloats : batch.strideFloats
    for (let i = 0; i < batch.count(); i++) {
      const o = i * stride
      const flags = Math.round(src[o + 21]!)
      if ((flags & INSTANCE_FLAG_HIDDEN) !== 0) continue
      const entId = Math.round(src[o + 22]!)
      if (entId >= 0) {
        testMesh(stored.data.vertices, stored.data.indices, src, o, entId)
      }
    }
  }

  return bestId
}

// ---- Framebuffer Export Helpers (PPM + ASCII/ANSI terminal preview) ----

export const encodePpm = (width: number, height: number, rgba: Uint8ClampedArray): Uint8Array => {
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`)
  const body = new Uint8Array(header.length + width * height * 3)
  body.set(header, 0)
  let dst = header.length
  for (let i = 0; i < width * height; i++) {
    const src = i * 4
    body[dst++] = rgba[src + 0]!
    body[dst++] = rgba[src + 1]!
    body[dst++] = rgba[src + 2]!
  }
  return body
}

const ASCII_RAMP = " .:-=+*#%@"

export const renderAsciiPreview = (
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  cols = 48,
  rows = 24
): string => {
  const lines: Array<string> = []
  for (let r = 0; r < rows; r++) {
    const py = Math.min(height - 1, Math.floor(((r + 0.5) * height) / rows))
    let line = ""
    for (let c = 0; c < cols; c++) {
      const px = Math.min(width - 1, Math.floor(((c + 0.5) * width) / cols))
      const o = (py * width + px) * 4
      const lum = (0.2126 * rgba[o]! + 0.7152 * rgba[o + 1]! + 0.0722 * rgba[o + 2]!) / 255
      const idx = Math.min(ASCII_RAMP.length - 1, Math.max(0, Math.floor(lum * ASCII_RAMP.length)))
      line += ASCII_RAMP[idx]!
    }
    lines.push(line)
  }
  return lines.join("\n")
}

// ---- Helper to create CPU-backed software / canvas2d GpuBackendService ----

const createCpuRasterGpuService = (
  kind: "software" | "canvas2d",
  initialWidth: number,
  initialHeight: number,
  initialRgba: Uint8ClampedArray,
  config?: GpuBackendConfig,
  onPresent?: (rgba: Uint8ClampedArray) => void,
  onResizeCanvas?: (width: number, height: number) => Uint8ClampedArray
): GpuBackendService => {
  let width = Math.max(1, Math.floor(initialWidth))
  let height = Math.max(1, Math.floor(initialHeight))
  let rgba = initialRgba
  const vramBudgetBytes = config?.vramBudgetBytes ?? 64 * 1024 * 1024
  let rgConfig = resolveRenderGraphConfig(config?.renderGraph, {
    ...DEFAULT_RENDER_GRAPH_CONFIG,
    hdrEnabled: false
  })
  let renderTargetVramBytes = 0
  let vramAllocated = 0
  let nextHandleId = 1

  const geometries = new Map<number, StoredGeometry>()
  const shaders = new Map<number, ShaderHandle>()
  const instanceBuffers = new Map<number, StoredCpuInstanceBuffer>()
  const strokeBuffers = new Map<number, StoredCpuStrokeBuffer>()
  let hdrBuf = new Float32Array(width * height * 4)
  let depthBuf = new Float32Array(width * height)
  let pickBuf = new Uint32Array(width * height)
  let lastTimings: FrameTimings = createEmptyTimings(vramBudgetBytes, isBloomActive(rgConfig))

  const calcSoftwareTargetVram = (cfg: RenderGraphConfig): number => {
    if (!cfg.hdrEnabled) return 0
    let bytes = width * height * 8
    if (isBloomActive(cfg)) {
      const mips = computeBloomMipChain(width, height, cfg.bloom.levels)
      for (const m of mips) bytes += m.bytes
    }
    return bytes
  }

  const uploadGeometry: GpuBackendService["uploadGeometry"] = (data) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        const bytes = data.vertices.byteLength + data.indices.byteLength
        if (vramAllocated + bytes > vramBudgetBytes) {
          return Effect.fail(
            new OutOfVramError({
              label: data.label,
              requestedBytes: bytes,
              budgetBytes: vramBudgetBytes,
              allocatedBytes: vramAllocated
            })
          )
        }
        const id = nextHandleId++
        vramAllocated += bytes
        const handle: GeometryHandle = {
          id,
          label: data.label,
          vertexCount: Math.floor(data.vertices.length / VERTEX_FLOATS),
          indexCount: data.indices.length,
          bytes
        }
        geometries.set(id, { handle, data })
        return Effect.succeed(handle)
      }),
      (handle) =>
        Effect.sync(() => {
          if (geometries.delete(handle.id)) {
            vramAllocated = Math.max(0, vramAllocated - handle.bytes)
          }
        })
    )

  const compileShader: GpuBackendService["compileShader"] = (label, wgsl) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        const diagnostics = validateWgslSource(label, wgsl)
        if (diagnostics.length > 0) {
          return Effect.fail(new ShaderCompileError({ label, diagnostics }))
        }
        const id = nextHandleId++
        const handle: ShaderHandle = { id, label, wgsl }
        shaders.set(id, handle)
        return Effect.succeed(handle)
      }),
      (handle) =>
        Effect.sync(() => {
          shaders.delete(handle.id)
        })
    )

  const createInstanceBuffer: GpuBackendService["createInstanceBuffer"] = (
    label,
    capacity,
    strideFloats = INSTANCE_STRIDE_FLOATS
  ) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        const cap = Math.max(1, Math.floor(capacity))
        const stride = Math.max(INSTANCE_STRIDE_FLOATS, Math.floor(strideFloats))
        const bytes = align4(cap * stride * 4)
        if (vramAllocated + bytes > vramBudgetBytes) {
          return Effect.fail(
            new OutOfVramError({
              label,
              requestedBytes: bytes,
              budgetBytes: vramBudgetBytes,
              allocatedBytes: vramAllocated
            })
          )
        }
        const data = new Float32Array(cap * stride)
        const id = nextHandleId++
        vramAllocated += bytes
        const handle: InstanceBufferHandle = {
          id,
          label,
          capacity: cap,
          strideFloats: stride,
          bytes,
          writeRange: (src, offsetFloats = 0) => {
            const start = Math.max(0, Math.min(data.length, Math.floor(offsetFloats)))
            const len = Math.min(src.length, data.length - start)
            if (len > 0) {
              data.set(src.subarray(0, len), start)
            }
          }
        }
        instanceBuffers.set(id, { handle, data })
        return Effect.succeed(handle)
      }),
      (handle) =>
        Effect.sync(() => {
          if (instanceBuffers.delete(handle.id)) {
            vramAllocated = Math.max(0, vramAllocated - handle.bytes)
          }
        })
    )

  const createStrokeBuffer: GpuBackendService["createStrokeBuffer"] = (label, maxSegments) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        const cap = Math.max(1, Math.min(MAX_STROKE_SEGMENTS, Math.floor(maxSegments)))
        const bytes = align4(cap * STROKE_SEGMENT_BYTES)
        if (vramAllocated + bytes > vramBudgetBytes) {
          return Effect.fail(
            new OutOfVramError({
              label,
              requestedBytes: bytes,
              budgetBytes: vramBudgetBytes,
              allocatedBytes: vramAllocated
            })
          )
        }
        const data = new Float32Array(cap * STROKE_SEGMENT_FLOATS)
        const id = nextHandleId++
        vramAllocated += bytes
        const record: StoredCpuStrokeBuffer = {
          handle: {
            id,
            label,
            maxSegments: cap,
            bytes,
            count: () => record.count,
            writeSegments: (segments, offsetSegments = 0) => {
              const startSeg = Math.max(0, Math.min(cap, Math.floor(offsetSegments)))
              if (segments instanceof Float32Array) {
                const segs = Math.min(
                  Math.floor(segments.length / STROKE_SEGMENT_FLOATS),
                  cap - startSeg
                )
                if (segs > 0) {
                  data.set(
                    segments.subarray(0, segs * STROKE_SEGMENT_FLOATS),
                    startSeg * STROKE_SEGMENT_FLOATS
                  )
                  record.count = Math.max(record.count, startSeg + segs)
                }
                return segs
              }
              const segs = Math.min(segments.length, cap - startSeg)
              for (let i = 0; i < segs; i++) {
                packStrokeSegment(data, startSeg + i, segments[i]!)
              }
              if (segs > 0) {
                record.count = Math.max(record.count, startSeg + segs)
              }
              return segs
            }
          },
          data,
          count: 0
        }
        strokeBuffers.set(id, record)
        return Effect.succeed(record.handle)
      }),
      (handle) =>
        Effect.sync(() => {
          if (strokeBuffers.delete(handle.id)) {
            vramAllocated = Math.max(0, vramAllocated - handle.bytes)
          }
        })
    )

  const setRenderGraphConfig: GpuBackendService["setRenderGraphConfig"] = (patch) =>
    Effect.suspend(() => {
      const next = resolveRenderGraphConfig(patch, rgConfig)
      const nextTargetBytes = calcSoftwareTargetVram(next)
      const userVram = vramAllocated - renderTargetVramBytes
      if (userVram + nextTargetBytes > vramBudgetBytes) {
        return Effect.fail(
          new OutOfVramError({
            label: "effect-3d.render-graph-targets",
            requestedBytes: nextTargetBytes,
            budgetBytes: vramBudgetBytes,
            allocatedBytes: userVram
          })
        )
      }
      renderTargetVramBytes = nextTargetBytes
      vramAllocated = userVram + renderTargetVramBytes
      rgConfig = next
      return Effect.succeed(rgConfig)
    })

  const pickEntityAt: GpuBackendService["pickEntityAt"] = (xPx, yPx) =>
    Effect.suspend(() => {
      if (!Number.isFinite(xPx) || !Number.isFinite(yPx)) {
        return Effect.fail(
          new PickingError({
            backend: kind,
            reason: `Non-finite pick coordinates (${xPx}, ${yPx})`
          })
        )
      }
      const ix = Math.floor(xPx)
      const iy = Math.floor(yPx)
      if (ix < 0 || iy < 0 || ix >= width || iy >= height) {
        return Effect.succeed<PickResult>({
          entityId: null,
          xPx,
          yPx,
          backend: kind,
          method: "cpu-projection"
        })
      }
      const raw = pickBuf[iy * width + ix]!
      return Effect.succeed<PickResult>({
        entityId: raw === 0 ? null : raw - 1,
        xPx,
        yPx,
        backend: kind,
        method: "cpu-projection"
      })
    })

  const renderFrame: GpuBackendService["renderFrame"] = (snapshot) =>
    Effect.sync(() => {
      const t0 = nowMs()
      const stats = rasterizeSceneSoftware(
        width,
        height,
        rgba,
        hdrBuf,
        depthBuf,
        pickBuf,
        geometries,
        instanceBuffers,
        strokeBuffers,
        snapshot,
        rgConfig,
        kind,
        config?.glyphAtlas
      )
      onPresent?.(rgba)
      const elapsedMs = Math.max(0, nowMs() - t0)
      lastTimings = {
        frame: snapshot.frame,
        cpuEncodeMs: elapsedMs,
        gpuPassMs: 0,
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        strokeSegments: stats.strokeSegments,
        instanceCount: stats.instanceCount,
        hudQuads: stats.hudQuads,
        bloomActive: isBloomActive(rgConfig),
        vramAllocatedBytes: vramAllocated,
        vramBudgetBytes
      }
      return {
        backend: kind,
        frame: snapshot.frame,
        width,
        height,
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        strokeSegments: stats.strokeSegments,
        instanceCount: stats.instanceCount,
        hudQuads: stats.hudQuads,
        pixels: rgba
      }
    })

  const resize: NonNullable<GpuBackendService["resize"]> = (nextW, nextH) =>
    Effect.suspend(() => {
      const w = Math.max(1, Math.floor(nextW))
      const h = Math.max(1, Math.floor(nextH))
      if (w === width && h === height) return Effect.void
      const prevW = width
      const prevH = height
      width = w
      height = h
      const nextTargetVram = calcSoftwareTargetVram(rgConfig)
      const baseVram = vramAllocated - renderTargetVramBytes
      if (baseVram + nextTargetVram > vramBudgetBytes) {
        width = prevW
        height = prevH
        return Effect.fail(
          new OutOfVramError({
            label: "effect-3d.software-resize",
            requestedBytes: nextTargetVram,
            budgetBytes: vramBudgetBytes,
            allocatedBytes: baseVram
          })
        )
      }
      renderTargetVramBytes = nextTargetVram
      vramAllocated = baseVram + nextTargetVram
      rgba = onResizeCanvas ? onResizeCanvas(w, h) : new Uint8ClampedArray(w * h * 4)
      hdrBuf = new Float32Array(w * h * 4)
      depthBuf = new Float32Array(w * h)
      pickBuf = new Uint32Array(w * h)
      return Effect.void
    })

  return GpuBackend.of({
    kind,
    get width() {
      return width
    },
    get height() {
      return height
    },
    vramBudgetBytes,
    vramAllocatedBytes: () => vramAllocated,
    liveResourceCount: () =>
      geometries.size + shaders.size + instanceBuffers.size + strokeBuffers.size,
    uploadGeometry,
    compileShader,
    createInstanceBuffer,
    createStrokeBuffer,
    setRenderGraphConfig,
    resize,
    getRenderGraphConfig: () => rgConfig,
    getFrameTimings: () => lastTimings,
    pickEntityAt,
    renderFrame,
    readbackRgba: () => Effect.succeed(new Uint8ClampedArray(rgba))
  })
}

// ---- 1. Native / Headless Software Rasterizer Layer (Zero DOM, CI & CLI Ready) ----

export const NativeHeadlessGpuLayer = (
  config?: GpuBackendConfig
): Layer.Layer<GpuBackend> =>
  Layer.sync(GpuBackend, () => {
    const width = Math.max(1, Math.floor(config?.width ?? 160))
    const height = Math.max(1, Math.floor(config?.height ?? 120))
    const rgba = new Uint8ClampedArray(width * height * 4)
    return createCpuRasterGpuService("software", width, height, rgba, config)
  })

// ---- 2. Real Browser WebGPU Layer (`navigator.gpu`, Multi-Pass HDR RenderGraph) ----

const FRAME_UNIFORM_BYTES = 96 // mat4 (64) + vec4 lightDirAndAmbient (16) + vec4 lightColor (16)
const OBJECT_UNIFORM_FLOATS = 20 // mat4 (16) + vec4 tint (4) = 80 bytes
const OBJECT_UNIFORM_BYTES = OBJECT_UNIFORM_FLOATS * 4
const GRID_UNIFORM_BYTES = 272 // mat4 (64) + 5*vec4 (80) + 8*vec4 (128)
const STROKE_UNIFORM_BYTES = 144 // viewProj (64) + model (64) + viewport (16)
const MAX_STROKE_MODELS = 64
const BLOOM_EXTRACT_UNIFORM_BYTES = 32
const BLOOM_BLUR_UNIFORM_BYTES = 16
const MAX_BLOOM_BLUR_PASSES = 8
const TONEMAP_UNIFORM_BYTES = 32
const HUD_UNIFORM_BYTES = 16
const PICK_FRAME_UNIFORM_BYTES = 64
const PICK_OBJECT_STRIDE_FLOATS = 20 // mat4 (16) + vec4<u32> (4) = 80 bytes
const PICK_OBJECT_STRIDE_BYTES = PICK_OBJECT_STRIDE_FLOATS * 4

export interface BrowserWebGpuOptions extends GpuBackendConfig {
  readonly maxObjects?: number | undefined
  readonly maxStrokeSegments?: number | undefined
  readonly maxHudQuads?: number | undefined
  readonly maxDynamicInstances?: number | undefined
  readonly powerPreference?: "high-performance" | "low-power" | undefined
  readonly gpu?: WebGpuNavigatorLike | undefined
}

const createWebGpuServiceScoped = (
  canvas: BrowserCanvasLike,
  options?: BrowserWebGpuOptions
): Effect.Effect<
  GpuBackendService,
  GpuUnavailableError | OutOfVramError | PipelineCompileError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const navGpu =
      options?.gpu ??
      ((globalThis as { navigator?: { gpu?: WebGpuNavigatorLike } }).navigator?.gpu ?? null)
    if (!navGpu) {
      return yield* new GpuUnavailableError({
        backend: "webgpu",
        reason: "navigator.gpu is not available in this runtime"
      })
    }

    const adapter = yield* Effect.tryPromise({
      try: () =>
        navGpu.requestAdapter({
          powerPreference: options?.powerPreference ?? "high-performance"
        }),
      catch: (err) =>
        new GpuUnavailableError({
          backend: "webgpu",
          reason: `requestAdapter failed: ${String(err)}`
        })
    })
    if (!adapter) {
      return yield* new GpuUnavailableError({
        backend: "webgpu",
        reason: "No WebGPU adapter found"
      })
    }

    const device = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => adapter.requestDevice(),
        catch: (err) =>
          new GpuUnavailableError({
            backend: "webgpu",
            reason: `requestDevice failed: ${String(err)}`
          })
      }).pipe(
        Effect.flatMap((dev) =>
          dev
            ? Effect.succeed(dev)
            : Effect.fail(
                new GpuUnavailableError({
                  backend: "webgpu",
                  reason: "requestDevice returned null"
                })
              )
        )
      ),
      (dev) =>
        Effect.sync(() => {
          dev.destroy?.()
        })
    )

    const ctx = canvas.getContext("webgpu") as WebGpuCanvasContextLike | null
    if (!ctx) {
      return yield* new GpuUnavailableError({
        backend: "webgpu",
        reason: "canvas.getContext('webgpu') returned null"
      })
    }

    let width = Math.max(1, Math.floor(options?.width ?? (canvas.width || 640)))
    let height = Math.max(1, Math.floor(options?.height ?? (canvas.height || 480)))
    canvas.width = width
    canvas.height = height

    const swapchainFormat = navGpu.getPreferredCanvasFormat()
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        ctx.configure({ device, format: swapchainFormat, alphaMode: "opaque" })
        return ctx
      }),
      (c) =>
        Effect.sync(() => {
          c.unconfigure?.()
        })
    )

    const supportsFullRenderGraph = typeof device.createSampler === "function"
    let rgConfig = resolveRenderGraphConfig(
      options?.renderGraph,
      supportsFullRenderGraph
        ? DEFAULT_RENDER_GRAPH_CONFIG
        : {
            ...DEFAULT_RENDER_GRAPH_CONFIG,
            hdrEnabled: false,
            bloom: { ...DEFAULT_RENDER_GRAPH_CONFIG.bloom, enabled: false, levels: 0 }
          }
    )

    const vramBudgetBytes = options?.vramBudgetBytes ?? 64 * 1024 * 1024
    let vramAllocated = 0
    let internalResourceCount = 0
    let nextHandleId = 1

    const tryReserveVram = (
      label: string,
      bytes: number
    ): Effect.Effect<void, OutOfVramError> =>
      Effect.suspend(() => {
        if (vramAllocated + bytes > vramBudgetBytes) {
          return Effect.fail(
            new OutOfVramError({
              label,
              requestedBytes: bytes,
              budgetBytes: vramBudgetBytes,
              allocatedBytes: vramAllocated
            })
          )
        }
        vramAllocated += bytes
        return Effect.void
      })

    const releaseVram = (bytes: number): void => {
      vramAllocated = Math.max(0, vramAllocated - bytes)
    }

    const acquireScopedBuffer = (
      label: string,
      size: number,
      usage: number
    ): Effect.Effect<WebGpuBufferLike, OutOfVramError, Scope.Scope> =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const aligned = align4(size)
          yield* tryReserveVram(label, aligned)
          const buf = device.createBuffer({ label, size: aligned, usage })
          internalResourceCount += 1
          return { buf, bytes: aligned }
        }),
        ({ buf, bytes }) =>
          Effect.sync(() => {
            buf.destroy()
            releaseVram(bytes)
            internalResourceCount = Math.max(0, internalResourceCount - 1)
          })
      ).pipe(Effect.map(({ buf }) => buf))

    const acquireScopedTexture = (
      label: string,
      w: number,
      h: number,
      format: string,
      usage: number,
      bytesPerPixel: number
    ): Effect.Effect<WebGpuTextureLike, OutOfVramError, Scope.Scope> =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const bytes = Math.max(1, w) * Math.max(1, h) * bytesPerPixel
          yield* tryReserveVram(label, bytes)
          const tex = device.createTexture({ label, size: [w, h], format, usage })
          internalResourceCount += 1
          return { tex, bytes }
        }),
        ({ tex, bytes }) =>
          Effect.sync(() => {
            tex.destroy()
            releaseVram(bytes)
            internalResourceCount = Math.max(0, internalResourceCount - 1)
          })
      ).pipe(Effect.map(({ tex }) => tex))

    // Core depth, frame uniform & object storage buffers (preserving canonical labels)
    let depthBytes = width * height * 4
    yield* tryReserveVram("effect-3d.depth", depthBytes)
    let depthTexture: WebGpuTextureLike = device.createTexture({
      label: "effect-3d.depth",
      size: [width, height],
      format: "depth24plus",
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT
    })
    internalResourceCount += 1
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        depthTexture.destroy()
        releaseVram(depthBytes)
        depthBytes = 0
        internalResourceCount = Math.max(0, internalResourceCount - 1)
      })
    )

    const maxObjects = Math.max(1, Math.floor(options?.maxObjects ?? 1024))
    const frameUniformBuffer = yield* acquireScopedBuffer(
      "effect-3d.frame-uniforms",
      FRAME_UNIFORM_BYTES,
      GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
    )
    const objectStorageBuffer = yield* acquireScopedBuffer(
      "effect-3d.object-storage",
      maxObjects * OBJECT_UNIFORM_BYTES,
      GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
    )

    // Shader module compiler helper with WGSL compilationInfo diagnostics
    const compileModuleChecked = (
      label: string,
      wgsl: string
    ): Effect.Effect<WebGpuShaderModuleLike, ShaderCompileError> =>
      Effect.gen(function* () {
        const staticDiagnostics = validateWgslSource(label, wgsl)
        if (staticDiagnostics.length > 0) {
          return yield* new ShaderCompileError({ label, diagnostics: staticDiagnostics })
        }
        const module = device.createShaderModule({ label, code: wgsl })
        if (module.getCompilationInfo) {
          const info = yield* Effect.promise(() =>
            module.getCompilationInfo!().catch(() => ({
              messages: [] as ReadonlyArray<WebGpuCompilationMessageLike>
            }))
          )
          const errors = info.messages
            .filter((m) => m.type === "error")
            .map((m) =>
              m.lineNum !== undefined
                ? `${label}:${m.lineNum}:${m.linePos ?? 0}: ${m.message}`
                : `${label}: ${m.message}`
            )
          if (errors.length > 0) {
            return yield* new ShaderCompileError({ label, diagnostics: errors })
          }
        }
        return module
      })

    const createPipelineSafe = (
      label: string,
      stage: string,
      descriptor: unknown
    ): Effect.Effect<WebGpuRenderPipelineLike, PipelineCompileError> =>
      Effect.try({
        try: () => device.createRenderPipeline(descriptor),
        catch: (err) =>
          new PipelineCompileError({
            label,
            stage,
            reason: String(err)
          })
      })

    const buildMeshPipelineForFormat = (
      label: string,
      module: WebGpuShaderModuleLike,
      targetFormat: string
    ): Effect.Effect<
      { readonly pipeline: WebGpuRenderPipelineLike; readonly bindGroup: WebGpuBindGroupLike },
      PipelineCompileError
    > =>
      Effect.gen(function* () {
        const pipeline = yield* createPipelineSafe(label, "mesh-opaque", {
          label: `${label}.pipeline`,
          layout: "auto",
          vertex: {
            module,
            entryPoint: "vs_main",
            buffers: [
              {
                arrayStride: VERTEX_STRIDE_BYTES,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: "float32x3" },
                  { shaderLocation: 1, offset: 12, format: "float32x3" },
                  { shaderLocation: 2, offset: 24, format: "float32x4" }
                ]
              }
            ]
          },
          fragment: {
            module,
            entryPoint: "fs_main",
            targets: [{ format: targetFormat }]
          },
          primitive: {
            topology: "triangle-list",
            cullMode: "back",
            frontFace: "ccw"
          },
          depthStencil: {
            format: "depth24plus",
            depthWriteEnabled: true,
            depthCompare: "less"
          }
        })
        const bindGroup = device.createBindGroup({
          label: `${label}.bindGroup`,
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: frameUniformBuffer } },
            { binding: 1, resource: { buffer: objectStorageBuffer } }
          ]
        })
        return { pipeline, bindGroup }
      })

    // ---- Full Multi-Pass HDR RenderGraph Resources (when WebGPU supports samplers) ----

    interface BloomLevelResource {
      readonly spec: BloomMipSpec
      readonly texture: WebGpuTextureLike
      readonly view: WebGpuTextureViewLike
    }

    interface RenderGraphTargets {
      hdrTexture: WebGpuTextureLike | null
      hdrView: WebGpuTextureViewLike | null
      hdrBytes: number
      bloomMips: Array<BloomLevelResource>
      bloomBytes: number
      pickTexture: WebGpuTextureLike | null
      pickView: WebGpuTextureViewLike | null
      pickStagingBuffer: WebGpuBufferLike | null
      pickBytes: number
      version: number
    }

    const targets: RenderGraphTargets = {
      hdrTexture: null,
      hdrView: null,
      hdrBytes: 0,
      bloomMips: [],
      bloomBytes: 0,
      pickTexture: null,
      pickView: null,
      pickStagingBuffer: null,
      pickBytes: 0,
      version: 0
    }

    const destroyRenderTargets = (): void => {
      if (targets.hdrTexture) {
        targets.hdrTexture.destroy()
        releaseVram(targets.hdrBytes)
        internalResourceCount = Math.max(0, internalResourceCount - 1)
        targets.hdrTexture = null
        targets.hdrView = null
        targets.hdrBytes = 0
      }
      if (targets.bloomMips.length > 0) {
        for (const mip of targets.bloomMips) {
          mip.texture.destroy()
          internalResourceCount = Math.max(0, internalResourceCount - 1)
        }
        releaseVram(targets.bloomBytes)
        targets.bloomMips = []
        targets.bloomBytes = 0
      }
      if (targets.pickTexture) {
        targets.pickTexture.destroy()
        internalResourceCount = Math.max(0, internalResourceCount - 1)
        targets.pickTexture = null
        targets.pickView = null
      }
      if (targets.pickStagingBuffer) {
        targets.pickStagingBuffer.destroy()
        internalResourceCount = Math.max(0, internalResourceCount - 1)
        targets.pickStagingBuffer = null
      }
      if (targets.pickBytes > 0) {
        releaseVram(targets.pickBytes)
        targets.pickBytes = 0
      }
    }

    // Ensure dynamic targets are always destroyed when the WebGPU Layer Scope closes
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        destroyRenderTargets()
      })
    )

    const syncHdrAndBloomTargets = (
      nextConfig: RenderGraphConfig
    ): Effect.Effect<void, OutOfVramError> =>
      Effect.suspend(() => {
        if (!supportsFullRenderGraph) return Effect.void
        const wantHdr = nextConfig.hdrEnabled
        const wantBloom = isBloomActive(nextConfig)
        const nextHdrBytes = wantHdr ? width * height * 8 : 0
        const nextMipSpecs = wantBloom
          ? computeBloomMipChain(width, height, nextConfig.bloom.levels)
          : []
        let nextBloomBytes = 0
        for (const m of nextMipSpecs) nextBloomBytes += m.bytes

        const currentTargetBytes = targets.hdrBytes + targets.bloomBytes
        const nextTargetBytes = nextHdrBytes + nextBloomBytes
        const baseVram = vramAllocated - currentTargetBytes
        if (baseVram + nextTargetBytes > vramBudgetBytes) {
          return Effect.fail(
            new OutOfVramError({
              label: "effect-3d.render-graph-targets",
              requestedBytes: nextTargetBytes,
              budgetBytes: vramBudgetBytes,
              allocatedBytes: baseVram
            })
          )
        }

        // Reconcile HDR target
        if (wantHdr && !targets.hdrTexture) {
          const tex = device.createTexture({
            label: "effect-3d.hdr-color",
            size: [width, height],
            format: "rgba16float",
            usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING
          })
          targets.hdrTexture = tex
          targets.hdrView = tex.createView()
          targets.hdrBytes = nextHdrBytes
          vramAllocated += nextHdrBytes
          internalResourceCount += 1
        } else if (!wantHdr && targets.hdrTexture) {
          targets.hdrTexture.destroy()
          releaseVram(targets.hdrBytes)
          internalResourceCount = Math.max(0, internalResourceCount - 1)
          targets.hdrTexture = null
          targets.hdrView = null
          targets.hdrBytes = 0
        }

        // Reconcile Bloom mip pyramid if level count changed
        if (targets.bloomMips.length !== nextMipSpecs.length) {
          for (const mip of targets.bloomMips) {
            mip.texture.destroy()
            internalResourceCount = Math.max(0, internalResourceCount - 1)
          }
          releaseVram(targets.bloomBytes)
          targets.bloomMips = []
          targets.bloomBytes = 0

          for (const spec of nextMipSpecs) {
            const tex = device.createTexture({
              label: `effect-3d.bloom-mip-${spec.level}`,
              size: [spec.width, spec.height],
              format: "rgba16float",
              usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING
            })
            targets.bloomMips.push({
              spec,
              texture: tex,
              view: tex.createView()
            })
            internalResourceCount += 1
          }
          targets.bloomBytes = nextBloomBytes
          vramAllocated += nextBloomBytes
          targets.version += 1
        }
        if ((wantHdr && targets.hdrTexture !== null) || (!wantHdr && targets.hdrTexture === null)) {
          targets.version += 1
        }

        return Effect.void
      })

    interface FullGraphResources {
      readonly linearSampler: WebGpuSamplerLike
      readonly dummyBlackView: WebGpuTextureViewLike
      readonly dummyWhiteView: WebGpuTextureViewLike
      readonly gridUniformBuffer: WebGpuBufferLike
      readonly strokeUniformBuffer: WebGpuBufferLike
      readonly strokeModelsBuffer: WebGpuBufferLike
      readonly dynamicStrokeBuffer: WebGpuBufferLike
      readonly dynamicStrokeCapacity: number
      readonly dynamicInstancedBuffer: WebGpuBufferLike
      readonly dynamicInstancedCapacity: number
      readonly bloomExtractUniformBuffer: WebGpuBufferLike
      readonly bloomBlurUniformBuffers: ReadonlyArray<WebGpuBufferLike>
      readonly tonemapUniformBuffer: WebGpuBufferLike
      readonly hudUniformBuffer: WebGpuBufferLike
      readonly dynamicHudQuadBuffer: WebGpuBufferLike
      readonly dynamicHudQuadCapacity: number
      readonly pickFrameUniformBuffer: WebGpuBufferLike
      readonly pickObjectStorageBuffer: WebGpuBufferLike
      readonly instancedModule: WebGpuShaderModuleLike
      readonly gridModule: WebGpuShaderModuleLike
      readonly strokeModule: WebGpuShaderModuleLike
      readonly instancedPipelines: Map<string, WebGpuRenderPipelineLike>
      readonly gridPipelines: Map<string, { readonly pipeline: WebGpuRenderPipelineLike; readonly bindGroup: WebGpuBindGroupLike }>
      readonly stroke3dPipelines: Map<string, WebGpuRenderPipelineLike>
      readonly dynamicInstancedBindGroups: Map<string, WebGpuBindGroupLike>
      readonly dynamicStroke3dBindGroups: Map<string, WebGpuBindGroupLike>
      readonly dynamicHudStrokeBindGroup: WebGpuBindGroupLike
      readonly hudStrokePipeline: WebGpuRenderPipelineLike
      readonly bloomExtractPipeline: WebGpuRenderPipelineLike
      readonly bloomDownPipeline: WebGpuRenderPipelineLike
      readonly bloomUpPipeline: WebGpuRenderPipelineLike
      readonly tonemapPipeline: WebGpuRenderPipelineLike
      readonly hudQuadPipeline: WebGpuRenderPipelineLike
      readonly pickPipeline: WebGpuRenderPipelineLike
      readonly hudQuadBindGroup: WebGpuBindGroupLike
      readonly pickBindGroup: WebGpuBindGroupLike
      cachedPostVersion: number
      bloomExtractBindGroup: WebGpuBindGroupLike | null
      bloomDownBindGroups: Array<WebGpuBindGroupLike>
      bloomUpBindGroups: Array<WebGpuBindGroupLike>
      tonemapBindGroupBloom: WebGpuBindGroupLike | null
      tonemapBindGroupNoBloom: WebGpuBindGroupLike | null
    }

    let fullGraph: FullGraphResources | null = null

    if (supportsFullRenderGraph) {
      yield* syncHdrAndBloomTargets(rgConfig)

      const linearSampler = device.createSampler!({
        label: "effect-3d.linear-sampler",
        magFilter: "linear",
        minFilter: "linear",
        mipmapFilter: "linear",
        addressModeU: "clamp-to-edge",
        addressModeV: "clamp-to-edge"
      })

      const dummyBlackTex = yield* acquireScopedTexture(
        "effect-3d.dummy-black",
        1,
        1,
        "rgba16float",
        GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
        8
      )
      device.queue.writeTexture?.(
        { texture: dummyBlackTex },
        new Uint16Array([0, 0, 0, 0x3c00]),
        { bytesPerRow: 8, rowsPerImage: 1 },
        [1, 1]
      )
      const dummyBlackView = dummyBlackTex.createView()

      const dummyWhiteTex = yield* acquireScopedTexture(
        "effect-3d.dummy-white",
        1,
        1,
        "rgba8unorm",
        GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
        4
      )
      device.queue.writeTexture?.(
        { texture: dummyWhiteTex },
        new Uint8Array([255, 255, 255, 255]),
        { bytesPerRow: 4, rowsPerImage: 1 },
        [1, 1]
      )
      const dummyWhiteView = dummyWhiteTex.createView()

      const glyphAtlas = options?.glyphAtlas ?? getDefaultMsdfAtlas()
      const glyphAtlasTex = yield* acquireScopedTexture(
        "effect-3d.hud-glyph-atlas",
        glyphAtlas.width,
        glyphAtlas.height,
        "rgba8unorm",
        GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
        4
      )
      device.queue.writeTexture?.(
        { texture: glyphAtlasTex },
        glyphAtlas.pixels,
        { bytesPerRow: glyphAtlas.width * 4, rowsPerImage: glyphAtlas.height },
        [glyphAtlas.width, glyphAtlas.height]
      )
      const glyphAtlasView = glyphAtlasTex.createView()

      const gridUniformBuffer = yield* acquireScopedBuffer(
        "effect-3d.grid-uniforms",
        GRID_UNIFORM_BYTES,
        GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      )
      const strokeUniformBuffer = yield* acquireScopedBuffer(
        "effect-3d.stroke-uniforms",
        STROKE_UNIFORM_BYTES,
        GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      )
      const strokeModelsBuffer = yield* acquireScopedBuffer(
        "effect-3d.stroke-models",
        MAX_STROKE_MODELS * 64,
        GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
      )

      const dynamicStrokeCapacity = Math.max(
        64,
        Math.min(MAX_STROKE_SEGMENTS, Math.floor(options?.maxStrokeSegments ?? 8192))
      )
      const dynamicStrokeBuffer = yield* acquireScopedBuffer(
        "effect-3d.dynamic-strokes",
        dynamicStrokeCapacity * STROKE_SEGMENT_BYTES,
        GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
      )

      const dynamicInstancedCapacity = Math.max(
        64,
        Math.floor(options?.maxDynamicInstances ?? 2048)
      )
      const dynamicInstancedBuffer = yield* acquireScopedBuffer(
        "effect-3d.dynamic-instances",
        dynamicInstancedCapacity * INSTANCE_STRIDE_BYTES,
        GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
      )

      const bloomExtractUniformBuffer = yield* acquireScopedBuffer(
        "effect-3d.bloom-extract-uniforms",
        BLOOM_EXTRACT_UNIFORM_BYTES,
        GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      )
      const bloomBlurUniformBuffers: Array<WebGpuBufferLike> = []
      for (let i = 0; i < MAX_BLOOM_BLUR_PASSES; i++) {
        bloomBlurUniformBuffers.push(
          yield* acquireScopedBuffer(
            `effect-3d.bloom-blur-u.${i}`,
            BLOOM_BLUR_UNIFORM_BYTES,
            GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
          )
        )
      }
      const tonemapUniformBuffer = yield* acquireScopedBuffer(
        "effect-3d.tonemap-uniforms",
        TONEMAP_UNIFORM_BYTES,
        GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      )
      const hudUniformBuffer = yield* acquireScopedBuffer(
        "effect-3d.hud-uniforms",
        HUD_UNIFORM_BYTES,
        GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      )
      const dynamicHudQuadCapacity = Math.max(
        64,
        Math.min(MAX_HUD_QUADS, Math.floor(options?.maxHudQuads ?? 2048))
      )
      const dynamicHudQuadBuffer = yield* acquireScopedBuffer(
        "effect-3d.hud-quads",
        dynamicHudQuadCapacity * HUD_QUAD_BYTES,
        GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
      )

      const pickFrameUniformBuffer = yield* acquireScopedBuffer(
        "effect-3d.pick-frame-uniforms",
        PICK_FRAME_UNIFORM_BYTES,
        GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      )
      const pickObjectStorageBuffer = yield* acquireScopedBuffer(
        "effect-3d.pick-objects",
        Math.max(maxObjects, dynamicInstancedCapacity) * PICK_OBJECT_STRIDE_BYTES,
        GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
      )

      // Compile built-in RenderGraph shaders
      const compileBuiltin = (label: string, wgsl: string) =>
        compileModuleChecked(label, wgsl).pipe(
          Effect.mapError(
            (err) =>
              new PipelineCompileError({
                label,
                stage: "wgsl-compile",
                reason: err.diagnostics.join("; ")
              })
          )
        )

      const instancedModule = yield* compileBuiltin("effect-3d.instanced-mesh", INSTANCED_MESH_WGSL)
      const gridModule = yield* compileBuiltin("effect-3d.grid-plane", GRID_PLANE_WGSL)
      const strokeModule = yield* compileBuiltin("effect-3d.stroke-sdf", STROKE_WGSL)
      const bloomExtractModule = yield* compileBuiltin("effect-3d.bloom-extract", BLOOM_EXTRACT_WGSL)
      const bloomBlurModule = yield* compileBuiltin("effect-3d.bloom-blur", BLOOM_BLUR_WGSL)
      const tonemapModule = yield* compileBuiltin("effect-3d.tonemap", TONEMAP_COMPOSITE_WGSL)
      const hudQuadModule = yield* compileBuiltin("effect-3d.hud-quad", HUD_QUAD_WGSL)
      const pickModule = yield* compileBuiltin("effect-3d.pick-id", PICK_ID_WGSL)

      const bloomExtractPipeline = yield* createPipelineSafe(
        "effect-3d.bloom-extract",
        "bloom-extract",
        {
          label: "effect-3d.bloom-extract.pipeline",
          layout: "auto",
          vertex: { module: bloomExtractModule, entryPoint: "vs_main" },
          fragment: {
            module: bloomExtractModule,
            entryPoint: "fs_main",
            targets: [{ format: "rgba16float" }]
          },
          primitive: { topology: "triangle-list", cullMode: "none" }
        }
      )

      const bloomDownPipeline = yield* createPipelineSafe("effect-3d.bloom-down", "bloom-down", {
        label: "effect-3d.bloom-down.pipeline",
        layout: "auto",
        vertex: { module: bloomBlurModule, entryPoint: "vs_main" },
        fragment: {
          module: bloomBlurModule,
          entryPoint: "fs_main",
          targets: [{ format: "rgba16float" }]
        },
        primitive: { topology: "triangle-list", cullMode: "none" }
      })

      const bloomUpPipeline = yield* createPipelineSafe("effect-3d.bloom-up", "bloom-up", {
        label: "effect-3d.bloom-up.pipeline",
        layout: "auto",
        vertex: { module: bloomBlurModule, entryPoint: "vs_main" },
        fragment: {
          module: bloomBlurModule,
          entryPoint: "fs_up",
          targets: [
            {
              format: "rgba16float",
              blend: {
                color: { srcFactor: "one", dstFactor: "one", operation: "add" },
                alpha: { srcFactor: "one", dstFactor: "one", operation: "add" }
              }
            }
          ]
        },
        primitive: { topology: "triangle-list", cullMode: "none" }
      })

      const tonemapPipeline = yield* createPipelineSafe("effect-3d.tonemap", "tonemap", {
        label: "effect-3d.tonemap.pipeline",
        layout: "auto",
        vertex: { module: tonemapModule, entryPoint: "vs_main" },
        fragment: {
          module: tonemapModule,
          entryPoint: "fs_main",
          targets: [{ format: swapchainFormat }]
        },
        primitive: { topology: "triangle-list", cullMode: "none" }
      })

      const hudQuadPipeline = yield* createPipelineSafe("effect-3d.hud-quad", "hud-quad", {
        label: "effect-3d.hud-quad.pipeline",
        layout: "auto",
        vertex: { module: hudQuadModule, entryPoint: "vs_main" },
        fragment: {
          module: hudQuadModule,
          entryPoint: "fs_main",
          targets: [
            {
              format: swapchainFormat,
              blend: {
                color: {
                  srcFactor: "src-alpha",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                },
                alpha: {
                  srcFactor: "one",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                }
              }
            }
          ]
        },
        primitive: { topology: "triangle-list", cullMode: "none" }
      })

      const hudStrokePipeline = yield* createPipelineSafe("effect-3d.hud-stroke", "hud-stroke", {
        label: "effect-3d.hud-stroke.pipeline",
        layout: "auto",
        vertex: { module: strokeModule, entryPoint: "vs_main" },
        fragment: {
          module: strokeModule,
          entryPoint: "fs_hud",
          targets: [
            {
              format: swapchainFormat,
              blend: {
                color: {
                  srcFactor: "src-alpha",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                },
                alpha: {
                  srcFactor: "one",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                }
              }
            }
          ]
        },
        primitive: { topology: "triangle-list", cullMode: "none" }
      })

      const pickPipeline = yield* createPipelineSafe("effect-3d.pick-id", "pick-id", {
        label: "effect-3d.pick-id.pipeline",
        layout: "auto",
        vertex: {
          module: pickModule,
          entryPoint: "vs_main",
          buffers: [
            {
              arrayStride: VERTEX_STRIDE_BYTES,
              attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }]
            }
          ]
        },
        fragment: {
          module: pickModule,
          entryPoint: "fs_main",
          targets: [{ format: "r32uint" }]
        },
        primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
        depthStencil: {
          format: "depth24plus",
          depthWriteEnabled: true,
          depthCompare: "less"
        }
      })

      const hudQuadBindGroup = device.createBindGroup({
        label: "effect-3d.hud-quad.bindGroup",
        layout: hudQuadPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: hudUniformBuffer } },
          { binding: 1, resource: { buffer: dynamicHudQuadBuffer } },
          { binding: 2, resource: glyphAtlasView },
          { binding: 3, resource: linearSampler }
        ]
      })

      const pickBindGroup = device.createBindGroup({
        label: "effect-3d.pick-id.bindGroup",
        layout: pickPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: pickFrameUniformBuffer } },
          { binding: 1, resource: { buffer: pickObjectStorageBuffer } }
        ]
      })

      const dynamicHudStrokeBindGroup = device.createBindGroup({
        label: "effect-3d.hud-stroke.dynamic.bg",
        layout: hudStrokePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: strokeUniformBuffer } },
          { binding: 1, resource: { buffer: strokeModelsBuffer } },
          { binding: 2, resource: { buffer: dynamicStrokeBuffer } }
        ]
      })

      fullGraph = {
        linearSampler,
        dummyBlackView,
        dummyWhiteView,
        gridUniformBuffer,
        strokeUniformBuffer,
        strokeModelsBuffer,
        dynamicStrokeBuffer,
        dynamicStrokeCapacity,
        dynamicInstancedBuffer,
        dynamicInstancedCapacity,
        bloomExtractUniformBuffer,
        bloomBlurUniformBuffers,
        tonemapUniformBuffer,
        hudUniformBuffer,
        dynamicHudQuadBuffer,
        dynamicHudQuadCapacity,
        pickFrameUniformBuffer,
        pickObjectStorageBuffer,
        instancedModule,
        gridModule,
        strokeModule,
        instancedPipelines: new Map(),
        gridPipelines: new Map(),
        stroke3dPipelines: new Map(),
        dynamicInstancedBindGroups: new Map(),
        dynamicStroke3dBindGroups: new Map(),
        dynamicHudStrokeBindGroup,
        hudStrokePipeline,
        bloomExtractPipeline,
        bloomDownPipeline,
        bloomUpPipeline,
        tonemapPipeline,
        hudQuadPipeline,
        pickPipeline,
        hudQuadBindGroup,
        pickBindGroup,
        cachedPostVersion: -1,
        bloomExtractBindGroup: null,
        bloomDownBindGroups: [],
        bloomUpBindGroups: [],
        tonemapBindGroupBloom: null,
        tonemapBindGroupNoBloom: null
      }
    }

    const ensurePostBindGroups = (fg: FullGraphResources): void => {
      if (fg.cachedPostVersion === targets.version) return
      fg.cachedPostVersion = targets.version
      fg.bloomExtractBindGroup = null
      fg.bloomDownBindGroups = []
      fg.bloomUpBindGroups = []
      fg.tonemapBindGroupBloom = null
      fg.tonemapBindGroupNoBloom = null

      if (!targets.hdrView) return

      fg.tonemapBindGroupNoBloom = device.createBindGroup({
        label: "effect-3d.tonemap.nobloom.bg",
        layout: fg.tonemapPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: fg.tonemapUniformBuffer } },
          { binding: 1, resource: targets.hdrView },
          { binding: 2, resource: fg.dummyBlackView },
          { binding: 3, resource: fg.linearSampler }
        ]
      })

      const mips = targets.bloomMips
      if (mips.length === 0) return

      fg.bloomExtractBindGroup = device.createBindGroup({
        label: "effect-3d.bloom-extract.bg",
        layout: fg.bloomExtractPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: fg.bloomExtractUniformBuffer } },
          { binding: 1, resource: targets.hdrView },
          { binding: 2, resource: fg.linearSampler }
        ]
      })

      let uIdx = 0
      for (let i = 1; i < mips.length && uIdx < fg.bloomBlurUniformBuffers.length; i++) {
        const uBuf = fg.bloomBlurUniformBuffers[uIdx++]!
        fg.bloomDownBindGroups.push(
          device.createBindGroup({
            label: `effect-3d.bloom-down.${i}.bg`,
            layout: fg.bloomDownPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: uBuf } },
              { binding: 1, resource: mips[i - 1]!.view },
              { binding: 2, resource: fg.linearSampler }
            ]
          })
        )
      }
      for (let i = mips.length - 1; i >= 1 && uIdx < fg.bloomBlurUniformBuffers.length; i--) {
        const uBuf = fg.bloomBlurUniformBuffers[uIdx++]!
        fg.bloomUpBindGroups.push(
          device.createBindGroup({
            label: `effect-3d.bloom-up.${i}.bg`,
            layout: fg.bloomUpPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: uBuf } },
              { binding: 1, resource: mips[i]!.view },
              { binding: 2, resource: fg.linearSampler }
            ]
          })
        )
      }

      fg.tonemapBindGroupBloom = device.createBindGroup({
        label: "effect-3d.tonemap.bloom.bg",
        layout: fg.tonemapPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: fg.tonemapUniformBuffer } },
          { binding: 1, resource: targets.hdrView },
          { binding: 2, resource: mips[0]!.view },
          { binding: 3, resource: fg.linearSampler }
        ]
      })
    }

    const getInstancedPipeline = (fg: FullGraphResources, targetFormat: string) => {
      let p = fg.instancedPipelines.get(targetFormat)
      if (!p) {
        p = device.createRenderPipeline({
          label: `effect-3d.instanced.${targetFormat}`,
          layout: "auto",
          vertex: {
            module: fg.instancedModule,
            entryPoint: "vs_main",
            buffers: [
              {
                arrayStride: VERTEX_STRIDE_BYTES,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: "float32x3" },
                  { shaderLocation: 1, offset: 12, format: "float32x3" },
                  { shaderLocation: 2, offset: 24, format: "float32x4" }
                ]
              }
            ]
          },
          fragment: {
            module: fg.instancedModule,
            entryPoint: "fs_main",
            targets: [{ format: targetFormat }]
          },
          primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
          depthStencil: {
            format: "depth24plus",
            depthWriteEnabled: true,
            depthCompare: "less"
          }
        })
        fg.instancedPipelines.set(targetFormat, p)
      }
      return p
    }

    const getGridPipeline = (fg: FullGraphResources, targetFormat: string) => {
      let entry = fg.gridPipelines.get(targetFormat)
      if (!entry) {
        const pipeline = device.createRenderPipeline({
          label: `effect-3d.grid.${targetFormat}`,
          layout: "auto",
          vertex: { module: fg.gridModule, entryPoint: "vs_main" },
          fragment: {
            module: fg.gridModule,
            entryPoint: "fs_main",
            targets: [{ format: targetFormat }]
          },
          primitive: { topology: "triangle-list", cullMode: "none" },
          depthStencil: {
            format: "depth24plus",
            depthWriteEnabled: true,
            depthCompare: "less"
          }
        })
        const bindGroup = device.createBindGroup({
          label: `effect-3d.grid.bg.${targetFormat}`,
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: fg.gridUniformBuffer } }]
        })
        entry = { pipeline, bindGroup }
        fg.gridPipelines.set(targetFormat, entry)
      }
      return entry
    }

    const getStroke3dPipeline = (fg: FullGraphResources, targetFormat: string) => {
      let p = fg.stroke3dPipelines.get(targetFormat)
      if (!p) {
        p = device.createRenderPipeline({
          label: `effect-3d.stroke3d.${targetFormat}`,
          layout: "auto",
          vertex: { module: fg.strokeModule, entryPoint: "vs_main" },
          fragment: {
            module: fg.strokeModule,
            entryPoint: "fs_main",
            targets: [
              {
                format: targetFormat,
                blend: {
                  color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
                  alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" }
                }
              }
            ]
          },
          primitive: { topology: "triangle-list", cullMode: "none" },
          depthStencil: {
            format: "depth24plus",
            depthWriteEnabled: false,
            depthCompare: "less-equal"
          }
        })
        fg.stroke3dPipelines.set(targetFormat, p)
      }
      return p
    }

    // ---- Resource Registries & Pre-Allocated CPU Staging Scratch ----

    interface WebGpuGeom {
      readonly handle: GeometryHandle
      readonly data: GeometryData
      readonly vertexBuffer: WebGpuBufferLike
      readonly indexBuffer: WebGpuBufferLike
    }
    interface WebGpuShader {
      readonly handle: ShaderHandle
      readonly module: WebGpuShaderModuleLike
      readonly pipelinesByFormat: Map<
        string,
        { readonly pipeline: WebGpuRenderPipelineLike; readonly bindGroup: WebGpuBindGroupLike }
      >
    }
    interface WebGpuInstanceBuf {
      readonly handle: InstanceBufferHandle
      readonly buffer: WebGpuBufferLike
      readonly mirror: Float32Array
      readonly bindGroupsByFormat: Map<string, WebGpuBindGroupLike>
    }
    interface WebGpuStrokeBuf {
      readonly handle: StrokeBufferHandle
      readonly buffer: WebGpuBufferLike
      readonly mirror: Float32Array
      readonly bindGroupsByFormat: Map<string, WebGpuBindGroupLike>
      hudBindGroup: WebGpuBindGroupLike | null
      count: number
    }

    const geometries = new Map<number, WebGpuGeom>()
    const shaders = new Map<number, WebGpuShader>()
    const instanceBuffers = new Map<number, WebGpuInstanceBuf>()
    const strokeBuffers = new Map<number, WebGpuStrokeBuf>()

    const activePass1Format = (): string =>
      fullGraph && rgConfig.hdrEnabled && targets.hdrView ? "rgba16float" : swapchainFormat

    const defaultModule = yield* compileModuleChecked("effect-3d.default-lit", DEFAULT_LIT_WGSL).pipe(
      Effect.mapError(
        (err) =>
          new GpuUnavailableError({
            backend: "webgpu",
            reason: `Default WGSL shader failed to compile: ${err.diagnostics.join("; ")}`
          })
      )
    )
    const defaultPipelines = new Map<
      string,
      { readonly pipeline: WebGpuRenderPipelineLike; readonly bindGroup: WebGpuBindGroupLike }
    >()
    const initialDefaultPipe = yield* buildMeshPipelineForFormat(
      "effect-3d.default-lit",
      defaultModule,
      activePass1Format()
    )
    defaultPipelines.set(activePass1Format(), initialDefaultPipe)

    const getDefaultPipelineForFormat = (targetFormat: string) => {
      let entry = defaultPipelines.get(targetFormat)
      if (!entry) {
        const pipeline = device.createRenderPipeline({
          label: `effect-3d.default-lit.${targetFormat}.pipeline`,
          layout: "auto",
          vertex: {
            module: defaultModule,
            entryPoint: "vs_main",
            buffers: [
              {
                arrayStride: VERTEX_STRIDE_BYTES,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: "float32x3" },
                  { shaderLocation: 1, offset: 12, format: "float32x3" },
                  { shaderLocation: 2, offset: 24, format: "float32x4" }
                ]
              }
            ]
          },
          fragment: {
            module: defaultModule,
            entryPoint: "fs_main",
            targets: [{ format: targetFormat }]
          },
          primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
          depthStencil: {
            format: "depth24plus",
            depthWriteEnabled: true,
            depthCompare: "less"
          }
        })
        const bindGroup = device.createBindGroup({
          label: `effect-3d.default-lit.${targetFormat}.bg`,
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: frameUniformBuffer } },
            { binding: 1, resource: { buffer: objectStorageBuffer } }
          ]
        })
        entry = { pipeline, bindGroup }
        defaultPipelines.set(targetFormat, entry)
      }
      return entry
    }

    const frameScratch = new Float32Array(FRAME_UNIFORM_BYTES / 4)
    const objectScratch = new Float32Array(maxObjects * OBJECT_UNIFORM_FLOATS)
    const gridScratch = new Float32Array(GRID_UNIFORM_BYTES / 4)
    const strokeUniformScratch = new Float32Array(STROKE_UNIFORM_BYTES / 4)
    const strokeModelsScratch = new Float32Array(MAX_STROKE_MODELS * 16)
    const identityMat4 = mat4Create()
    strokeModelsScratch.set(identityMat4, 0)
    const dynamicStrokeScratch = fullGraph
      ? new Float32Array(fullGraph.dynamicStrokeCapacity * STROKE_SEGMENT_FLOATS)
      : new Float32Array(0)
    const dynamicInstancedScratch = fullGraph
      ? new Float32Array(fullGraph.dynamicInstancedCapacity * INSTANCE_STRIDE_FLOATS)
      : new Float32Array(0)
    const dynamicHudQuadScratch = fullGraph
      ? new Float32Array(fullGraph.dynamicHudQuadCapacity * HUD_QUAD_FLOATS)
      : new Float32Array(0)
    const bloomExtractScratch = new Float32Array(BLOOM_EXTRACT_UNIFORM_BYTES / 4)
    const bloomBlurScratch = new Float32Array(BLOOM_BLUR_UNIFORM_BYTES / 4)
    const tonemapScratch = new Float32Array(TONEMAP_UNIFORM_BYTES / 4)
    const hudUniformScratch = new Float32Array(HUD_UNIFORM_BYTES / 4)
    const pickFrameScratch = new Float32Array(16)
    const pickObjectBytes =
      Math.max(maxObjects, fullGraph?.dynamicInstancedCapacity ?? maxObjects) *
      PICK_OBJECT_STRIDE_BYTES
    const pickObjectBufferRaw = new ArrayBuffer(pickObjectBytes)
    const pickObjectF32 = new Float32Array(pickObjectBufferRaw)
    const pickObjectU32 = new Uint32Array(pickObjectBufferRaw)

    let lastSnapshot: SceneSnapshot | null = null
    let lastTimings: FrameTimings = createEmptyTimings(vramBudgetBytes, isBloomActive(rgConfig))

    const uploadGeometry: GpuBackendService["uploadGeometry"] = (data) =>
      Effect.acquireRelease(
        Effect.suspend(() => {
          const vbSize = align4(data.vertices.byteLength)
          const ibSize = align4(data.indices.byteLength)
          const bytes = vbSize + ibSize
          if (vramAllocated + bytes > vramBudgetBytes) {
            return Effect.fail(
              new OutOfVramError({
                label: data.label,
                requestedBytes: bytes,
                budgetBytes: vramBudgetBytes,
                allocatedBytes: vramAllocated
              })
            )
          }
          const vertexBuffer = device.createBuffer({
            label: `${data.label}.vb`,
            size: vbSize,
            usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST
          })
          device.queue.writeBuffer(vertexBuffer, 0, data.vertices)

          const indexBuffer = device.createBuffer({
            label: `${data.label}.ib`,
            size: ibSize,
            usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST
          })
          if (data.indices.byteLength % 4 === 0) {
            device.queue.writeBuffer(indexBuffer, 0, data.indices)
          } else {
            const padded = new Uint16Array(data.indices.length + 1)
            padded.set(data.indices)
            device.queue.writeBuffer(indexBuffer, 0, padded)
          }

          const id = nextHandleId++
          vramAllocated += bytes
          const handle: GeometryHandle = {
            id,
            label: data.label,
            vertexCount: Math.floor(data.vertices.length / VERTEX_FLOATS),
            indexCount: data.indices.length,
            bytes
          }
          geometries.set(id, { handle, data, vertexBuffer, indexBuffer })
          return Effect.succeed(handle)
        }),
        (handle) =>
          Effect.sync(() => {
            const entry = geometries.get(handle.id)
            if (entry) {
              geometries.delete(handle.id)
              entry.vertexBuffer.destroy()
              entry.indexBuffer.destroy()
              releaseVram(handle.bytes)
            }
          })
      )

    const compileShader: GpuBackendService["compileShader"] = (label, wgsl) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const module = yield* compileModuleChecked(label, wgsl)
          const fmt = activePass1Format()
          const built = yield* buildMeshPipelineForFormat(label, module, fmt)
          const id = nextHandleId++
          const handle: ShaderHandle = { id, label, wgsl }
          const pipelinesByFormat = new Map<
            string,
            { readonly pipeline: WebGpuRenderPipelineLike; readonly bindGroup: WebGpuBindGroupLike }
          >()
          pipelinesByFormat.set(fmt, built)
          shaders.set(id, { handle, module, pipelinesByFormat })
          return handle
        }),
        (handle) =>
          Effect.sync(() => {
            shaders.delete(handle.id)
          })
      )

    const createInstanceBuffer: GpuBackendService["createInstanceBuffer"] = (
      label,
      capacity,
      strideFloats = INSTANCE_STRIDE_FLOATS
    ) =>
      Effect.acquireRelease(
        Effect.suspend(() => {
          const cap = Math.max(1, Math.floor(capacity))
          const stride = Math.max(INSTANCE_STRIDE_FLOATS, Math.floor(strideFloats))
          const bytes = align4(cap * stride * 4)
          if (vramAllocated + bytes > vramBudgetBytes) {
            return Effect.fail(
              new OutOfVramError({
                label,
                requestedBytes: bytes,
                budgetBytes: vramBudgetBytes,
                allocatedBytes: vramAllocated
              })
            )
          }
          const buffer = device.createBuffer({
            label: `${label}.instances`,
            size: bytes,
            usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
          })
          const mirror = new Float32Array(cap * stride)
          const id = nextHandleId++
          vramAllocated += bytes
          const handle: InstanceBufferHandle = {
            id,
            label,
            capacity: cap,
            strideFloats: stride,
            bytes,
            writeRange: (src, offsetFloats = 0) => {
              const start = Math.max(0, Math.min(mirror.length, Math.floor(offsetFloats)))
              const len = Math.min(src.length, mirror.length - start)
              if (len <= 0) return
              const slice = src.subarray(0, len)
              mirror.set(slice, start)
              device.queue.writeBuffer(buffer, start * 4, slice)
            }
          }
          instanceBuffers.set(id, { handle, buffer, mirror, bindGroupsByFormat: new Map() })
          return Effect.succeed(handle)
        }),
        (handle) =>
          Effect.sync(() => {
            const entry = instanceBuffers.get(handle.id)
            if (entry) {
              instanceBuffers.delete(handle.id)
              entry.buffer.destroy()
              releaseVram(handle.bytes)
            }
          })
      )

    const createStrokeBuffer: GpuBackendService["createStrokeBuffer"] = (label, maxSegments) =>
      Effect.acquireRelease(
        Effect.suspend(() => {
          const cap = Math.max(1, Math.min(MAX_STROKE_SEGMENTS, Math.floor(maxSegments)))
          const bytes = align4(cap * STROKE_SEGMENT_BYTES)
          if (vramAllocated + bytes > vramBudgetBytes) {
            return Effect.fail(
              new OutOfVramError({
                label,
                requestedBytes: bytes,
                budgetBytes: vramBudgetBytes,
                allocatedBytes: vramAllocated
              })
            )
          }
          const buffer = device.createBuffer({
            label: `${label}.strokes`,
            size: bytes,
            usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
          })
          const mirror = new Float32Array(cap * STROKE_SEGMENT_FLOATS)
          const id = nextHandleId++
          vramAllocated += bytes
          const record: WebGpuStrokeBuf = {
            handle: {
              id,
              label,
              maxSegments: cap,
              bytes,
              count: () => record.count,
              writeSegments: (segments, offsetSegments = 0) => {
                const startSeg = Math.max(0, Math.min(cap, Math.floor(offsetSegments)))
                if (segments instanceof Float32Array) {
                  const segs = Math.min(
                    Math.floor(segments.length / STROKE_SEGMENT_FLOATS),
                    cap - startSeg
                  )
                  if (segs > 0) {
                    const slice = segments.subarray(0, segs * STROKE_SEGMENT_FLOATS)
                    mirror.set(slice, startSeg * STROKE_SEGMENT_FLOATS)
                    device.queue.writeBuffer(buffer, startSeg * STROKE_SEGMENT_BYTES, slice)
                    record.count = Math.max(record.count, startSeg + segs)
                  }
                  return segs
                }
                const segs = Math.min(segments.length, cap - startSeg)
                for (let i = 0; i < segs; i++) {
                  packStrokeSegment(mirror, startSeg + i, segments[i]!)
                }
                if (segs > 0) {
                  const slice = mirror.subarray(
                    startSeg * STROKE_SEGMENT_FLOATS,
                    (startSeg + segs) * STROKE_SEGMENT_FLOATS
                  )
                  device.queue.writeBuffer(buffer, startSeg * STROKE_SEGMENT_BYTES, slice)
                  record.count = Math.max(record.count, startSeg + segs)
                }
                return segs
              }
            },
            buffer,
            mirror,
            bindGroupsByFormat: new Map(),
            hudBindGroup: null,
            count: 0
          }
          strokeBuffers.set(id, record)
          return Effect.succeed(record.handle)
        }),
        (handle) =>
          Effect.sync(() => {
            const entry = strokeBuffers.get(handle.id)
            if (entry) {
              strokeBuffers.delete(handle.id)
              entry.buffer.destroy()
              releaseVram(handle.bytes)
            }
          })
      )

    const setRenderGraphConfig: GpuBackendService["setRenderGraphConfig"] = (patch) =>
      Effect.gen(function* () {
        const next = resolveRenderGraphConfig(patch, rgConfig)
        yield* syncHdrAndBloomTargets(next)
        rgConfig = next
        return rgConfig
      })

    const resize: NonNullable<GpuBackendService["resize"]> = (nextW, nextH) =>
      Effect.gen(function* () {
        const w = Math.max(1, Math.floor(nextW))
        const h = Math.max(1, Math.floor(nextH))
        if (w === width && h === height) return

        const nextDepthBytes = w * h * 4
        const wantHdr = supportsFullRenderGraph && rgConfig.hdrEnabled
        const wantBloom = supportsFullRenderGraph && isBloomActive(rgConfig)
        const nextHdrBytes = wantHdr ? w * h * 8 : 0
        let nextBloomBytes = 0
        if (wantBloom) {
          for (const m of computeBloomMipChain(w, h, rgConfig.bloom.levels)) {
            nextBloomBytes += m.bytes
          }
        }
        const currentResizable = depthBytes + targets.hdrBytes + targets.bloomBytes + targets.pickBytes
        const baseVram = Math.max(0, vramAllocated - currentResizable)
        const requested = nextDepthBytes + nextHdrBytes + nextBloomBytes
        if (baseVram + requested > vramBudgetBytes) {
          return yield* new OutOfVramError({
            label: "effect-3d.webgpu-resize",
            requestedBytes: requested,
            budgetBytes: vramBudgetBytes,
            allocatedBytes: baseVram
          })
        }

        // Release old size-dependent render targets cleanly before allocating new dimensions
        destroyRenderTargets()
        depthTexture.destroy()
        releaseVram(depthBytes)
        depthBytes = 0

        width = w
        height = h
        canvas.width = w
        canvas.height = h
        ctx.configure({ device, format: swapchainFormat, alphaMode: "opaque" })

        depthBytes = nextDepthBytes
        vramAllocated += nextDepthBytes
        depthTexture = device.createTexture({
          label: "effect-3d.depth",
          size: [w, h],
          format: "depth24plus",
          usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT
        })

        yield* syncHdrAndBloomTargets(rgConfig)
      })

    const ensurePickTarget = (): Effect.Effect<boolean, never> =>
      Effect.sync(() => {
        if (!fullGraph) return false
        if (targets.pickTexture && targets.pickStagingBuffer) return true
        const needed = width * height * 4 + 256
        if (vramAllocated + needed > vramBudgetBytes) return false
        const tex = device.createTexture({
          label: "effect-3d.pick-r32uint",
          size: [width, height],
          format: "r32uint",
          usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.COPY_SRC
        })
        const staging = device.createBuffer({
          label: "effect-3d.pick-staging",
          size: 256,
          usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST
        })
        targets.pickTexture = tex
        targets.pickView = tex.createView()
        targets.pickStagingBuffer = staging
        targets.pickBytes = needed
        vramAllocated += needed
        internalResourceCount += 2
        return true
      })

    const pickEntityAt: GpuBackendService["pickEntityAt"] = (xPx, yPx) =>
      Effect.gen(function* () {
        if (!Number.isFinite(xPx) || !Number.isFinite(yPx)) {
          return yield* new PickingError({
            backend: "webgpu",
            reason: `Non-finite pick coordinates (${xPx}, ${yPx})`
          })
        }
        const ix = Math.floor(xPx)
        const iy = Math.floor(yPx)
        if (ix < 0 || iy < 0 || ix >= width || iy >= height || !lastSnapshot) {
          return {
            entityId: null,
            xPx,
            yPx,
            backend: "webgpu" as const,
            method: fullGraph ? ("gpu-r32uint" as const) : ("cpu-projection" as const)
          }
        }

        const canGpuReadback =
          fullGraph !== null &&
          (yield* ensurePickTarget()) &&
          targets.pickTexture !== null &&
          targets.pickView !== null &&
          targets.pickStagingBuffer !== null &&
          typeof targets.pickStagingBuffer.mapAsync === "function" &&
          typeof targets.pickStagingBuffer.getMappedRange === "function" &&
          typeof targets.pickStagingBuffer.unmap === "function"

        if (canGpuReadback && fullGraph && targets.pickTexture && targets.pickView && targets.pickStagingBuffer) {
          const snap = lastSnapshot
          const encoder = device.createCommandEncoder({ label: "effect-3d.pick-pass" })
          if (typeof encoder.copyTextureToBuffer === "function") {
            pickFrameScratch.set(snap.viewProjMatrix, 0)
            device.queue.writeBuffer(fullGraph.pickFrameUniformBuffer, 0, pickFrameScratch)

            const maxPickCount = Math.floor(pickObjectBytes / PICK_OBJECT_STRIDE_BYTES)
            let objCursor = 0
            const pickDraws: Array<{ readonly geom: WebGpuGeom; readonly first: number; readonly count: number }> = []

            for (let i = 0; i < snap.drawPackets.length && objCursor < maxPickCount; i++) {
              const pkt = snap.drawPackets[i]!
              const geom = geometries.get(pkt.geometryHandleId)
              if (!geom) continue
              const base = objCursor * PICK_OBJECT_STRIDE_FLOATS
              pickObjectF32.set(
                snap.worldMatrices.subarray(pkt.matrixOffset, pkt.matrixOffset + 16),
                base
              )
              pickObjectU32[base + 16] = pkt.entityId + 1
              pickObjectU32[base + 17] = 0
              pickObjectU32[base + 18] = 0
              pickObjectU32[base + 19] = 0
              pickDraws.push({ geom, first: objCursor, count: 1 })
              objCursor += 1
            }

            for (let b = 0; b < snap.instancedBatches.length && objCursor < maxPickCount; b++) {
              const batch = snap.instancedBatches[b]!
              if (!batch.isVisible() || batch.count() <= 0) continue
              const geom = geometries.get(batch.geometryHandleId)
              if (!geom) continue
              const gpuInst =
                batch.gpuBufferHandleId !== undefined
                  ? instanceBuffers.get(batch.gpuBufferHandleId)
                  : undefined
              const src = gpuInst ? gpuInst.mirror : batch.data
              const stride = gpuInst ? gpuInst.handle.strideFloats : batch.strideFloats
              const first = objCursor
              let pushed = 0
              for (let i = 0; i < batch.count() && objCursor < maxPickCount; i++) {
                const o = i * stride
                const base = objCursor * PICK_OBJECT_STRIDE_FLOATS
                pickObjectF32.set(src.subarray(o, o + 16), base)
                const entId = Math.round(src[o + 22]!)
                const flags = Math.round(src[o + 21]!)
                pickObjectU32[base + 16] = entId >= 0 ? entId + 1 : 0
                pickObjectU32[base + 17] = flags >>> 0
                pickObjectU32[base + 18] = 0
                pickObjectU32[base + 19] = 0
                objCursor += 1
                pushed += 1
              }
              if (pushed > 0) {
                pickDraws.push({ geom, first, count: pushed })
              }
            }

            if (objCursor > 0) {
              device.queue.writeBuffer(
                fullGraph.pickObjectStorageBuffer,
                0,
                new Uint8Array(pickObjectBufferRaw, 0, objCursor * PICK_OBJECT_STRIDE_BYTES)
              )
            }

            const pass = encoder.beginRenderPass({
              label: "effect-3d.pick-r32uint-pass",
              colorAttachments: [
                {
                  view: targets.pickView,
                  clearValue: { r: 0, g: 0, b: 0, a: 0 },
                  loadOp: "clear",
                  storeOp: "store"
                }
              ],
              depthStencilAttachment: {
                view: depthTexture.createView(),
                depthClearValue: 1.0,
                depthLoadOp: "clear",
                depthStoreOp: "store"
              }
            })
            pass.setPipeline(fullGraph.pickPipeline)
            pass.setBindGroup(0, fullGraph.pickBindGroup)
            for (const d of pickDraws) {
              pass.setVertexBuffer(0, d.geom.vertexBuffer)
              pass.setIndexBuffer(d.geom.indexBuffer, "uint16")
              pass.drawIndexed(d.geom.handle.indexCount, d.count, 0, 0, d.first)
            }
            dispatchCustomPasses(snap, "pick", "webgpu", width, height, pass, device)
            pass.end()

            encoder.copyTextureToBuffer(
              { texture: targets.pickTexture, origin: { x: ix, y: iy, z: 0 } },
              { buffer: targets.pickStagingBuffer, bytesPerRow: 256, rowsPerImage: 1 },
              [1, 1, 1]
            )
            device.queue.submit([encoder.finish()])

            const rawId = yield* Effect.tryPromise({
              try: async () => {
                const staging = targets.pickStagingBuffer!
                await staging.mapAsync!(GPU_MAP_MODE.READ, 0, 4)
                try {
                  const mapped = new Uint32Array(staging.getMappedRange!(0, 4))
                  return mapped[0] ?? 0
                } finally {
                  staging.unmap!()
                }
              },
              catch: (err) =>
                new PickingError({
                  backend: "webgpu",
                  reason: `GPU pick readback failed: ${String(err)}`
                })
            })

            return {
              entityId: rawId === 0 ? null : rawId - 1,
              xPx,
              yPx,
              backend: "webgpu" as const,
              method: "gpu-r32uint" as const
            }
          }
        }

        // CPU projection fallback when mock/device lacks copyTextureToBuffer or mapAsync
        const cpuInstMap = new Map<number, { readonly data: Float32Array; readonly strideFloats: number }>()
        for (const [id, entry] of instanceBuffers.entries()) {
          cpuInstMap.set(id, { data: entry.mirror, strideFloats: entry.handle.strideFloats })
        }
        const hit = cpuPickEntityAtPixel(width, height, xPx, yPx, lastSnapshot, geometries, cpuInstMap)
        return {
          entityId: hit,
          xPx,
          yPx,
          backend: "webgpu" as const,
          method: "cpu-projection" as const
        }
      })

    const renderFrame: GpuBackendService["renderFrame"] = (snapshot) =>
      Effect.sync(() => {
        const t0 = nowMs()
        lastSnapshot = snapshot

        // Upload shared frame uniforms
        frameScratch.set(snapshot.viewProjMatrix, 0)
        frameScratch[16] = snapshot.lightDirection[0]
        frameScratch[17] = snapshot.lightDirection[1]
        frameScratch[18] = snapshot.lightDirection[2]
        frameScratch[19] = snapshot.ambientIntensity
        frameScratch[20] = snapshot.lightColor[0]
        frameScratch[21] = snapshot.lightColor[1]
        frameScratch[22] = snapshot.lightColor[2]
        frameScratch[23] = snapshot.lightColor[3]
        device.queue.writeBuffer(frameUniformBuffer, 0, frameScratch)

        // Upload standard drawPacket object uniforms
        const drawCount = Math.min(snapshot.drawPackets.length, maxObjects)
        for (let i = 0; i < drawCount; i++) {
          const pkt = snapshot.drawPackets[i]!
          const dst = i * OBJECT_UNIFORM_FLOATS
          objectScratch.set(
            snapshot.worldMatrices.subarray(pkt.matrixOffset, pkt.matrixOffset + 16),
            dst
          )
          objectScratch[dst + 16] = snapshot.tints[pkt.tintOffset + 0]!
          objectScratch[dst + 17] = snapshot.tints[pkt.tintOffset + 1]!
          objectScratch[dst + 18] = snapshot.tints[pkt.tintOffset + 2]!
          objectScratch[dst + 19] = snapshot.tints[pkt.tintOffset + 3]!
        }
        if (drawCount > 0) {
          device.queue.writeBuffer(
            objectStorageBuffer,
            0,
            objectScratch.subarray(0, drawCount * OBJECT_UNIFORM_FLOATS)
          )
        }

        const fg = fullGraph
        const useHdr = fg !== null && rgConfig.hdrEnabled && targets.hdrView !== null
        const pass1Format = useHdr ? "rgba16float" : swapchainFormat
        const swapView = ctx.getCurrentTexture().createView()
        const pass1ColorView = useHdr ? targets.hdrView! : swapView
        const depthView = depthTexture.createView()

        let drawCalls = 0
        let triangles = 0
        let strokeSegments = 0
        let instanceCount = 0
        let hudQuads = 0

        // Pre-stage GridPlane, InstancedBatches, StrokeBatches, and HudDrawLists BEFORE beginRenderPass
        let dynamicInstOffset = 0
        const instancedDraws: Array<{
          readonly geom: WebGpuGeom
          readonly gpuBufEntry: WebGpuInstanceBuf | null
          readonly firstInstance: number
          readonly count: number
        }> = []

        let world3dStrokeCount = 0
        let screen2dStrokeCount = 0
        const gpuStroke3dDraws: Array<{
          readonly entry: WebGpuStrokeBuf
          readonly count: number
        }> = []
        const gpuStroke2dDraws: Array<{
          readonly entry: WebGpuStrokeBuf
          readonly count: number
        }> = []

        if (fg) {
          // 1. GridPlane uniforms
          if (snapshot.gridPlane && snapshot.gridPlane.enabled) {
            const g = snapshot.gridPlane
            gridScratch.fill(0)
            gridScratch.set(snapshot.viewProjMatrix, 0)
            gridScratch[16] = snapshot.cameraEye[0]
            gridScratch[17] = snapshot.cameraEye[1]
            gridScratch[18] = snapshot.cameraEye[2]
            gridScratch[19] = g.yOffset
            gridScratch[20] = g.minorSpacing
            gridScratch[21] = g.minorSpacing * g.majorEvery
            gridScratch[22] = g.fogStart
            gridScratch[23] = g.fogEnd
            gridScratch[24] = g.minorLight
            gridScratch[25] = g.majorLight
            gridScratch[26] = g.extent
            gridScratch[27] = g.faceShade
            gridScratch[28] = g.color[0]
            gridScratch[29] = g.color[1]
            gridScratch[30] = g.color[2]
            gridScratch[31] = g.color[3]
            const eyeDist = Math.hypot(
              snapshot.cameraEye[0] - snapshot.cameraTarget[0],
              snapshot.cameraEye[1] - snapshot.cameraTarget[1],
              snapshot.cameraEye[2] - snapshot.cameraTarget[2]
            )
            const fogReach = Math.max(0, eyeDist - 6.0)
            const ringCount = Math.min(8, g.pulseRings.length)
            gridScratch[32] = ringCount
            gridScratch[33] = fogReach
            for (let r = 0; r < ringCount; r++) {
              const ring = g.pulseRings[r]!
              const ro = 36 + r * 4
              gridScratch[ro + 0] = ring.x
              gridScratch[ro + 1] = ring.z
              gridScratch[ro + 2] = ring.radius
              gridScratch[ro + 3] = ring.alpha
            }
            device.queue.writeBuffer(fg.gridUniformBuffer, 0, gridScratch)
          }

          // 2. InstancedBatches staging
          for (let b = 0; b < snapshot.instancedBatches.length; b++) {
            const batch = snapshot.instancedBatches[b]!
            if (!batch.isVisible() || batch.count() <= 0) continue
            const geom = geometries.get(batch.geometryHandleId)
            if (!geom) continue
            if (batch.gpuBufferHandleId !== undefined) {
              const gpuBuf = instanceBuffers.get(batch.gpuBufferHandleId)
              if (gpuBuf) {
                const dirty = batch.consumeDirty()
                if (dirty && dirty.floatCount > 0) {
                  gpuBuf.handle.writeRange(
                    batch.data.subarray(dirty.offsetFloats, dirty.offsetFloats + dirty.floatCount),
                    dirty.offsetFloats
                  )
                }
                instancedDraws.push({
                  geom,
                  gpuBufEntry: gpuBuf,
                  firstInstance: 0,
                  count: Math.min(batch.count(), gpuBuf.handle.capacity)
                })
                instanceCount += Math.min(batch.count(), gpuBuf.handle.capacity)
                continue
              }
            }
            const remaining = fg.dynamicInstancedCapacity - dynamicInstOffset
            const count = Math.min(batch.count(), remaining)
            if (count <= 0) continue
            dynamicInstancedScratch.set(
              batch.data.subarray(0, count * INSTANCE_STRIDE_FLOATS),
              dynamicInstOffset * INSTANCE_STRIDE_FLOATS
            )
            instancedDraws.push({
              geom,
              gpuBufEntry: null,
              firstInstance: dynamicInstOffset,
              count
            })
            dynamicInstOffset += count
            instanceCount += count
          }
          if (dynamicInstOffset > 0) {
            device.queue.writeBuffer(
              fg.dynamicInstancedBuffer,
              0,
              dynamicInstancedScratch.subarray(0, dynamicInstOffset * INSTANCE_STRIDE_FLOATS)
            )
          }

          // 3. StrokeBatches (3D first, then 2D HUD strokes in same storage buffer via firstInstance!)
          let modelSlot = 1
          const packBatchIntoDynamicStrokes = (
            src: Float32Array,
            segCount: number,
            modelIdx: number
          ): number => {
            const offsetSegs = world3dStrokeCount + screen2dStrokeCount
            const avail = fg.dynamicStrokeCapacity - offsetSegs
            const take = Math.min(segCount, avail)
            if (take <= 0) return 0
            const dstFloat = offsetSegs * STROKE_SEGMENT_FLOATS
            dynamicStrokeScratch.set(src.subarray(0, take * STROKE_SEGMENT_FLOATS), dstFloat)
            if (modelIdx !== 0) {
              for (let s = 0; s < take; s++) {
                dynamicStrokeScratch[dstFloat + s * STROKE_SEGMENT_FLOATS + 19] = modelIdx
              }
            }
            return take
          }

          for (let b = 0; b < snapshot.strokeBatches.length; b++) {
            const batch = snapshot.strokeBatches[b]!
            if (!batch.isVisible() || batch.space !== "world3d") continue
            if (batch.gpuBufferHandleId !== undefined) {
              const gpuBuf = strokeBuffers.get(batch.gpuBufferHandleId)
              if (gpuBuf && gpuBuf.count > 0) {
                gpuStroke3dDraws.push({ entry: gpuBuf, count: gpuBuf.count })
                strokeSegments += gpuBuf.count
                continue
              }
            }
            const sc = batch.count()
            if (sc <= 0) continue
            let mIdx = 0
            if (batch.entityId !== undefined && modelSlot < MAX_STROKE_MODELS) {
              mIdx = modelSlot++
              strokeModelsScratch.set(
                snapshot.worldMatrices.subarray(batch.entityId * 16, batch.entityId * 16 + 16),
                mIdx * 16
              )
            } else if (batch.modelMatrix !== undefined && modelSlot < MAX_STROKE_MODELS) {
              mIdx = modelSlot++
              strokeModelsScratch.set(batch.modelMatrix.subarray(0, 16), mIdx * 16)
            }
            const added = packBatchIntoDynamicStrokes(batch.data, sc, mIdx)
            world3dStrokeCount += added
            strokeSegments += added
          }

          // Pack screen2d strokes (from HudDrawLists + screen2d StrokeBatches) right after world3d strokes
          for (let l = 0; l < snapshot.hudDrawLists.length; l++) {
            const list = snapshot.hudDrawLists[l]!
            if (!list.isVisible()) continue
            const sc = list.strokeCount()
            if (sc > 0) {
              const added = packBatchIntoDynamicStrokes(list.strokeWriter.data, sc, 0)
              screen2dStrokeCount += added
              strokeSegments += added
            }
          }
          for (let b = 0; b < snapshot.strokeBatches.length; b++) {
            const batch = snapshot.strokeBatches[b]!
            if (!batch.isVisible() || batch.space !== "screen2d") continue
            if (batch.gpuBufferHandleId !== undefined) {
              const gpuBuf = strokeBuffers.get(batch.gpuBufferHandleId)
              if (gpuBuf && gpuBuf.count > 0) {
                gpuStroke2dDraws.push({ entry: gpuBuf, count: gpuBuf.count })
                strokeSegments += gpuBuf.count
                continue
              }
            }
            const sc = batch.count()
            if (sc > 0) {
              const added = packBatchIntoDynamicStrokes(batch.data, sc, 0)
              screen2dStrokeCount += added
              strokeSegments += added
            }
          }

          const totalDynamicStrokes = world3dStrokeCount + screen2dStrokeCount
          if (totalDynamicStrokes > 0 || gpuStroke3dDraws.length > 0 || gpuStroke2dDraws.length > 0) {
            strokeUniformScratch.set(snapshot.viewProjMatrix, 0)
            strokeUniformScratch.set(identityMat4, 16)
            strokeUniformScratch[32] = width
            strokeUniformScratch[33] = height
            strokeUniformScratch[34] = rgConfig.dpr
            strokeUniformScratch[35] = snapshot.elapsed
            device.queue.writeBuffer(fg.strokeUniformBuffer, 0, strokeUniformScratch)
            device.queue.writeBuffer(
              fg.strokeModelsBuffer,
              0,
              strokeModelsScratch.subarray(0, modelSlot * 16)
            )
            if (totalDynamicStrokes > 0) {
              device.queue.writeBuffer(
                fg.dynamicStrokeBuffer,
                0,
                dynamicStrokeScratch.subarray(0, totalDynamicStrokes * STROKE_SEGMENT_FLOATS)
              )
            }
          }

          // 4. HUD Quads staging
          for (let l = 0; l < snapshot.hudDrawLists.length; l++) {
            const list = snapshot.hudDrawLists[l]!
            if (!list.isVisible()) continue
            const qc = list.quadCount()
            if (qc <= 0) continue
            const avail = fg.dynamicHudQuadCapacity - hudQuads
            const take = Math.min(qc, avail)
            if (take <= 0) break
            dynamicHudQuadScratch.set(
              list.quadData.subarray(0, take * HUD_QUAD_FLOATS),
              hudQuads * HUD_QUAD_FLOATS
            )
            hudQuads += take
          }
          if (hudQuads > 0) {
            hudUniformScratch[0] = width
            hudUniformScratch[1] = height
            hudUniformScratch[2] = rgConfig.dpr
            hudUniformScratch[3] = snapshot.elapsed
            device.queue.writeBuffer(fg.hudUniformBuffer, 0, hudUniformScratch)
            device.queue.writeBuffer(
              fg.dynamicHudQuadBuffer,
              0,
              dynamicHudQuadScratch.subarray(0, hudQuads * HUD_QUAD_FLOATS)
            )
          }
        }

        const encoder = device.createCommandEncoder({ label: `effect-3d.frame.${snapshot.frame}` })

        // ---- PASS 1: GridAndOpaquePass ----
        const pass1 = encoder.beginRenderPass({
          label: "effect-3d.pass1.grid-and-opaque",
          colorAttachments: [
            {
              view: pass1ColorView,
              clearValue: {
                r: snapshot.clearColor[0],
                g: snapshot.clearColor[1],
                b: snapshot.clearColor[2],
                a: snapshot.clearColor[3]
              },
              loadOp: "clear",
              storeOp: "store"
            }
          ],
          depthStencilAttachment: {
            view: depthView,
            depthClearValue: 1.0,
            depthLoadOp: "clear",
            depthStoreOp: "store"
          }
        })

        if (fg && snapshot.gridPlane && snapshot.gridPlane.enabled && typeof pass1.draw === "function") {
          const gridPipe = getGridPipeline(fg, pass1Format)
          pass1.setPipeline(gridPipe.pipeline)
          pass1.setBindGroup(0, gridPipe.bindGroup)
          pass1.draw(6, 1, 0, 0)
          drawCalls += 1
          triangles += 2
        }

        const fallbackDefault = getDefaultPipelineForFormat(pass1Format)
        for (let i = 0; i < drawCount; i++) {
          const pkt = snapshot.drawPackets[i]!
          const geom = geometries.get(pkt.geometryHandleId)
          if (!geom) continue
          const sh = shaders.get(pkt.shaderHandleId)
          let pipeEntry = fallbackDefault
          if (sh) {
            const cached = sh.pipelinesByFormat.get(pass1Format)
            if (cached) {
              pipeEntry = cached
            } else {
              const built = Effect.runSync(
                buildMeshPipelineForFormat(sh.handle.label, sh.module, pass1Format).pipe(
                  Effect.orElseSucceed(() => fallbackDefault)
                )
              )
              sh.pipelinesByFormat.set(pass1Format, built)
              pipeEntry = built
            }
          }
          pass1.setPipeline(pipeEntry.pipeline)
          pass1.setBindGroup(0, pipeEntry.bindGroup)
          pass1.setVertexBuffer(0, geom.vertexBuffer)
          pass1.setIndexBuffer(geom.indexBuffer, "uint16")
          pass1.drawIndexed(geom.handle.indexCount, 1, 0, 0, i)
          drawCalls += 1
          triangles += Math.floor(geom.handle.indexCount / 3)
        }

        if (fg && instancedDraws.length > 0) {
          const instPipeline = getInstancedPipeline(fg, pass1Format)
          pass1.setPipeline(instPipeline)
          for (let i = 0; i < instancedDraws.length; i++) {
            const d = instancedDraws[i]!
            let bg: WebGpuBindGroupLike
            if (d.gpuBufEntry !== null) {
              const cached = d.gpuBufEntry.bindGroupsByFormat.get(pass1Format)
              if (cached) {
                bg = cached
              } else {
                bg = device.createBindGroup({
                  label: `${d.gpuBufEntry.handle.label}.inst.bg.${pass1Format}`,
                  layout: instPipeline.getBindGroupLayout(0),
                  entries: [
                    { binding: 0, resource: { buffer: frameUniformBuffer } },
                    { binding: 1, resource: { buffer: d.gpuBufEntry.buffer } }
                  ]
                })
                d.gpuBufEntry.bindGroupsByFormat.set(pass1Format, bg)
              }
            } else {
              const cached = fg.dynamicInstancedBindGroups.get(pass1Format)
              if (cached) {
                bg = cached
              } else {
                bg = device.createBindGroup({
                  label: `effect-3d.instanced.dynamic.bg.${pass1Format}`,
                  layout: instPipeline.getBindGroupLayout(0),
                  entries: [
                    { binding: 0, resource: { buffer: frameUniformBuffer } },
                    { binding: 1, resource: { buffer: fg.dynamicInstancedBuffer } }
                  ]
                })
                fg.dynamicInstancedBindGroups.set(pass1Format, bg)
              }
            }
            pass1.setBindGroup(0, bg)
            pass1.setVertexBuffer(0, d.geom.vertexBuffer)
            pass1.setIndexBuffer(d.geom.indexBuffer, "uint16")
            pass1.drawIndexed(d.geom.handle.indexCount, d.count, 0, 0, d.firstInstance)
            drawCalls += 1
            triangles += Math.floor(d.geom.handle.indexCount / 3) * d.count
          }
        }

        dispatchCustomPasses(snapshot, "opaque", "webgpu", width, height, pass1, device)
        pass1.end()

        // ---- PASS 2: StrokeAndGlowPass (additive HDR, shared depth read-only) ----
        const has3dStrokes =
          fg !== null && (world3dStrokeCount > 0 || gpuStroke3dDraws.length > 0)
        const hasStrokeCustom = snapshot.customPasses.some((p) => p.stage === "stroke")
        if (fg && (has3dStrokes || hasStrokeCustom)) {
          const pass2 = encoder.beginRenderPass({
            label: "effect-3d.pass2.stroke-and-glow",
            colorAttachments: [
              {
                view: pass1ColorView,
                loadOp: "load",
                storeOp: "store"
              }
            ],
            depthStencilAttachment: {
              view: depthView,
              depthLoadOp: "load",
              depthStoreOp: "store"
            }
          })
          if (typeof pass2.draw === "function") {
            const strokePipe = getStroke3dPipeline(fg, pass1Format)
            pass2.setPipeline(strokePipe)
            if (world3dStrokeCount > 0) {
              let bg = fg.dynamicStroke3dBindGroups.get(pass1Format)
              if (!bg) {
                bg = device.createBindGroup({
                  label: `effect-3d.stroke3d.dynamic.bg.${pass1Format}`,
                  layout: strokePipe.getBindGroupLayout(0),
                  entries: [
                    { binding: 0, resource: { buffer: fg.strokeUniformBuffer } },
                    { binding: 1, resource: { buffer: fg.strokeModelsBuffer } },
                    { binding: 2, resource: { buffer: fg.dynamicStrokeBuffer } }
                  ]
                })
                fg.dynamicStroke3dBindGroups.set(pass1Format, bg)
              }
              pass2.setBindGroup(0, bg)
              pass2.draw(6, world3dStrokeCount, 0, 0)
              drawCalls += 1
              triangles += world3dStrokeCount * 2
            }
            for (const gDraw of gpuStroke3dDraws) {
              let bg = gDraw.entry.bindGroupsByFormat.get(pass1Format)
              if (!bg) {
                bg = device.createBindGroup({
                  label: `${gDraw.entry.handle.label}.stroke3d.bg.${pass1Format}`,
                  layout: strokePipe.getBindGroupLayout(0),
                  entries: [
                    { binding: 0, resource: { buffer: fg.strokeUniformBuffer } },
                    { binding: 1, resource: { buffer: fg.strokeModelsBuffer } },
                    { binding: 2, resource: { buffer: gDraw.entry.buffer } }
                  ]
                })
                gDraw.entry.bindGroupsByFormat.set(pass1Format, bg)
              }
              pass2.setBindGroup(0, bg)
              pass2.draw(6, gDraw.count, 0, 0)
              drawCalls += 1
              triangles += gDraw.count * 2
            }
          }
          dispatchCustomPasses(snapshot, "stroke", "webgpu", width, height, pass2, device)
          pass2.end()
        }

        if (fg && useHdr) {
          ensurePostBindGroups(fg)
        }

        // ---- PASS 3: Optional 4-level Kawase BloomPass ----
        const bloomOn =
          useHdr &&
          isBloomActive(rgConfig) &&
          targets.bloomMips.length > 0 &&
          fg !== null &&
          fg.bloomExtractBindGroup !== null
        if (fg && bloomOn) {
          const mips = targets.bloomMips
          // 3a: Quadratic-knee bright extract from full-res HDR -> mip[0]
          bloomExtractScratch[0] = rgConfig.bloom.threshold
          bloomExtractScratch[1] = rgConfig.bloom.knee
          bloomExtractScratch[2] = 1 / width
          bloomExtractScratch[3] = 1 / height
          bloomExtractScratch[4] = 16.0
          device.queue.writeBuffer(fg.bloomExtractUniformBuffer, 0, bloomExtractScratch)

          const extractPass = encoder.beginRenderPass({
            label: "effect-3d.pass3.bloom-extract",
            colorAttachments: [
              {
                view: mips[0]!.view,
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: "clear",
                storeOp: "store"
              }
            ]
          })
          if (typeof extractPass.draw === "function") {
            extractPass.setPipeline(fg.bloomExtractPipeline)
            extractPass.setBindGroup(0, fg.bloomExtractBindGroup!)
            extractPass.draw(3, 1, 0, 0)
            drawCalls += 1
            triangles += 1
          }
          extractPass.end()

          // 3b: Kawase Downsample pyramid mip[i-1] -> mip[i]
          let uIdx = 0
          for (let i = 1; i < mips.length && uIdx < fg.bloomBlurUniformBuffers.length; i++) {
            const srcMip = mips[i - 1]!
            const dstMip = mips[i]!
            const bg = fg.bloomDownBindGroups[i - 1]
            const uBuf = fg.bloomBlurUniformBuffers[uIdx++]!
            if (!bg) continue
            bloomBlurScratch[0] = 1 / srcMip.spec.width
            bloomBlurScratch[1] = 1 / srcMip.spec.height
            bloomBlurScratch[2] = 1.0
            bloomBlurScratch[3] = 0.0
            device.queue.writeBuffer(uBuf, 0, bloomBlurScratch)

            const downPass = encoder.beginRenderPass({
              label: `effect-3d.pass3.bloom-down.${i}`,
              colorAttachments: [
                {
                  view: dstMip.view,
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: "clear",
                  storeOp: "store"
                }
              ]
            })
            if (typeof downPass.draw === "function") {
              downPass.setPipeline(fg.bloomDownPipeline)
              downPass.setBindGroup(0, bg)
              downPass.draw(3, 1, 0, 0)
              drawCalls += 1
              triangles += 1
            }
            downPass.end()
          }

          // 3c: Kawase Tent Upsample pyramid mip[i] -> additive load mip[i-1]
          let upIdx = 0
          for (let i = mips.length - 1; i >= 1 && uIdx < fg.bloomBlurUniformBuffers.length; i--) {
            const srcMip = mips[i]!
            const dstMip = mips[i - 1]!
            const bg = fg.bloomUpBindGroups[upIdx++]
            const uBuf = fg.bloomBlurUniformBuffers[uIdx++]!
            if (!bg) continue
            bloomBlurScratch[0] = 1 / srcMip.spec.width
            bloomBlurScratch[1] = 1 / srcMip.spec.height
            bloomBlurScratch[2] = 1.0
            bloomBlurScratch[3] = 1.0
            device.queue.writeBuffer(uBuf, 0, bloomBlurScratch)

            const upPass = encoder.beginRenderPass({
              label: `effect-3d.pass3.bloom-up.${i}`,
              colorAttachments: [
                {
                  view: dstMip.view,
                  loadOp: "load",
                  storeOp: "store"
                }
              ]
            })
            if (typeof upPass.draw === "function") {
              upPass.setPipeline(fg.bloomUpPipeline)
              upPass.setBindGroup(0, bg)
              upPass.draw(3, 1, 0, 0)
              drawCalls += 1
              triangles += 1
            }
            upPass.end()
          }
        }

        // ---- PASS 4: TonemapCompositePass (HDR + Bloom -> Swapchain) ----
        if (fg && useHdr) {
          tonemapScratch[0] = rgConfig.exposure
          tonemapScratch[1] = rgConfig.blackLift
          tonemapScratch[2] = bloomOn ? rgConfig.bloom.mix : 0.0
          tonemapScratch[3] = rgConfig.vignetteStrength
          tonemapScratch[4] = rgConfig.reducedMotion ? 0.0 : rgConfig.grainStrength
          tonemapScratch[5] = snapshot.elapsed
          tonemapScratch[6] = width
          tonemapScratch[7] = height
          device.queue.writeBuffer(fg.tonemapUniformBuffer, 0, tonemapScratch)

          const tonemapBg = bloomOn ? fg.tonemapBindGroupBloom : fg.tonemapBindGroupNoBloom
          const pass4 = encoder.beginRenderPass({
            label: "effect-3d.pass4.tonemap-composite",
            colorAttachments: [
              {
                view: swapView,
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: "clear",
                storeOp: "store"
              }
            ]
          })
          if (typeof pass4.draw === "function" && tonemapBg) {
            pass4.setPipeline(fg.tonemapPipeline)
            pass4.setBindGroup(0, tonemapBg)
            pass4.draw(3, 1, 0, 0)
            drawCalls += 1
            triangles += 1
          }
          pass4.end()
        }

        // ---- PASS 5: HudOverlayPass (Straight-Alpha post-tonemap 2D HUD Quads & Strokes) ----
        const hasHudPassWork =
          fg !== null &&
          (hudQuads > 0 ||
            screen2dStrokeCount > 0 ||
            gpuStroke2dDraws.length > 0 ||
            snapshot.customPasses.some((p) => p.stage === "hud"))
        if (fg && hasHudPassWork) {
          const pass5 = encoder.beginRenderPass({
            label: "effect-3d.pass5.hud-overlay",
            colorAttachments: [
              {
                view: swapView,
                loadOp: "load",
                storeOp: "store"
              }
            ]
          })
          if (typeof pass5.draw === "function") {
            if (hudQuads > 0) {
              pass5.setPipeline(fg.hudQuadPipeline)
              pass5.setBindGroup(0, fg.hudQuadBindGroup)
              pass5.draw(6, hudQuads, 0, 0)
              drawCalls += 1
              triangles += hudQuads * 2
            }
            if (screen2dStrokeCount > 0) {
              pass5.setPipeline(fg.hudStrokePipeline)
              pass5.setBindGroup(0, fg.dynamicHudStrokeBindGroup)
              pass5.draw(6, screen2dStrokeCount, 0, world3dStrokeCount)
              drawCalls += 1
              triangles += screen2dStrokeCount * 2
            }
            for (const gDraw of gpuStroke2dDraws) {
              if (!gDraw.entry.hudBindGroup) {
                gDraw.entry.hudBindGroup = device.createBindGroup({
                  label: `${gDraw.entry.handle.label}.hud-stroke.bg`,
                  layout: fg.hudStrokePipeline.getBindGroupLayout(0),
                  entries: [
                    { binding: 0, resource: { buffer: fg.strokeUniformBuffer } },
                    { binding: 1, resource: { buffer: fg.strokeModelsBuffer } },
                    { binding: 2, resource: { buffer: gDraw.entry.buffer } }
                  ]
                })
              }
              pass5.setPipeline(fg.hudStrokePipeline)
              pass5.setBindGroup(0, gDraw.entry.hudBindGroup)
              pass5.draw(6, gDraw.count, 0, 0)
              drawCalls += 1
              triangles += gDraw.count * 2
            }
          }
          dispatchCustomPasses(snapshot, "hud", "webgpu", width, height, pass5, device)
          pass5.end()
        }

        device.queue.submit([encoder.finish()])

        const cpuEncodeMs = Math.max(0, nowMs() - t0)
        lastTimings = {
          frame: snapshot.frame,
          cpuEncodeMs,
          gpuPassMs: 0,
          drawCalls,
          triangles,
          strokeSegments,
          instanceCount,
          hudQuads,
          bloomActive: bloomOn,
          vramAllocatedBytes: vramAllocated,
          vramBudgetBytes
        }

        return {
          backend: "webgpu" as const,
          frame: snapshot.frame,
          width,
          height,
          drawCalls,
          triangles,
          strokeSegments,
          instanceCount,
          hudQuads
        }
      })

    return GpuBackend.of({
      kind: "webgpu",
      get width() {
        return width
      },
      get height() {
        return height
      },
      vramBudgetBytes,
      vramAllocatedBytes: () => vramAllocated,
      liveResourceCount: () =>
        internalResourceCount +
        geometries.size +
        shaders.size +
        instanceBuffers.size +
        strokeBuffers.size,
      uploadGeometry,
      compileShader,
      createInstanceBuffer,
      createStrokeBuffer,
      setRenderGraphConfig,
      resize,
      getRenderGraphConfig: () => rgConfig,
      getFrameTimings: () => lastTimings,
      pickEntityAt,
      renderFrame,
      readbackRgba: () =>
        Effect.fail(
          new GpuUnavailableError({
            backend: "webgpu",
            reason: "Use an offscreen staging buffer for WebGPU canvas readback"
          })
        )
    })
  })

export const BrowserWebGpuLayer = (
  canvas: BrowserCanvasLike,
  options?: BrowserWebGpuOptions
): Layer.Layer<GpuBackend, GpuUnavailableError | OutOfVramError | PipelineCompileError> =>
  Layer.effect(GpuBackend, createWebGpuServiceScoped(canvas, options))

// ---- 3. Browser Canvas Layer (WebGPU-first with automatic Canvas2D 3D fallback) ----

interface Canvas2dContextLike {
  readonly createImageData: (w: number, h: number) => { readonly data: Uint8ClampedArray }
  readonly putImageData: (
    imageData: { readonly data: Uint8ClampedArray },
    x: number,
    y: number
  ) => void
}

const createCanvas2dFallbackService = (
  canvas: BrowserCanvasLike,
  config?: GpuBackendConfig
): Effect.Effect<GpuBackendService, GpuUnavailableError> =>
  Effect.suspend(() => {
    const ctx = canvas.getContext("2d") as Canvas2dContextLike | null
    if (!ctx) {
      return Effect.fail(
        new GpuUnavailableError({
          backend: "canvas2d",
          reason: "canvas.getContext('2d') returned null"
        })
      )
    }
    const width = Math.max(1, Math.floor(config?.width ?? (canvas.width || 640)))
    const height = Math.max(1, Math.floor(config?.height ?? (canvas.height || 480)))
    canvas.width = width
    canvas.height = height
    let imageData = ctx.createImageData(width, height)

    return Effect.succeed(
      createCpuRasterGpuService(
        "canvas2d",
        width,
        height,
        imageData.data,
        config,
        () => {
          ctx.putImageData(imageData, 0, 0)
        },
        (nextW, nextH) => {
          canvas.width = nextW
          canvas.height = nextH
          imageData = ctx.createImageData(nextW, nextH)
          return imageData.data
        }
      )
    )
  })

export const BrowserCanvasLayer = (
  canvas: BrowserCanvasLike,
  options?: BrowserWebGpuOptions
): Layer.Layer<GpuBackend, GpuUnavailableError | OutOfVramError | PipelineCompileError> =>
  Layer.effect(
    GpuBackend,
    createWebGpuServiceScoped(canvas, options).pipe(
      Effect.catchTag("GpuUnavailableError", () => createCanvas2dFallbackService(canvas, options))
    )
  )

// ---- 4. Native `wgpu-native` / Dawn FFI Binding Seam ----

export interface NativeWgpuBinding {
  readonly width: number
  readonly height: number
  readonly createBuffer: (label: string, bytes: Uint8Array) => number
  readonly destroyBuffer: (nativeHandle: number) => void
  readonly writeBuffer?: (nativeHandle: number, offsetBytes: number, bytes: Uint8Array) => void
  readonly createShaderModule: (label: string, wgsl: string) => number
  readonly destroyShaderModule: (nativeHandle: number) => void
  readonly setRenderGraphConfig?: (config: RenderGraphConfig) => void
  readonly pickEntityAt?: (xPx: number, yPx: number) => EntityId | null
  readonly submitFrame: (snapshot: SceneSnapshot) => {
    readonly drawCalls: number
    readonly triangles: number
    readonly strokeSegments?: number | undefined
    readonly instanceCount?: number | undefined
    readonly hudQuads?: number | undefined
    readonly gpuPassMs?: number | undefined
  }
  readonly readbackRgba?: () => Uint8ClampedArray
  readonly shutdown?: () => void
}

export const NativeWgpuFfiLayer = (
  binding: NativeWgpuBinding,
  config?: {
    readonly vramBudgetBytes?: number | undefined
    readonly renderGraph?: RenderGraphConfigPatch | undefined
  }
): Layer.Layer<GpuBackend> =>
  Layer.effect(
    GpuBackend,
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          binding.shutdown?.()
        })
      )
      const vramBudgetBytes = config?.vramBudgetBytes ?? 512 * 1024 * 1024
      let rgConfig = resolveRenderGraphConfig(config?.renderGraph)
      let vramAllocated = 0
      const liveGeoms = new Map<
        number,
        { readonly vb: number; readonly ib: number; readonly bytes: number; readonly data: GeometryData }
      >()
      const liveShaders = new Map<number, number>()
      const liveInstanceBufs = new Map<
        number,
        { readonly native: number; readonly bytes: number; readonly data: Float32Array; readonly strideFloats: number }
      >()
      const liveStrokeBufs = new Map<
        number,
        { readonly native: number; readonly bytes: number; readonly data: Float32Array; count: number }
      >()
      let nextId = 1
      let lastSnapshot: SceneSnapshot | null = null
      let lastTimings: FrameTimings = createEmptyTimings(vramBudgetBytes, isBloomActive(rgConfig))

      return GpuBackend.of({
        kind: "native-wgpu",
        width: binding.width,
        height: binding.height,
        vramBudgetBytes,
        vramAllocatedBytes: () => vramAllocated,
        liveResourceCount: () =>
          liveGeoms.size + liveShaders.size + liveInstanceBufs.size + liveStrokeBufs.size,
        uploadGeometry: (data) =>
          Effect.acquireRelease(
            Effect.suspend(() => {
              const bytes = data.vertices.byteLength + data.indices.byteLength
              if (vramAllocated + bytes > vramBudgetBytes) {
                return Effect.fail(
                  new OutOfVramError({
                    label: data.label,
                    requestedBytes: bytes,
                    budgetBytes: vramBudgetBytes,
                    allocatedBytes: vramAllocated
                  })
                )
              }
              const vb = binding.createBuffer(
                `${data.label}.vb`,
                new Uint8Array(
                  data.vertices.buffer,
                  data.vertices.byteOffset,
                  data.vertices.byteLength
                )
              )
              const ib = binding.createBuffer(
                `${data.label}.ib`,
                new Uint8Array(
                  data.indices.buffer,
                  data.indices.byteOffset,
                  data.indices.byteLength
                )
              )
              const id = nextId++
              vramAllocated += bytes
              liveGeoms.set(id, { vb, ib, bytes, data })
              return Effect.succeed({
                id,
                label: data.label,
                vertexCount: Math.floor(data.vertices.length / VERTEX_FLOATS),
                indexCount: data.indices.length,
                bytes
              })
            }),
            (handle) =>
              Effect.sync(() => {
                const entry = liveGeoms.get(handle.id)
                if (entry) {
                  liveGeoms.delete(handle.id)
                  binding.destroyBuffer(entry.vb)
                  binding.destroyBuffer(entry.ib)
                  vramAllocated = Math.max(0, vramAllocated - entry.bytes)
                }
              })
          ),
        compileShader: (label, wgsl) =>
          Effect.acquireRelease(
            Effect.suspend(() => {
              const diagnostics = validateWgslSource(label, wgsl)
              if (diagnostics.length > 0) {
                return Effect.fail(new ShaderCompileError({ label, diagnostics }))
              }
              const nativeHandle = binding.createShaderModule(label, wgsl)
              const id = nextId++
              liveShaders.set(id, nativeHandle)
              return Effect.succeed({ id, label, wgsl })
            }),
            (handle) =>
              Effect.sync(() => {
                const nativeHandle = liveShaders.get(handle.id)
                if (nativeHandle !== undefined) {
                  liveShaders.delete(handle.id)
                  binding.destroyShaderModule(nativeHandle)
                }
              })
          ),
        createInstanceBuffer: (label, capacity, strideFloats = INSTANCE_STRIDE_FLOATS) =>
          Effect.acquireRelease(
            Effect.suspend(() => {
              const cap = Math.max(1, Math.floor(capacity))
              const stride = Math.max(INSTANCE_STRIDE_FLOATS, Math.floor(strideFloats))
              const bytes = align4(cap * stride * 4)
              if (vramAllocated + bytes > vramBudgetBytes) {
                return Effect.fail(
                  new OutOfVramError({
                    label,
                    requestedBytes: bytes,
                    budgetBytes: vramBudgetBytes,
                    allocatedBytes: vramAllocated
                  })
                )
              }
              const data = new Float32Array(cap * stride)
              const native = binding.createBuffer(
                `${label}.instances`,
                new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
              )
              const id = nextId++
              vramAllocated += bytes
              liveInstanceBufs.set(id, { native, bytes, data, strideFloats: stride })
              return Effect.succeed<InstanceBufferHandle>({
                id,
                label,
                capacity: cap,
                strideFloats: stride,
                bytes,
                writeRange: (src, offsetFloats = 0) => {
                  const start = Math.max(0, Math.min(data.length, Math.floor(offsetFloats)))
                  const len = Math.min(src.length, data.length - start)
                  if (len <= 0) return
                  const slice = src.subarray(0, len)
                  data.set(slice, start)
                  binding.writeBuffer?.(
                    native,
                    start * 4,
                    new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength)
                  )
                }
              })
            }),
            (handle) =>
              Effect.sync(() => {
                const entry = liveInstanceBufs.get(handle.id)
                if (entry) {
                  liveInstanceBufs.delete(handle.id)
                  binding.destroyBuffer(entry.native)
                  vramAllocated = Math.max(0, vramAllocated - entry.bytes)
                }
              })
          ),
        createStrokeBuffer: (label, maxSegments) =>
          Effect.acquireRelease(
            Effect.suspend(() => {
              const cap = Math.max(1, Math.min(MAX_STROKE_SEGMENTS, Math.floor(maxSegments)))
              const bytes = align4(cap * STROKE_SEGMENT_BYTES)
              if (vramAllocated + bytes > vramBudgetBytes) {
                return Effect.fail(
                  new OutOfVramError({
                    label,
                    requestedBytes: bytes,
                    budgetBytes: vramBudgetBytes,
                    allocatedBytes: vramAllocated
                  })
                )
              }
              const data = new Float32Array(cap * STROKE_SEGMENT_FLOATS)
              const native = binding.createBuffer(
                `${label}.strokes`,
                new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
              )
              const id = nextId++
              vramAllocated += bytes
              const record = { native, bytes, data, count: 0 }
              liveStrokeBufs.set(id, record)
              return Effect.succeed<StrokeBufferHandle>({
                id,
                label,
                maxSegments: cap,
                bytes,
                count: () => record.count,
                writeSegments: (segments, offsetSegments = 0) => {
                  const startSeg = Math.max(0, Math.min(cap, Math.floor(offsetSegments)))
                  if (segments instanceof Float32Array) {
                    const segs = Math.min(
                      Math.floor(segments.length / STROKE_SEGMENT_FLOATS),
                      cap - startSeg
                    )
                    if (segs > 0) {
                      const slice = segments.subarray(0, segs * STROKE_SEGMENT_FLOATS)
                      data.set(slice, startSeg * STROKE_SEGMENT_FLOATS)
                      binding.writeBuffer?.(
                        native,
                        startSeg * STROKE_SEGMENT_BYTES,
                        new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength)
                      )
                      record.count = Math.max(record.count, startSeg + segs)
                    }
                    return segs
                  }
                  const segs = Math.min(segments.length, cap - startSeg)
                  for (let i = 0; i < segs; i++) {
                    packStrokeSegment(data, startSeg + i, segments[i]!)
                  }
                  if (segs > 0) {
                    const slice = data.subarray(
                      startSeg * STROKE_SEGMENT_FLOATS,
                      (startSeg + segs) * STROKE_SEGMENT_FLOATS
                    )
                    binding.writeBuffer?.(
                      native,
                      startSeg * STROKE_SEGMENT_BYTES,
                      new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength)
                    )
                    record.count = Math.max(record.count, startSeg + segs)
                  }
                  return segs
                }
              })
            }),
            (handle) =>
              Effect.sync(() => {
                const entry = liveStrokeBufs.get(handle.id)
                if (entry) {
                  liveStrokeBufs.delete(handle.id)
                  binding.destroyBuffer(entry.native)
                  vramAllocated = Math.max(0, vramAllocated - entry.bytes)
                }
              })
          ),
        setRenderGraphConfig: (patch) =>
          Effect.sync(() => {
            rgConfig = resolveRenderGraphConfig(patch, rgConfig)
            binding.setRenderGraphConfig?.(rgConfig)
            return rgConfig
          }),
        getRenderGraphConfig: () => rgConfig,
        getFrameTimings: () => lastTimings,
        pickEntityAt: (xPx, yPx) =>
          Effect.suspend(() => {
            if (!Number.isFinite(xPx) || !Number.isFinite(yPx)) {
              return Effect.fail(
                new PickingError({
                  backend: "native-wgpu",
                  reason: `Non-finite pick coordinates (${xPx}, ${yPx})`
                })
              )
            }
            if (binding.pickEntityAt) {
              return Effect.succeed<PickResult>({
                entityId: binding.pickEntityAt(xPx, yPx),
                xPx,
                yPx,
                backend: "native-wgpu",
                method: "gpu-r32uint"
              })
            }
            const hit = cpuPickEntityAtPixel(
              binding.width,
              binding.height,
              xPx,
              yPx,
              lastSnapshot,
              liveGeoms,
              liveInstanceBufs
            )
            return Effect.succeed<PickResult>({
              entityId: hit,
              xPx,
              yPx,
              backend: "native-wgpu",
              method: "cpu-projection"
            })
          }),
        renderFrame: (snapshot) =>
          Effect.sync(() => {
            const t0 = nowMs()
            lastSnapshot = snapshot
            const stats = binding.submitFrame(snapshot)
            const cpuEncodeMs = Math.max(0, nowMs() - t0)
            lastTimings = {
              frame: snapshot.frame,
              cpuEncodeMs,
              gpuPassMs: stats.gpuPassMs ?? 0,
              drawCalls: stats.drawCalls,
              triangles: stats.triangles,
              strokeSegments: stats.strokeSegments ?? 0,
              instanceCount: stats.instanceCount ?? 0,
              hudQuads: stats.hudQuads ?? 0,
              bloomActive: isBloomActive(rgConfig),
              vramAllocatedBytes: vramAllocated,
              vramBudgetBytes
            }
            return {
              backend: "native-wgpu" as const,
              frame: snapshot.frame,
              width: binding.width,
              height: binding.height,
              drawCalls: stats.drawCalls,
              triangles: stats.triangles,
              strokeSegments: stats.strokeSegments,
              instanceCount: stats.instanceCount,
              hudQuads: stats.hudQuads
            }
          }),
        readbackRgba: () =>
          binding.readbackRgba
            ? Effect.sync(() => binding.readbackRgba!())
            : Effect.fail(
                new GpuUnavailableError({
                  backend: "native-wgpu",
                  reason: "Native binding does not implement readbackRgba()"
                })
              )
      })
    })
  )
