import { Context, Effect, Layer, Scope } from "effect"
import type { SceneSnapshot } from "./ecs.ts"
import { GpuUnavailableError, OutOfVramError, ShaderCompileError } from "./errors.ts"
import {
  DEFAULT_LIT_WGSL,
  VERTEX_FLOATS,
  VERTEX_STRIDE_BYTES,
  type GeometryData
} from "./geometry.ts"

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

export interface RenderedFrame {
  readonly backend: GpuBackendKind
  readonly frame: number
  readonly width: number
  readonly height: number
  readonly drawCalls: number
  readonly triangles: number
  readonly pixels?: Uint8ClampedArray | undefined
}

export interface GpuBackendConfig {
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly vramBudgetBytes?: number | undefined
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
  ) => Effect.Effect<ShaderHandle, ShaderCompileError, Scope.Scope>
  readonly renderFrame: (
    snapshot: SceneSnapshot
  ) => Effect.Effect<RenderedFrame, GpuUnavailableError>
  readonly readbackRgba: () => Effect.Effect<Uint8ClampedArray, GpuUnavailableError>
}

export class GpuBackend extends Context.Service<GpuBackend, GpuBackendService>()(
  "@openagentsinc/effect-3d/GpuBackend"
) {}

// ---- Structural WebGPU Types (zero dependency on @webgpu/types) ----

export interface WebGpuBufferLike {
  readonly destroy: () => void
}

export interface WebGpuTextureViewLike {}

export interface WebGpuTextureLike {
  readonly createView: () => WebGpuTextureViewLike
  readonly destroy: () => void
}

export interface WebGpuCompilationMessageLike {
  readonly type: string
  readonly message: string
  readonly lineNum?: number | undefined
  readonly linePos?: number | undefined
}

export interface WebGpuShaderModuleLike {
  readonly getCompilationInfo?: () => Promise<{
    readonly messages: ReadonlyArray<WebGpuCompilationMessageLike>
  }>
}

export interface WebGpuBindGroupLayoutLike {}
export interface WebGpuBindGroupLike {}

export interface WebGpuRenderPipelineLike {
  readonly getBindGroupLayout: (index: number) => WebGpuBindGroupLayoutLike
}

export interface WebGpuRenderPassEncoderLike {
  readonly setPipeline: (pipeline: WebGpuRenderPipelineLike) => void
  readonly setBindGroup: (index: number, bindGroup: WebGpuBindGroupLike) => void
  readonly setVertexBuffer: (slot: number, buffer: WebGpuBufferLike) => void
  readonly setIndexBuffer: (buffer: WebGpuBufferLike, format: "uint16" | "uint32") => void
  readonly drawIndexed: (
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number
  ) => void
  readonly end: () => void
}

export interface WebGpuCommandEncoderLike {
  readonly beginRenderPass: (descriptor: unknown) => WebGpuRenderPassEncoderLike
  readonly finish: () => unknown
}

export interface WebGpuQueueLike {
  readonly writeBuffer: (
    buffer: WebGpuBufferLike,
    bufferOffset: number,
    data: ArrayBufferView
  ) => void
  readonly submit: (commandBuffers: ReadonlyArray<unknown>) => void
}

export interface WebGpuDeviceLike {
  readonly queue: WebGpuQueueLike
  readonly createBuffer: (descriptor: {
    readonly label?: string
    readonly size: number
    readonly usage: number
  }) => WebGpuBufferLike
  readonly createTexture: (descriptor: {
    readonly label?: string
    readonly size: ReadonlyArray<number>
    readonly format: string
    readonly usage: number
  }) => WebGpuTextureLike
  readonly createShaderModule: (descriptor: {
    readonly label?: string
    readonly code: string
  }) => WebGpuShaderModuleLike
  readonly createRenderPipeline: (descriptor: unknown) => WebGpuRenderPipelineLike
  readonly createBindGroup: (descriptor: unknown) => WebGpuBindGroupLike
  readonly createCommandEncoder: (descriptor?: { readonly label?: string }) => WebGpuCommandEncoderLike
  readonly destroy?: () => void
}

export interface WebGpuAdapterLike {
  readonly requestDevice: () => Promise<WebGpuDeviceLike | null>
}

export interface WebGpuNavigatorLike {
  readonly requestAdapter: (options?: {
    readonly powerPreference?: "high-performance" | "low-power"
  }) => Promise<WebGpuAdapterLike | null>
  readonly getPreferredCanvasFormat: () => string
}

export interface WebGpuCanvasContextLike {
  readonly configure: (config: {
    readonly device: WebGpuDeviceLike
    readonly format: string
    readonly alphaMode?: string
  }) => void
  readonly getCurrentTexture: () => WebGpuTextureLike
  readonly unconfigure?: () => void
}

export interface BrowserCanvasLike {
  width: number
  height: number
  readonly getContext: (contextId: string) => unknown
}

// Standard WebGPU bitflag constants (avoid runtime reliance on browser globals in Node)
const GPU_BUFFER_USAGE = {
  VERTEX: 0x0020,
  INDEX: 0x0010,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  COPY_DST: 0x0008
} as const

const GPU_TEXTURE_USAGE = {
  RENDER_ATTACHMENT: 0x0010
} as const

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
  // Balanced brace check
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

// ---- Shared 3D Perspective Z-Buffered Software Rasterizer ----

interface StoredGeometry {
  readonly handle: GeometryHandle
  readonly data: GeometryData
}

const clampByte = (v: number): number => {
  if (v <= 0) return 0
  if (v >= 1) return 255
  return Math.round(v * 255)
}

const rasterizeSceneSoftware = (
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  depthBuf: Float32Array,
  geometries: ReadonlyMap<number, StoredGeometry>,
  snapshot: SceneSnapshot
): { readonly drawCalls: number; readonly triangles: number } => {
  const [cr, cg, cb, ca] = snapshot.clearColor
  const rByte = clampByte(cr)
  const gByte = clampByte(cg)
  const bByte = clampByte(cb)
  const aByte = clampByte(ca)

  const pixelCount = width * height
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4
    rgba[o + 0] = rByte
    rgba[o + 1] = gByte
    rgba[o + 2] = bByte
    rgba[o + 3] = aByte
    depthBuf[i] = 1.0
  }

  const vp = snapshot.viewProjMatrix
  const lx = snapshot.lightDirection[0]
  const ly = snapshot.lightDirection[1]
  const lz = snapshot.lightDirection[2]
  const ambient = snapshot.ambientIntensity
  const lcr = snapshot.lightColor[0]
  const lcg = snapshot.lightColor[1]
  const lcb = snapshot.lightColor[2]

  let drawCalls = 0
  let triangles = 0

  // Scratch vertex arrays for projected triangle corners
  const sx = new Float32Array(3)
  const sy = new Float32Array(3)
  const sz = new Float32Array(3)
  const colR = new Float32Array(3)
  const colG = new Float32Array(3)
  const colB = new Float32Array(3)

  for (let p = 0; p < snapshot.drawPackets.length; p++) {
    const packet = snapshot.drawPackets[p]!
    const stored = geometries.get(packet.geometryHandleId)
    if (!stored) continue
    drawCalls += 1

    const m = snapshot.worldMatrices
    const mo = packet.matrixOffset
    const m00 = m[mo + 0]!, m01 = m[mo + 1]!, m02 = m[mo + 2]!
    const m10 = m[mo + 4]!, m11 = m[mo + 5]!, m12 = m[mo + 6]!
    const m20 = m[mo + 8]!, m21 = m[mo + 9]!, m22 = m[mo + 10]!
    const m30 = m[mo + 12]!, m31 = m[mo + 13]!, m32 = m[mo + 14]!

    const tr = snapshot.tints[packet.tintOffset + 0]!
    const tg = snapshot.tints[packet.tintOffset + 1]!
    const tb = snapshot.tints[packet.tintOffset + 2]!

    const verts = stored.data.vertices
    const indices = stored.data.indices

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

        // World position
        const wx = m00 * px + m10 * py + m20 * pz + m30
        const wy = m01 * px + m11 * py + m21 * pz + m31
        const wz = m02 * px + m12 * py + m22 * pz + m32

        // Clip space
        const cx = vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!
        const cy = vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!
        const cz = vp[2]! * wx + vp[6]! * wy + vp[10]! * wz + vp[14]!
        const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!
        if (cw <= 1e-4) {
          clipped = true
          break
        }
        const invW = 1 / cw
        const ndcX = cx * invW
        const ndcY = cy * invW
        const ndcZ = cz * invW

        sx[k] = (ndcX * 0.5 + 0.5) * (width - 1)
        sy[k] = (0.5 - ndcY * 0.5) * (height - 1)
        sz[k] = ndcZ

        // World normal + directional Lambertian shading (matches DEFAULT_LIT_WGSL)
        const wnx = m00 * nx + m10 * ny + m20 * nz
        const wny = m01 * nx + m11 * ny + m21 * nz
        const wnz = m02 * nx + m12 * ny + m22 * nz
        const nLen = Math.hypot(wnx, wny, wnz) || 1
        const ndotl = Math.max(0, (wnx * lx + wny * ly + wnz * lz) / nLen)

        colR[k] = Math.min(1, verts[vi + 6]! * tr * (ambient + lcr * ndotl))
        colG[k] = Math.min(1, verts[vi + 7]! * tg * (ambient + lcg * ndotl))
        colB[k] = Math.min(1, verts[vi + 8]! * tb * (ambient + lcb * ndotl))
      }
      if (clipped) continue

      const x0 = sx[0]!, y0 = sy[0]!, z0 = sz[0]!
      const x1 = sx[1]!, y1 = sy[1]!, z1 = sz[1]!
      const x2 = sx[2]!, y2 = sy[2]!, z2 = sz[2]!

      // Signed screen-space area (CCW in NDC becomes negative in Y-down screen coords)
      const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
      if (area >= 0) continue // Backface cull CW faces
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
            const o = idx * 4
            rgba[o + 0] = clampByte(w0 * colR[0]! + w1 * colR[1]! + w2 * colR[2]!)
            rgba[o + 1] = clampByte(w0 * colG[0]! + w1 * colG[1]! + w2 * colG[2]!)
            rgba[o + 2] = clampByte(w0 * colB[0]! + w1 * colB[1]! + w2 * colB[2]!)
            rgba[o + 3] = 255
          }
        }
      }
    }
  }

  return { drawCalls, triangles }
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

// ---- 1. Native / Headless Software Rasterizer Layer (Zero DOM, CI & CLI Ready) ----

export const NativeHeadlessGpuLayer = (
  config?: GpuBackendConfig
): Layer.Layer<GpuBackend> =>
  Layer.sync(GpuBackend, () => {
    const width = Math.max(1, Math.floor(config?.width ?? 160))
    const height = Math.max(1, Math.floor(config?.height ?? 120))
    const vramBudgetBytes = config?.vramBudgetBytes ?? 64 * 1024 * 1024
    let vramAllocated = 0
    let nextHandleId = 1

    const geometries = new Map<number, StoredGeometry>()
    const shaders = new Map<number, ShaderHandle>()
    const rgba = new Uint8ClampedArray(width * height * 4)
    const depthBuf = new Float32Array(width * height)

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

    const renderFrame: GpuBackendService["renderFrame"] = (snapshot) =>
      Effect.sync(() => {
        const stats = rasterizeSceneSoftware(width, height, rgba, depthBuf, geometries, snapshot)
        return {
          backend: "software" as const,
          frame: snapshot.frame,
          width,
          height,
          drawCalls: stats.drawCalls,
          triangles: stats.triangles,
          pixels: rgba
        }
      })

    return GpuBackend.of({
      kind: "software",
      width,
      height,
      vramBudgetBytes,
      vramAllocatedBytes: () => vramAllocated,
      liveResourceCount: () => geometries.size + shaders.size,
      uploadGeometry,
      compileShader,
      renderFrame,
      readbackRgba: () => Effect.succeed(new Uint8ClampedArray(rgba))
    })
  })

// ---- 2. Real Browser WebGPU Layer (`navigator.gpu`, Scoped VRAM & Pipelines) ----

const FRAME_UNIFORM_BYTES = 96 // mat4 (64) + vec4 lightDirAndAmbient (16) + vec4 lightColor (16)
const OBJECT_UNIFORM_FLOATS = 20 // mat4 (16) + vec4 tint (4) = 80 bytes
const OBJECT_UNIFORM_BYTES = OBJECT_UNIFORM_FLOATS * 4

export interface BrowserWebGpuOptions extends GpuBackendConfig {
  readonly maxObjects?: number | undefined
  readonly gpu?: WebGpuNavigatorLike | undefined
}

const createWebGpuServiceScoped = (
  canvas: BrowserCanvasLike,
  options?: BrowserWebGpuOptions
): Effect.Effect<GpuBackendService, GpuUnavailableError, Scope.Scope> =>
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
      try: () => navGpu.requestAdapter({ powerPreference: "high-performance" }),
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

    const width = Math.max(1, Math.floor(options?.width ?? (canvas.width || 640)))
    const height = Math.max(1, Math.floor(options?.height ?? (canvas.height || 480)))
    canvas.width = width
    canvas.height = height

    const format = navGpu.getPreferredCanvasFormat()
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        ctx.configure({ device, format, alphaMode: "opaque" })
        return ctx
      }),
      (c) =>
        Effect.sync(() => {
          c.unconfigure?.()
        })
    )

    const depthTexture = yield* Effect.acquireRelease(
      Effect.sync(() =>
        device.createTexture({
          label: "effect-3d.depth",
          size: [width, height],
          format: "depth24plus",
          usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT
        })
      ),
      (tex) =>
        Effect.sync(() => {
          tex.destroy()
        })
    )

    const maxObjects = Math.max(1, Math.floor(options?.maxObjects ?? 1024))
    const frameUniformBuffer = yield* Effect.acquireRelease(
      Effect.sync(() =>
        device.createBuffer({
          label: "effect-3d.frame-uniforms",
          size: FRAME_UNIFORM_BYTES,
          usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
        })
      ),
      (buf) => Effect.sync(() => buf.destroy())
    )

    const objectStorageBuffer = yield* Effect.acquireRelease(
      Effect.sync(() =>
        device.createBuffer({
          label: "effect-3d.object-storage",
          size: maxObjects * OBJECT_UNIFORM_BYTES,
          usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
        })
      ),
      (buf) => Effect.sync(() => buf.destroy())
    )

    const vramBudgetBytes = options?.vramBudgetBytes ?? 256 * 1024 * 1024
    let vramAllocated = 0
    let nextHandleId = 1

    interface WebGpuGeom {
      readonly handle: GeometryHandle
      readonly vertexBuffer: WebGpuBufferLike
      readonly indexBuffer: WebGpuBufferLike
    }
    interface WebGpuShader {
      readonly handle: ShaderHandle
      readonly pipeline: WebGpuRenderPipelineLike
      readonly bindGroup: WebGpuBindGroupLike
    }

    const geometries = new Map<number, WebGpuGeom>()
    const shaders = new Map<number, WebGpuShader>()
    const frameScratch = new Float32Array(FRAME_UNIFORM_BYTES / 4)
    const objectScratch = new Float32Array(maxObjects * OBJECT_UNIFORM_FLOATS)

    const createPipelineForWgsl = (label: string, wgsl: string) =>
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
        const pipeline = device.createRenderPipeline({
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
            targets: [{ format }]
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

    // Pre-compile default shader inside device scope so meshes with shaderHandleId <= 0 work immediately
    const defaultPipeline = yield* createPipelineForWgsl("effect-3d.default-lit", DEFAULT_LIT_WGSL).pipe(
      Effect.mapError(
        (err) =>
          new GpuUnavailableError({
            backend: "webgpu",
            reason: `Default WGSL shader failed to compile: ${err.diagnostics.join("; ")}`
          })
      )
    )

    const uploadGeometry: GpuBackendService["uploadGeometry"] = (data) =>
      Effect.acquireRelease(
        Effect.suspend(() => {
          const vbSize = Math.ceil(data.vertices.byteLength / 4) * 4
          const ibSize = Math.ceil(data.indices.byteLength / 4) * 4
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
            size: Math.max(4, vbSize),
            usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST
          })
          device.queue.writeBuffer(vertexBuffer, 0, data.vertices)

          const indexBuffer = device.createBuffer({
            label: `${data.label}.ib`,
            size: Math.max(4, ibSize),
            usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST
          })
          // Pad odd uint16 index arrays to 4-byte WebGPU writeBuffer alignment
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
          geometries.set(id, { handle, vertexBuffer, indexBuffer })
          return Effect.succeed(handle)
        }),
        (handle) =>
          Effect.sync(() => {
            const entry = geometries.get(handle.id)
            if (entry) {
              geometries.delete(handle.id)
              entry.vertexBuffer.destroy()
              entry.indexBuffer.destroy()
              vramAllocated = Math.max(0, vramAllocated - handle.bytes)
            }
          })
      )

    const compileShader: GpuBackendService["compileShader"] = (label, wgsl) =>
      Effect.acquireRelease(
        createPipelineForWgsl(label, wgsl).pipe(
          Effect.map(({ pipeline, bindGroup }) => {
            const id = nextHandleId++
            const handle: ShaderHandle = { id, label, wgsl }
            shaders.set(id, { handle, pipeline, bindGroup })
            return handle
          })
        ),
        (handle) =>
          Effect.sync(() => {
            shaders.delete(handle.id)
          })
      )

    const renderFrame: GpuBackendService["renderFrame"] = (snapshot) =>
      Effect.sync(() => {
        // Upload frame uniforms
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

        const encoder = device.createCommandEncoder({ label: `effect-3d.frame.${snapshot.frame}` })
        const pass = encoder.beginRenderPass({
          label: "effect-3d.main-pass",
          colorAttachments: [
            {
              view: ctx.getCurrentTexture().createView(),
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
            view: depthTexture.createView(),
            depthClearValue: 1.0,
            depthLoadOp: "clear",
            depthStoreOp: "store"
          }
        })

        let drawCalls = 0
        let triangles = 0
        for (let i = 0; i < drawCount; i++) {
          const pkt = snapshot.drawPackets[i]!
          const geom = geometries.get(pkt.geometryHandleId)
          if (!geom) continue
          const sh = shaders.get(pkt.shaderHandleId)
          const pipeline = sh?.pipeline ?? defaultPipeline.pipeline
          const bindGroup = sh?.bindGroup ?? defaultPipeline.bindGroup

          pass.setPipeline(pipeline)
          pass.setBindGroup(0, bindGroup)
          pass.setVertexBuffer(0, geom.vertexBuffer)
          pass.setIndexBuffer(geom.indexBuffer, "uint16")
          pass.drawIndexed(geom.handle.indexCount, 1, 0, 0, i)
          drawCalls += 1
          triangles += Math.floor(geom.handle.indexCount / 3)
        }

        pass.end()
        device.queue.submit([encoder.finish()])

        return {
          backend: "webgpu" as const,
          frame: snapshot.frame,
          width,
          height,
          drawCalls,
          triangles
        }
      })

    return GpuBackend.of({
      kind: "webgpu",
      width,
      height,
      vramBudgetBytes,
      vramAllocatedBytes: () => vramAllocated,
      liveResourceCount: () => geometries.size + shaders.size,
      uploadGeometry,
      compileShader,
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
): Layer.Layer<GpuBackend, GpuUnavailableError> =>
  Layer.effect(GpuBackend, createWebGpuServiceScoped(canvas, options))

// ---- 3. Browser Canvas Layer (WebGPU-first with automatic Canvas2D 3D fallback) ----

interface Canvas2dContextLike {
  readonly createImageData: (w: number, h: number) => { readonly data: Uint8ClampedArray }
  readonly putImageData: (imageData: { readonly data: Uint8ClampedArray }, x: number, y: number) => void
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

    const vramBudgetBytes = config?.vramBudgetBytes ?? 64 * 1024 * 1024
    let vramAllocated = 0
    let nextHandleId = 1
    const geometries = new Map<number, StoredGeometry>()
    const shaders = new Map<number, ShaderHandle>()
    const imageData = ctx.createImageData(width, height)
    const depthBuf = new Float32Array(width * height)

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

    return Effect.succeed(
      GpuBackend.of({
        kind: "canvas2d",
        width,
        height,
        vramBudgetBytes,
        vramAllocatedBytes: () => vramAllocated,
        liveResourceCount: () => geometries.size + shaders.size,
        uploadGeometry,
        compileShader,
        renderFrame: (snapshot) =>
          Effect.sync(() => {
            const stats = rasterizeSceneSoftware(
              width,
              height,
              imageData.data,
              depthBuf,
              geometries,
              snapshot
            )
            ctx.putImageData(imageData, 0, 0)
            return {
              backend: "canvas2d" as const,
              frame: snapshot.frame,
              width,
              height,
              drawCalls: stats.drawCalls,
              triangles: stats.triangles,
              pixels: imageData.data
            }
          }),
        readbackRgba: () => Effect.succeed(new Uint8ClampedArray(imageData.data))
      })
    )
  })

export const BrowserCanvasLayer = (
  canvas: BrowserCanvasLike,
  options?: BrowserWebGpuOptions
): Layer.Layer<GpuBackend, GpuUnavailableError> =>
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
  readonly createShaderModule: (label: string, wgsl: string) => number
  readonly destroyShaderModule: (nativeHandle: number) => void
  readonly submitFrame: (snapshot: SceneSnapshot) => {
    readonly drawCalls: number
    readonly triangles: number
  }
  readonly readbackRgba?: () => Uint8ClampedArray
  readonly shutdown?: () => void
}

export const NativeWgpuFfiLayer = (
  binding: NativeWgpuBinding,
  config?: { readonly vramBudgetBytes?: number | undefined }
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
      let vramAllocated = 0
      const liveBuffers = new Map<number, { readonly vb: number; readonly ib: number; readonly bytes: number }>()
      const liveShaders = new Map<number, number>()
      let nextId = 1

      return GpuBackend.of({
        kind: "native-wgpu",
        width: binding.width,
        height: binding.height,
        vramBudgetBytes,
        vramAllocatedBytes: () => vramAllocated,
        liveResourceCount: () => liveBuffers.size + liveShaders.size,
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
                new Uint8Array(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength)
              )
              const ib = binding.createBuffer(
                `${data.label}.ib`,
                new Uint8Array(data.indices.buffer, data.indices.byteOffset, data.indices.byteLength)
              )
              const id = nextId++
              vramAllocated += bytes
              liveBuffers.set(id, { vb, ib, bytes })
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
                const entry = liveBuffers.get(handle.id)
                if (entry) {
                  liveBuffers.delete(handle.id)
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
        renderFrame: (snapshot) =>
          Effect.sync(() => {
            const stats = binding.submitFrame(snapshot)
            return {
              backend: "native-wgpu" as const,
              frame: snapshot.frame,
              width: binding.width,
              height: binding.height,
              drawCalls: stats.drawCalls,
              triangles: stats.triangles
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
